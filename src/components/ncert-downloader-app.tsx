"use client";

import { Search, ChevronLeft, ChevronRight } from "lucide-react";
import {
  memo,
  useCallback,
  startTransition,
  useDeferredValue,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { NcertBookCover } from "@/components/ncert-book-cover";
import { NcertReaderOverlay } from "@/components/ncert-reader-overlay";
import { NCERT_CLASS_OPTIONS } from "@/lib/ncert/catalog";
import type { NcertCatalogBook } from "@/lib/ncert/types";

type DownloaderProps = {
  catalog: NcertCatalogBook[];
};

type ShelfArrangement = "class" | "subject";

type Shelf = {
  id: string;
  label: string;
  books: NcertCatalogBook[];
};

type ShelfScrollerProps = {
  books: NcertCatalogBook[];
  groupBy: ShelfArrangement;
  shelfLabel: string;
  downloadingBookIds: string[];
  onDownloadBook: (book: NcertCatalogBook) => void;
  onOpenBook: (bookId: string) => void;
};

const AUTO_SCROLL_SPEED = 520;
const READER_HISTORY_KEY = "__ncertReaderBookId";
const SHELF_ARRANGEMENT_OPTIONS: ReadonlyArray<{ label: string; value: ShelfArrangement }> = [
  { label: "Subjects", value: "subject" },
  { label: "Classes", value: "class" },
];

function getDownloadFilename(disposition: string | null, fallbackBook: NcertCatalogBook) {
  if (disposition) {
    const utf8FilenameMatch = disposition.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
    if (utf8FilenameMatch?.[1]) {
      try {
        return decodeURIComponent(utf8FilenameMatch[1]);
      } catch {
        return utf8FilenameMatch[1];
      }
    }

    const filenameMatch = disposition.match(/filename\s*=\s*"([^"]+)"/i);
    if (filenameMatch?.[1]) {
      return filenameMatch[1];
    }
  }

  return `${fallbackBook.title}.pdf`;
}

async function startBookDownload(book: NcertCatalogBook) {
  const response = await fetch(`/api/books/${book.id}/download`);

  if (!response.ok) {
    throw new Error(`Download request failed for ${book.id} with status ${response.status}.`);
  }

  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  const filename = getDownloadFilename(response.headers.get("content-disposition"), book);

  link.href = objectUrl;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();

  window.setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 0);
}

function slugifyShelfLabel(label: string) {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function sortBooksWithinClass(left: NcertCatalogBook, right: NcertCatalogBook) {
  return (
    left.canonicalSubject.localeCompare(right.canonicalSubject) ||
    left.title.localeCompare(right.title, "en")
  );
}

function sortBooksWithinSubject(left: NcertCatalogBook, right: NcertCatalogBook) {
  return (
    left.classValue - right.classValue ||
    left.subject.localeCompare(right.subject, "en") ||
    left.title.localeCompare(right.title, "en")
  );
}

function getClassShelves(catalog: NcertCatalogBook[]): Shelf[] {
  return NCERT_CLASS_OPTIONS.map(({ label, value }) => {
    const books = catalog.filter((book) => book.classValue === value).sort(sortBooksWithinClass);

    if (books.length === 0) {
      return null;
    }

    return {
      id: `class-${value}`,
      label,
      books,
    };
  }).filter((shelf): shelf is Shelf => shelf !== null);
}

function orderSubjectBooks(books: NcertCatalogBook[]) {
  const first = new Map<number, NcertCatalogBook>();
  const preferred = ["kehb1", "lefl1"];
  for (const book of [...books].sort(sortBooksWithinSubject)) {
    if (!first.has(book.classValue) || preferred.includes(book.id)) first.set(book.classValue, book);
  }
  return [...first.values(), ...books.filter(book => first.get(book.classValue) !== book)];
}

function getSubjectShelves(catalog: NcertCatalogBook[]): Shelf[] {
  const booksBySubject = new Map<string, NcertCatalogBook[]>();

  for (const book of catalog) {
    const existingBooks = booksBySubject.get(book.canonicalSubject);

    if (existingBooks) {
      existingBooks.push(book);
      continue;
    }

    booksBySubject.set(book.canonicalSubject, [book]);
  }

  return [...booksBySubject.entries()]
    .sort(([leftLabel], [rightLabel]) => {
      const order = ["English", "Mathematics", "Science"];
      const rank = (label: string) => order.includes(label) ? order.indexOf(label) : order.length;
      return rank(leftLabel) - rank(rightLabel) || leftLabel.localeCompare(rightLabel, "en");
    })
    .map(([label, books]) => ({
      id: `subject-${slugifyShelfLabel(label)}`,
      label,
      books: orderSubjectBooks(books),
    }));
}

const ShelfScroller = memo(function ShelfScroller({
  books,
  downloadingBookIds,
  groupBy,
  onDownloadBook,
  shelfLabel,
  onOpenBook,
}: ShelfScrollerProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const autoScrollFrameRef = useRef<number | null>(null);
  const autoScrollDirectionRef = useRef<"left" | "right" | null>(null);
  const lastAutoScrollTimeRef = useRef<number | null>(null);
  const [scrollState, setScrollState] = useState({
    canScrollLeft: false,
    canScrollRight: false,
    hasOverflow: false,
  });

  useEffect(() => {
    const node = scrollRef.current;

    if (!node) {
      return;
    }

    const updateScrollState = () => {
      const maxScrollLeft = node.scrollWidth - node.clientWidth;

      const canScrollLeft = node.scrollLeft > 6;
      const canScrollRight = maxScrollLeft - node.scrollLeft > 6;
      setScrollState(state => state.canScrollLeft === canScrollLeft && state.canScrollRight === canScrollRight
        ? state : { canScrollLeft, canScrollRight, hasOverflow: maxScrollLeft > 6 });
    };

    updateScrollState();

    node.addEventListener("scroll", updateScrollState, { passive: true });

    const resizeObserver = new ResizeObserver(updateScrollState);
    resizeObserver.observe(node);

    const content = node.firstElementChild;
    if (content instanceof HTMLElement) {
      resizeObserver.observe(content);
    }

    window.addEventListener("resize", updateScrollState);

    return () => {
      node.removeEventListener("scroll", updateScrollState);
      resizeObserver.disconnect();
      window.removeEventListener("resize", updateScrollState);
    };
  }, [books.length]);

  useEffect(() => {
    return () => {
      if (autoScrollFrameRef.current !== null) {
        cancelAnimationFrame(autoScrollFrameRef.current);
      }
    };
  }, []);

  const scrollShelf = (direction: "left" | "right") => {
    const node = scrollRef.current;

    if (!node) {
      return;
    }

    const distance = Math.max(node.clientWidth * 0.72, 220);
    node.scrollBy({
      left: direction === "left" ? -distance : distance,
      behavior: "smooth",
    });
  };

  const stopAutoScroll = () => {
    autoScrollDirectionRef.current = null;
    lastAutoScrollTimeRef.current = null;

    if (autoScrollFrameRef.current !== null) {
      cancelAnimationFrame(autoScrollFrameRef.current);
      autoScrollFrameRef.current = null;
    }
  };

  const stepAutoScroll = (timestamp: number) => {
    const node = scrollRef.current;
    const direction = autoScrollDirectionRef.current;

    if (!node || !direction) {
      autoScrollFrameRef.current = null;
      lastAutoScrollTimeRef.current = null;
      return;
    }

    const maxScrollLeft = node.scrollWidth - node.clientWidth;
    const remainingScroll =
      direction === "left" ? node.scrollLeft : maxScrollLeft - node.scrollLeft;

    if (remainingScroll <= 1) {
      stopAutoScroll();
      return;
    }

    const previousTimestamp = lastAutoScrollTimeRef.current ?? timestamp;
    const elapsed = timestamp - previousTimestamp;
    const distance = Math.min((AUTO_SCROLL_SPEED * elapsed) / 1000, remainingScroll);

    lastAutoScrollTimeRef.current = timestamp;
    node.scrollLeft += direction === "left" ? -distance : distance;
    autoScrollFrameRef.current = requestAnimationFrame(stepAutoScroll);
  };

  const startAutoScroll = (direction: "left" | "right") => {
    if (
      autoScrollDirectionRef.current === direction &&
      autoScrollFrameRef.current !== null
    ) {
      return;
    }

    autoScrollDirectionRef.current = direction;
    lastAutoScrollTimeRef.current = null;

    if (autoScrollFrameRef.current === null) {
      autoScrollFrameRef.current = requestAnimationFrame(stepAutoScroll);
    }
  };

  const updateAutoScrollFromPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== "mouse") {
      stopAutoScroll();
      return;
    }

    const node = scrollRef.current;

    if (!node) {
      return;
    }

    const bounds = node.getBoundingClientRect();
    const edgeThreshold = Math.min(Math.max(bounds.width * 0.16, 56), 112);
    const maxScrollLeft = node.scrollWidth - node.clientWidth;

    if (event.clientX <= bounds.left + edgeThreshold && node.scrollLeft > 6) {
      startAutoScroll("left");
      return;
    }

    if (
      event.clientX >= bounds.right - edgeThreshold &&
      maxScrollLeft - node.scrollLeft > 6
    ) {
      startAutoScroll("right");
      return;
    }

    stopAutoScroll();
  };

  return (
    <div className="relative">
      <div className="shelf-heading">
        <h2>{shelfLabel} <span>({books.length})</span></h2>
        {scrollState.hasOverflow && <>
          <button aria-label={`Scroll ${shelfLabel} shelf left`} disabled={!scrollState.canScrollLeft}
            onClick={() => scrollShelf("left")}><ChevronLeft size={17} /></button>
          <button aria-label={`Scroll ${shelfLabel} shelf right`} disabled={!scrollState.canScrollRight}
            onClick={() => scrollShelf("right")}><ChevronRight size={17} /></button>
        </>}
      </div>
      <div
        className="no-scrollbar relative z-10 overflow-x-auto"
        onPointerCancel={stopAutoScroll}
        onPointerDown={stopAutoScroll}
        onPointerEnter={updateAutoScrollFromPointer}
        onPointerLeave={stopAutoScroll}
        onPointerMove={updateAutoScrollFromPointer}
        ref={scrollRef}
      >
        <div className="shelf-row">
          {books.map(book => (
            <NcertBookCover
              book={book}
              caption={groupBy === "subject" ? `Class ${book.classValue}` : book.subject}
              isDownloading={downloadingBookIds.includes(book.id)}
              key={book.id}
              onDownload={() => onDownloadBook(book)}
              onOpen={() => onOpenBook(book.id)}
            />
          ))}
        </div>
      </div>

    </div>
  );
});

export function NcertDownloaderApp({ catalog }: DownloaderProps) {
  const [activeBookId, setActiveBookId] = useState<string | null>(null);
  const [downloadingBookIds, setDownloadingBookIds] = useState<string[]>([]);
  const [shelfArrangement, setShelfArrangement] = useState<ShelfArrangement>("subject");
  const hasReaderHistoryEntryRef = useRef(false);

  useEffect(() => {
    const syncReaderWithHistory = (event: PopStateEvent) => {
      const state = event.state as Record<string, unknown> | null;
      const bookId = typeof state?.[READER_HISTORY_KEY] === "string"
        ? state[READER_HISTORY_KEY] as string
        : null;

      hasReaderHistoryEntryRef.current = bookId !== null;
      setActiveBookId(bookId);
    };

    window.addEventListener("popstate", syncReaderWithHistory);
    return () => window.removeEventListener("popstate", syncReaderWithHistory);
  }, []);

  const handleOpenBook = useCallback((bookId: string) => {

    const currentState = window.history.state;
    const nextState = {
      ...(currentState && typeof currentState === "object" ? currentState : {}),
      [READER_HISTORY_KEY]: bookId,
    };

    if (hasReaderHistoryEntryRef.current) {
      window.history.replaceState(nextState, "", window.location.href);
    } else {
      window.history.pushState(nextState, "", window.location.href);
      hasReaderHistoryEntryRef.current = true;
    }

    setActiveBookId(bookId);
  }, []);

  const handleCloseReader = () => {
    if (hasReaderHistoryEntryRef.current) {
      window.history.back();
      return;
    }

    setActiveBookId(null);
  };

  const [query, setQuery] = useState("");
  const search = useDeferredValue(query.trim().toLowerCase());
  const matches = useMemo(() => {
    const words = search.split(/\s+/);
    return search ? catalog.filter(book => words.every(word => book.searchText.includes(word) || String(book.classValue) === word)) : catalog;
  }, [catalog, search]);
  const shelves = useMemo(
    () => (shelfArrangement === "subject" ? getSubjectShelves(matches) : getClassShelves(matches)),
    [matches, shelfArrangement],
  );

  const activeBook = activeBookId
    ? catalog.find((book) => book.id === activeBookId) ?? null
    : null;

  const handleShelfArrangementChange = (nextArrangement: ShelfArrangement) => {
    if (nextArrangement === shelfArrangement) {
      return;
    }

    startTransition(() => {
      setShelfArrangement(nextArrangement);
    });
  };

  const downloads = useRef(new Set<string>());
  const handleDownloadBook = useCallback(async (book: NcertCatalogBook) => {
    if (downloads.current.has(book.id)) return;
    downloads.current.add(book.id);
    setDownloadingBookIds([...downloads.current]);
    try {
      await startBookDownload(book);
    } finally {
      downloads.current.delete(book.id);
      setDownloadingBookIds([...downloads.current]);
    }
  }, []);

  return (
    <div className="library-wall min-h-screen text-stone-900">
      <div className="library-inner">
        <header className="library-header">
          <h1><svg viewBox="0 0 80 60" aria-hidden="true" fill="currentColor">
            <path d="M1 8h4v42q20-4 35 4 15-8 35-4V8h4v49q-21-5-35 2h-8Q23 52 1 57z"/>
            <path d="M7 4Q26-3 39 7v44Q25 42 7 47zM73 4Q54-3 41 7v44q14-9 32-4z"/>
          </svg>NCERT Atlas</h1>
          <label className="library-search">
            <Search size={18} />
            <input type="search" aria-label="Search books" placeholder="Search books" value={query}
              onChange={event => setQuery(event.target.value)} />
          </label>
          <div className="library-sort" aria-label="Arrange shelves by" role="group">
            {SHELF_ARRANGEMENT_OPTIONS.map(option => (
              <button key={option.value} aria-pressed={shelfArrangement === option.value}
                onClick={() => handleShelfArrangementChange(option.value)}>{option.label}</button>
            ))}
          </div>
        </header>

        <main className="library-shelves">
          {!shelves.length && <p role="status">No books found. Try another title, subject or class.</p>}
          {shelves.map(shelf => (
            <section aria-label={shelf.label} key={shelf.id}>
              <div className="bookshelf-nook relative">
                <ShelfScroller
                  books={shelf.books}
                  downloadingBookIds={downloadingBookIds}
                  groupBy={shelfArrangement}
                  onDownloadBook={handleDownloadBook}
                  shelfLabel={shelf.label}
                  onOpenBook={handleOpenBook}
                />

                <div aria-hidden="true" className="bookshelf-ledge-top pointer-events-none absolute inset-x-0" />
                <div aria-hidden="true" className="bookshelf-ledge pointer-events-none absolute inset-x-0 bottom-0" />
              </div>
            </section>
          ))}
        </main>
      </div>

      <NcertReaderOverlay
        book={activeBook}
        isDownloading={activeBook ? downloadingBookIds.includes(activeBook.id) : false}
        onDownload={handleDownloadBook}
        onOpenChange={(open) => {
          if (!open) {
            handleCloseReader();
          }
        }}
        open={Boolean(activeBook)}
      />
    </div>
  );
}
