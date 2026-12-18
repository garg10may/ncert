"use client";

import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type CSSProperties } from "react";
import {
  BookOpen,
  Bookmark,
  Maximize2,
  Minimize2,
  Moon,
  Sun,
  ChevronLeft,
  ChevronRight,
  File,
  ScrollText,
  SlidersHorizontal,
  X,
  CircleAlert,
  LoaderCircle,
  Minus,
  List,
  Search,
  Plus,
} from "lucide-react";
import { openReaderDocument, type ReaderDocument } from "@/lib/reader-document";
import { getFitScale, renderSheet } from "@/lib/page-preview";

import { bookGeometry, bookLayout, type Face } from "@/lib/book-geometry";
import { BookBoard, coverColor } from "./book-binding";
import { useSheetDrag } from "./use-sheet-drag";
import { BookJacket, illustration } from "./book-jacket";
import { cn } from "@/lib/utils";
import { preparePageTurn, ReaderVolume, type PageTurn } from "@/components/reader-page-turn";
import type {
  NcertBookManifest,
  NcertCatalogBook,
} from "@/lib/ncert/types";

type NcertBookReaderProps = {
  book: NcertCatalogBook | null;
  className?: string;
  closeAction?: ReactNode;
  downloadAction?: ReactNode;
};

type ReaderLoadState = "idle" | "loading" | "ready" | "error";

const DEFAULT_PAGE_HEIGHT = 842;
const DEFAULT_PAGE_WIDTH = 595;
const MIN_ZOOM = 0.7;
const MAX_ZOOM = 2.05;
const PAGE_PRELOAD_ROOT_MARGIN = "100% 0px";
const ZOOM_STEP = 0.15;

type PdfJsModule = typeof import("pdfjs-dist/webpack.mjs");

let pdfJsModulePromise: Promise<PdfJsModule> | null = null;
const readerCache = new Map<string, NcertBookManifest>();

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

function isRenderCancelledError(error: unknown) {
  return error instanceof Error && error.name === "RenderingCancelledException";
}

export function loadPdfJs() {
  if (!pdfJsModulePromise) {
    // The modern PDF.js renderer and its worker both require newer JS APIs.
    const modern = "toHex" in Uint8Array.prototype && "getOrInsertComputed" in Map.prototype;
    const loader = modern ? import("pdfjs-dist/webpack.mjs")
      : import("pdfjs-dist/legacy/build/pdf.min.mjs").then(pdf => {
          pdf.GlobalWorkerOptions.workerPort = new Worker(
            new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url), { type: "module" },
          );
          return pdf;
        });
    pdfJsModulePromise = loader.catch(error => {
      pdfJsModulePromise = null;
      throw error;
    });
  }

  return pdfJsModulePromise;
}

function clampZoom(value: number) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(value.toFixed(2))));
}

function getScaledPageSize(
  pageWidth: number,
  pageHeight: number,
  viewerWidth: number,
  viewerHeight: number,
  zoom: number,
  crop: number,
  fitWidth: boolean,
) {
  const scale = getFitScale(pageWidth, pageHeight, viewerWidth, viewerHeight, crop, fitWidth) * zoom;

  return {
    height: pageHeight * scale,
    scale,
    width: pageWidth * scale,
  };
}

function useElementMetrics<T extends HTMLElement>() {
  const [element, setElement] = useState<T | null>(null);
  const [metrics, setMetrics] = useState({ height: 0, width: 0 });
  const elementRef = useCallback((node: T | null) => {
    setElement(node);
    if (!node) {
      setMetrics({ height: 0, width: 0 });
    }
  }, []);

  useEffect(() => {
    if (!element) {
      return;
    }

    const updateMetrics = () => {
      setMetrics({
        height: element.clientHeight,
        width: element.clientWidth,
      });
    };

    updateMetrics();

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", updateMetrics);

      return () => {
        window.removeEventListener("resize", updateMetrics);
      };
    }

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) {
        return;
      }

      setMetrics({
        height: entry.contentRect.height,
        width: entry.contentRect.width,
      });
    });

    observer.observe(element);

    return () => {
      observer.disconnect();
    };
  }, [element]);

  return [elementRef, element, metrics.width, metrics.height] as const;
}

function ReaderMessageState({
  className,
  description,
  title,
}: {
  className?: string;
  description: string;
  title: string;
}) {
  return (
    <div
      className={cn(
        "flex h-full min-h-0 items-center justify-center p-6 text-center",
        className,
      )}
    >
      <div className="max-w-md space-y-3">
        <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-white/82 text-stone-700 shadow-[inset_0_1px_0_rgba(255,255,255,0.82)]">
          <CircleAlert className="size-5" />
        </div>
        <div>
          <p className="font-serif text-2xl text-stone-950">{title}</p>
          <p className="mt-2 text-sm leading-6 text-stone-600">{description}</p>
        </div>
      </div>
    </div>
  );
}

type PdfPageCanvasProps = {
  onSettled: () => void;
  crop: number;
  eager: boolean;
  fitWidth: boolean;
  displayZoom: number;
  outputScaleLimit: number;
  pageNumber: number;
  pdfDocument: ReaderDocument;
  renderZoom: number;
  scrollRoot: HTMLDivElement | null;
  viewerHeight: number;
  viewerWidth: number;
};

const PdfPageCanvas = memo(function PdfPageCanvas({
  onSettled,
  crop,
  eager,
  fitWidth,
  displayZoom,
  outputScaleLimit,
  pageNumber,
  pdfDocument,
  renderZoom,
  scrollRoot,
  viewerHeight,
  viewerWidth,
}: PdfPageCanvasProps) {
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [completedRenderToken, setCompletedRenderToken] = useState<string | null>(null);
  const [isNearViewport, setIsNearViewport] = useState(eager);
  const [pageHeight, setPageHeight] = useState(DEFAULT_PAGE_HEIGHT);
  const [pageWidth, setPageWidth] = useState(DEFAULT_PAGE_WIDTH);
  const [renderFailure, setRenderFailure] = useState<{
    message: string;
    token: string;
  } | null>(null);
  const [shouldRender, setShouldRender] = useState(eager);

  const renderToken =
    shouldRender && isNearViewport && viewerWidth > 0 && viewerHeight > 0
      ? `${pageNumber}:${renderZoom}:${crop}:${fitWidth}:${Math.round(viewerWidth)}:${Math.round(viewerHeight)}`
      : null;
  const renderError =
    renderToken && renderFailure?.token === renderToken ? renderFailure.message : null;
  const rendering = Boolean(
    renderToken && completedRenderToken !== renderToken && !renderError,
  );
  const scaledPageSize = getScaledPageSize(
    pageWidth,
    pageHeight,
    viewerWidth,
    viewerHeight,
    displayZoom,
    crop,
    fitWidth,
  );

  useEffect(() => {
    if (eager) {
      return;
    }
    if (!container) {
      return;
    }

    if (typeof IntersectionObserver === "undefined") {
      const frame = window.requestAnimationFrame(() => {
        setShouldRender(true);
        setIsNearViewport(true);
      });

      return () => {
        window.cancelAnimationFrame(frame);
      };
    }

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) {
          return;
        }

        setIsNearViewport(entry.isIntersecting);
        setShouldRender(entry.isIntersecting);
        if (!entry.isIntersecting) setCompletedRenderToken(null);
      },
      {
        root: scrollRoot,
        rootMargin: PAGE_PRELOAD_ROOT_MARGIN,
        threshold: 0.01,
      },
    );

    observer.observe(container);

    return () => {
      observer.disconnect();
    };
  }, [container, eager, scrollRoot]);

  useEffect(() => {
    if (!canvas || !renderToken) {
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    let detailTimer: number | undefined;
    const layout = { width: viewerWidth, height: viewerHeight, crop, fitWidth, zoom: renderZoom };
    const present = (source: HTMLCanvasElement) => {
      if (signal.aborted) return;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Page canvas unavailable");
      // Resizing clears the backing store. Copy in the same frame, only after
      // PDF.js has finished drawing on a detached surface.
      canvas.width = source.width;
      canvas.height = source.height;
      context.drawImage(source, 0, 0);
    };

    const renderPage = async () => {
      const preview = await renderSheet(pdfDocument, pageNumber, layout, signal);
      if (signal.aborted) return;
      setPageWidth(preview.width);
      setPageHeight(preview.height);
      present(preview.canvas);
      setRenderFailure(null);
      setCompletedRenderToken(renderToken);
      onSettled();
      const density = Math.min(window.devicePixelRatio || 1, outputScaleLimit);
      if (density > 1) {
        detailTimer = window.setTimeout(() => {
          void renderSheet(pdfDocument, pageNumber, layout, signal, density)
            .then(detail => present(detail.canvas))
            .catch(() => { /* Keep the preview if refinement fails. */ });
        }, 220);
      }
    };

    void renderPage().catch((error) => {
      if (signal.aborted || isRenderCancelledError(error)) return;
      onSettled();
      setRenderFailure({
        message: getErrorMessage(error, `Could not render page ${pageNumber}.`),
        token: renderToken,
      });
    });

    return () => {
      controller.abort();
      window.clearTimeout(detailTimer);
    };
  }, [canvas, crop, fitWidth, onSettled, outputScaleLimit, pageNumber, pdfDocument, renderToken, renderZoom, viewerHeight, viewerWidth]);

  const showInitialLoader = rendering;

  return (
    <div className="page-surface relative flex flex-col items-center">
      <div className="relative overflow-hidden" ref={setContainer} style={{
        height: scaledPageSize.height * (1 - crop * 2),
        width: scaledPageSize.width * (1 - crop * 2),
      }}>
        {shouldRender ? (
          <canvas
            data-rendered={completedRenderToken === renderToken && !!renderToken}
            aria-label={`Book page ${pageNumber}`}
            role="img"
            className={cn("block bg-white", renderError && "invisible")}
            ref={setCanvas}
            style={{
              height: `${scaledPageSize.height}px`,
              width: `${scaledPageSize.width}px`,
              marginTop: -scaledPageSize.height * crop,
              marginLeft: -scaledPageSize.width * crop,
            }}
          />
        ) : (
          <div
            aria-hidden="true"
            className="bg-white/76"
            style={{
              height: `${scaledPageSize.height}px`,
              width: `${scaledPageSize.width}px`,
              marginTop: -scaledPageSize.height * crop,
              marginLeft: -scaledPageSize.width * crop,
            }}
          />
        )}

        {showInitialLoader && (eager || completedRenderToken !== null) ? (
          <div className="reader-page-loading pointer-events-none absolute left-3 top-3 rounded-full bg-white/80 p-1.5 text-stone-600 shadow-sm" role="status">
            <LoaderCircle className="size-3.5 animate-spin" />
            <span className="sr-only">Rendering page {pageNumber}...</span>
          </div>
        ) : showInitialLoader ? (
          <div className="reader-page-loading absolute inset-0 flex items-center justify-center bg-white/68 backdrop-blur-[1px]">
            <div className="flex items-center gap-3 rounded-full bg-white/94 px-4 py-2 text-sm text-stone-700 shadow-[0_12px_24px_-20px_rgba(58,38,18,0.45)]">
              <LoaderCircle className="size-4 animate-spin" />
              <span>Rendering page {pageNumber}...</span>
            </div>
          </div>
        ) : null}
      </div>

      {renderError ? (
        <div role="alert" className="absolute inset-x-2 top-4 rounded-lg bg-rose-50 px-4 py-3 text-sm leading-6 text-rose-900">
          {renderError}
        </div>
      ) : null}
    </div>
  );
});

type ReadingMode = "page" | "spread" | "scroll";

const READING_MODES = [
  { value: "page", label: "Single page", Icon: File },
  { value: "spread", label: "Two pages", Icon: BookOpen },
  { value: "scroll", label: "Continuous scroll", Icon: ScrollText },
] as const;

export function NcertBookReader({ book, className, closeAction, downloadAction }: NcertBookReaderProps) {
  const [manifest, setManifest] = useState<NcertBookManifest | null>(null);
  const [manifestError, setManifestError] = useState<string | null>(null);
  const [manifestState, setManifestState] = useState<ReaderLoadState>(book ? "loading" : "idle");
  const resumePage = useRef(1);
  const [opening, setOpening] = useState(true);
  const finishOpening = useCallback(() => setOpening(false), []);
  const [indexOpen, setIndexOpen] = useState(false);
  const [pdfDocument, setPdfDocument] = useState<ReaderDocument | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfState, setPdfState] = useState<ReaderLoadState>(book ? "loading" : "idle");
  const [zoom, setZoom] = useState(1);
  const [pageSpacing, setPageSpacing] = useState(16);
  const [pageCrop, setPageCrop] = useState(0);
  const [zoomOpen, setZoomOpen] = useState(false);
  const [spacingOpen, setSpacingOpen] = useState(false);
  const [fitWidth, setFitWidth] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [darkMode, setDarkMode] = useState(false);
  const [darkPaper, setDarkPaper] = useState(true);
  const [pageTurn, setPageTurn] = useState<PageTurn | null>(null);
  const turnBusy = useRef(false);
  const turnAbort = useRef<AbortController | null>(null);
  const turnTarget = useRef(1);
  const [bookmarks, setBookmarks] = useState<number[]>([]);
  const [chosenMode, setMode] = useState<ReadingMode | null>(null);
  const [binding, setBinding] = useState("#665449");
  const [currentPage, setCurrentPage] = useState(1);
  const [direction, setDirection] = useState<"forward" | "backward">("forward");
  const renderZoom = useDeferredValue(zoom);
  const [viewerRef, viewerElement, viewerWidth, viewerHeight] = useElementMetrics<HTMLDivElement>();

  // Measure the reading area after toolbars and the contents panel take their space.
  const mode = chosenMode ?? (viewerWidth >= 660 ? "spread" : "page");
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  const scrollFrameRef = useRef<number | null>(null);
  const pendingScrollPage = useRef<number | null>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const contentsButton = useRef<HTMLButtonElement | null>(null);
  const bookId = book?.id ?? null;
  const turnLayoutKey = `${mode}:${zoom}:${pageSpacing}:${pageCrop}:${fitWidth}:${viewerWidth}:${viewerHeight}:${indexOpen}:${focusMode}:${darkMode}:${darkPaper}`;
  const activeTurn = pageTurn?.layoutKey === turnLayoutKey ? pageTurn : null;

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      try {
        const preference = localStorage.getItem("ncert-reader-theme");
        setDarkMode(preference === "dark" || (!preference && window.matchMedia("(prefers-color-scheme: dark)").matches));
        setDarkPaper(localStorage.getItem("ncert-reader-dark-paper") !== "false");
      } catch { /* Theme controls also work without browser storage. */ }
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const toggleTheme = () => {
    setDarkMode(!darkMode);
    try { localStorage.setItem("ncert-reader-theme", darkMode ? "light" : "dark"); } catch { /* Optional persistence. */ }
  };

  useEffect(() => () => {
    turnAbort.current?.abort();
    turnBusy.current = false;
  }, [turnLayoutKey]);

  useEffect(() => {
    if (!turnBusy.current) turnTarget.current = currentPage;
  }, [currentPage, turnLayoutKey]);

  const finishTurn = useCallback(() => {
    setPageTurn(null);
    turnBusy.current = false;
  }, []);

  useEffect(() => {
    if (!bookId) {
      return;
    }

    void loadPdfJs().catch(() => { /* Handled by the document loader. */ });
    const cachedBook = readerCache.get(bookId);
    if (cachedBook) {
      setManifest(cachedBook);
      setManifestState("ready");
      return;
    }

    let cancelled = false;
    const abortController = new AbortController();

    void fetch(`/api/books/${bookId}/manifest`, {
      signal: abortController.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          const payload = (await response.json().catch(() => null)) as { error?: string } | null;
          throw new Error(payload?.error ?? "Could not load this book.");
        }

        return (await response.json()) as NcertBookManifest;
      })
      .then((nextManifest) => {
        if (cancelled) {
          return;
        }

        readerCache.set(bookId, nextManifest);
        setManifest(nextManifest);
        setManifestState("ready");
      })
      .catch((error) => {
        if (cancelled || abortController.signal.aborted) {
          return;
        }

        setManifestError(getErrorMessage(error, "Could not load this book."));
        setManifestState("error");
      });

    return () => {
      cancelled = true;
      abortController.abort();
    };
  }, [bookId]);

  const sections = useMemo(() => manifest?.sections ?? [], [manifest]);
  const pageCount = pdfDocument?.numPages ?? 0;
  const hasCover = sections[0]?.kind === "cover" && pageCount > 1;
  // A single placeholder leaf lets the real cover mount before metadata arrives.
  const model = useMemo(() => pageCount ? bookLayout(pageCount, hasCover) : bookLayout(2, true), [pageCount, hasCover]);
  const spread = model.at(currentPage);
  const pdfPage = Math.min(pageCount || 1, Math.max(1, currentPage));
  const firstPage = mode === "spread" ? spread.first : pdfPage;
  const lastPage = mode === "spread" ? spread.last : pdfPage;
  const activeSection = [...sections].reverse().find((section) => section.startPage <= pdfPage);
  const scrollPages = useMemo(() => mode === "scroll"
    ? Array.from({ length: pageCount }, (_, index) => index + 1) : [], [mode, pageCount]);
  const pageNumbers: Face[] = mode === "scroll" ? scrollPages : mode === "spread" ? spread.faces : [pdfPage];
  const volumeRef = useRef<HTMLDivElement>(null);
  const [trim, setTrim] = useState({ width: DEFAULT_PAGE_WIDTH, height: DEFAULT_PAGE_HEIGHT });
  useEffect(() => {
    if (!pdfDocument || mode !== "spread") return;
    let cancelled = false;
    // Keep the boards the same size as the paper, even when the jacket
    // photograph has a different aspect ratio or the last reverse is blank.
    void pdfDocument.getPage(Math.min(pdfDocument.numPages, Math.max(resumePage.current, model.front + 1))).then(page => {
      const { width, height } = page.getViewport({ scale: 1 });
      if (!cancelled) setTrim({ width, height });
    }).catch(() => { /* The page renderer reports any PDF errors. */ });
    return () => { cancelled = true; };
  }, [pdfDocument, mode, model.front]);

  useEffect(() => {
    if (!bookId || !manifest) return;
    let cancelled = false;
    let document: ReaderDocument | undefined;
    pageRefs.current.clear();
    void loadPdfJs()
      .then((pdf) => {
        if (cancelled) return;
        const nextDocument = openReaderDocument(pdf, manifest);
        document = nextDocument;
        try {
          const start = manifest.sections[0]?.kind === "cover" ? 1 : 0;
          turnTarget.current = start;
          setCurrentPage(start);
          const saved = JSON.parse(localStorage.getItem(`ncert-reader:${bookId}`) ?? "null");
          if (saved && typeof saved === "object" && (!saved.edition || saved.edition === manifest.pdfHref)) {
            const page = Number.isInteger(saved.page) ? Math.max(1, Math.min(nextDocument.numPages, saved.page)) : 1;
            resumePage.current = page;
            const position = saved.end === "back" ? nextDocument.numPages + 2 : page;
            turnTarget.current = position;
            setCurrentPage(position);
            if (saved.mode === "page" || saved.mode === "spread") setMode(saved.mode);
            if (saved.mode === "scroll") {
              setMode("scroll");
              pendingScrollPage.current = page;
            }
            if (typeof saved.spacing === "number") setPageSpacing(Math.min(48, Math.max(0, saved.spacing)));
            if (typeof saved.crop === "number") setPageCrop(Math.min(.1, Math.max(0, saved.crop)));
            setFitWidth(saved.fitWidth === true);
            if (Array.isArray(saved.bookmarks)) setBookmarks(saved.bookmarks.filter((value: unknown) =>
              typeof value === "number" && Number.isInteger(value) && value > 0 && value <= nextDocument.numPages));
          }
        } catch { /* Reading remains available when browser storage is disabled. */ }

        // A closed board can be used immediately, even while the sheet behind it loads.
        if (turnTarget.current > nextDocument.numPages) setOpening(false);
        setPdfDocument(nextDocument);
        setPdfState("ready");
      })
      .catch((error) => {
        if (cancelled) {
          return;
        }

        setPdfDocument(null);
        setPdfError(getErrorMessage(error, "Could not open this book."));
        setPdfState("error");
      });

    return () => {
      cancelled = true;
      document?.destroy();
    };
  }, [bookId, manifest]);

  useEffect(() => {
    if (!bookId || pdfState !== "ready") return;
    try {
      localStorage.setItem(`ncert-reader:${bookId}`, JSON.stringify({ page: pdfPage, mode: chosenMode,
        edition: manifest?.pdfHref, end: mode === "spread" ? spread.closed : null,
        spacing: pageSpacing, crop: pageCrop, fitWidth, bookmarks }));
    } catch { /* Storage may be unavailable in private browsing. */ }
  }, [bookId, pdfState, pdfPage, chosenMode, manifest, mode, spread.closed, pageSpacing, pageCrop, fitWidth, bookmarks]);

  const navigate = useCallback((next: number) => {
    if (!pageCount) return;
    turnAbort.current?.abort();
    turnBusy.current = false;
    setPageTurn(null);
    setDirection(next < turnTarget.current ? "backward" : "forward");
    turnTarget.current = next;
    setCurrentPage(next);
    if (mode === "scroll") {
      const element = pageRefs.current.get(next);
      if (element && viewerElement) viewerElement.scrollTo({ top: element.offsetTop - pageSpacing });
    } else {
      viewerElement?.scrollTo({ top: 0, left: 0 });
    }
  }, [mode, pageCount, pageSpacing, viewerElement]);

  const goToPage = useCallback((page: number) => {
    navigate(Math.min(pageCount, Math.max(1, Math.round(page))));
  }, [navigate, pageCount]);

  const rim = mode === "spread" ? 8 : 0;
  const pageAreaWidth = Math.max(0, viewerWidth - (pageSpacing + rim) * 2);
  const geometry = useMemo(() => bookGeometry(model.leaves, spread.turned, pageAreaWidth),
    [model.leaves, spread.turned, pageAreaWidth]);
  const canvasWidth = mode === "spread" ? Math.max(1, (pageAreaWidth - geometry.total) / 2) : pageAreaWidth;
  const foot = mode === "spread" ? geometry.foot : 0;
  const canvasHeight = Math.max(1, viewerHeight - (pageSpacing + rim) * 2 - foot);
  const size = getScaledPageSize(trim.width, trim.height, canvasWidth, canvasHeight, zoom, pageCrop, fitWidth);
  const paperWidth = size.width * (1 - pageCrop * 2);
  const paperHeight = size.height * (1 - pageCrop * 2);
  const jacketTile = book ? illustration(book) : 0;
  useEffect(() => {
    if (!bookId) return;
    const image = new Image();
    let tile: number | undefined;
    image.onload = () => setBinding(coverColor(image, tile) ?? "#665449");
    image.onerror = () => {
      // Match the exact illustration used on the shelf for missing jackets.
      image.onerror = null;
      tile = jacketTile;
      image.src = `/jackets-${Math.floor(tile / 12)}.webp`;
    };
    image.src = `/api/books/${bookId}/cover?optional=1`;
    return () => { image.onload = image.onerror = null; };
  }, [bookId, jacketTile]);

  const layoutWidth = mode === "spread" ? paperWidth / zoom : canvasWidth;
  const layoutHeight = mode === "spread" ? paperHeight / zoom : canvasHeight;
  const layout = useMemo(() => ({
    width: layoutWidth, height: layoutHeight, crop: pageCrop, fitWidth, zoom: renderZoom,
  }), [layoutWidth, layoutHeight, pageCrop, fitWidth, renderZoom]);

  const reading = !!pdfDocument && !opening && (mode === "spread" ? !spread.closed : pdfPage > model.front);
  useEffect(() => {
    if (!reading || !manifest?.pdfHref || !manifest.pdfBytes || !manifest.signedPdfUrl) return;
    const { pdfHref, pdfBytes, signedPdfUrl } = manifest;
    const controller = new AbortController();
    const stop = () => { if (document.hidden) controller.abort(); };
    document.addEventListener("visibilitychange", stop);
    const timer = window.setTimeout(() => {
      if (document.hidden || controller.signal.aborted) return;
      void import("@/lib/book-ranges")
        .then(({ fillBook }) => fillBook(pdfHref, pdfBytes, signedPdfUrl, controller.signal))
        .catch(() => { /* Foreground reads remain independent of optional storage. */ });
    }, 5000);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", stop);
      controller.abort();
    };
  }, [reading, manifest]);

  useEffect(() => {
    if (!pdfDocument || !reading || mode === "scroll" || !viewerWidth || zoom > 1 || fitWidth) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
      if (connection?.saveData) return;
      const slow = connection?.effectiveType && connection.effectiveType !== "4g";
      const step = mode === "spread" ? 2 : 1;
      const ahead = direction === "forward";
      // Prepare the next turn first, then the following turn and a quick reversal.
      for (const offset of slow ? [1] : [1, 2, -1]) {
        if (controller.signal.aborted || document.hidden) return;
        const forward = offset > 0 ? ahead : !ahead;
        const start = forward ? lastPage + 1 : firstPage - 1;
        const pages = Array.from({ length: step }, (_, i) =>
          start + (forward ? 1 : -1) * ((Math.abs(offset) - 1) * step + i))
          .filter(n => n > (mode === "spread" ? model.front : 0) && n <= pageCount);
        try {
          await Promise.all(pages.map(n => renderSheet(pdfDocument, n, layout, controller.signal)));
        } catch { break; }
      }
    }, 100);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [pdfDocument, reading, mode, model.front, viewerWidth, zoom, fitWidth, layout, direction, firstPage, lastPage, pageCount]);

  const turnPage = useCallback(async (delta: number) => {
    if (!pageCount) return;
    if (mode !== "spread") {
      goToPage(pdfPage + delta);
      return;
    }
    const forward = delta > 0;
    const target = model.at(turnTarget.current);
    const nextIndex = target.index + delta;
    if (nextIndex < 0 || nextIndex > model.leaves + 2) return;
    const destination = model.spread(nextIndex);
    const next = destination.page;
    // Rigid boards rotate on their own hinge. Only paper uses the curl mesh.
    const volume = volumeRef.current;
    if (turnBusy.current || target.index !== spread.index || target.closed || destination.closed ||
        !pdfDocument || !volume || zoom > 1 || fitWidth ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      navigate(next);
      return;
    }
    turnBusy.current = true;
    turnTarget.current = next;
    turnAbort.current?.abort();
    const controller = new AbortController();
    turnAbort.current = controller;
    try {
      const turn = await preparePageTurn({ volume, geometry, destination: destination.faces, sheets: 1, bottom: false,
        pdf: pdfDocument, layout, signal: controller.signal,
        direction: forward ? "forward" : "backward", layoutKey: turnLayoutKey });
      if (controller.signal.aborted) return;
      if (!turn) { navigate(next); return; }
      setPageTurn(turn);
      setDirection(turn.direction);
      setCurrentPage(next);
    } catch {
      if (!controller.signal.aborted) navigate(next);
    } finally {
      if (controller.signal.aborted && turnAbort.current === controller) turnBusy.current = false;
    }
  }, [model, geometry, spread.index, pdfPage, navigate, goToPage, mode, pageCount, pdfDocument, zoom, fitWidth, layout, turnLayoutKey]);

  const draggable = mode === "spread" && !fitWidth && zoom <= 1;
  const drag = useSheetDrag({
    enabled: draggable && !!pdfDocument && (!opening || !!spread.closed) && !activeTurn,
    model, spread, geometry, pdf: pdfDocument, layout, layoutKey: turnLayoutKey,
    onTurn: setPageTurn,
    onLand: async (page, prepared, controller) => {
      if (!prepared) { navigate(page); return; }
      turnAbort.current?.abort();
      turnAbort.current = controller;
      turnBusy.current = true;
      turnTarget.current = page;
      const turn = await prepared;
      if (controller.signal.aborted) return;
      if (!turn) { navigate(page); return; }
      setPageTurn(turn);
      setDirection(page < currentPage ? "backward" : "forward");
      setCurrentPage(page);
    },
  });

  const changeMode = (nextMode: ReadingMode) => {
    if (nextMode !== "spread") navigate(pdfPage);
    if (nextMode === "scroll") pendingScrollPage.current = pdfPage;
    setMode(nextMode);
    setZoom(1);
    setFitWidth(false);
    viewerElement?.scrollTo({ top: 0, left: 0 });
  };

  useLayoutEffect(() => {
    if (!viewerElement || mode !== "scroll" || pdfState !== "ready" || manifestState !== "ready" || pendingScrollPage.current === null) return;
    // Position before IntersectionObserver starts drawing pages at the top.
    const node = pageRefs.current.get(pendingScrollPage.current);
    if (!node) return;
    viewerElement.scrollTo({ top: node.offsetTop - pageSpacing });
    pendingScrollPage.current = null;
  }, [mode, pageSpacing, pdfState, manifestState, viewerElement]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (event.altKey || event.ctrlKey || event.metaKey ||
          target.closest("input, textarea, select, [contenteditable=true]")) return;
      if (event.key === "Escape" && zoomOpen) {
        event.preventDefault(); event.stopPropagation(); setZoomOpen(false);
        return;
      }
      if (event.key === "Escape" && spacingOpen) {
        event.preventDefault(); event.stopPropagation(); setSpacingOpen(false);
        return;
      }
      if (event.key === "Escape" && focusMode) {
        event.preventDefault(); event.stopPropagation(); setFocusMode(false);
        requestAnimationFrame(() => contentsButton.current?.focus()); return;
      }
      if (event.key.toLowerCase() === "f") {
        event.preventDefault(); setFocusMode((active) => !active); setIndexOpen(false); setSpacingOpen(false); return;
      }
      if (event.key === "Escape" && indexOpen) {
        event.preventDefault();
        event.stopPropagation();
        setIndexOpen(false);
        contentsButton.current?.focus();
        return;
      }
      if (event.key === "ArrowRight" || event.key === "PageDown") {
        event.preventDefault(); turnPage(1);
      } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
        event.preventDefault(); turnPage(-1);
      } else if (event.key === "Home") {
        event.preventDefault(); navigate(mode === "spread" ? model.front : 1);
      } else if (event.key === "End") {
        event.preventDefault(); goToPage(pageCount);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [goToPage, navigate, mode, model.front, indexOpen, spacingOpen, zoomOpen, focusMode, pageCount, turnPage]);

  useEffect(() => () => {
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current);
  }, []);

  const handleViewerScroll = () => {
    if (mode !== "scroll" || !viewerElement || scrollFrameRef.current !== null) return;
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      const anchor = viewerElement.scrollTop + viewerElement.clientHeight * 0.4;
      let visiblePage = 1;
      for (const [number, node] of pageRefs.current) {
        if (node.offsetTop <= anchor) visiblePage = number;
        else break;
      }
      turnTarget.current = visiblePage;
      setCurrentPage(visiblePage);
    });
  };

  const ready = pdfState === "ready" && manifestState === "ready";
  const showJacket = opening && !(mode === "spread" && spread.closed);
  const progress = pageCount > 1 ? ((pdfPage - 1) / (pageCount - 1)) * 100 : 0;
  const atStart = mode === "spread" ? spread.closed === "front" : firstPage <= 1;
  const atEnd = mode === "spread" ? spread.closed === "back" : lastPage >= pageCount;
  const unnumbered = mode === "spread" && (spread.closed === "back" || spread.faces[0] === "blank" || (atStart && !hasCover));
  const coverLabel = mode !== "spread" ? null : atStart ? "Front cover" : atEnd ? "Back cover" : unnumbered ? "Endpaper" : null;
  const visiblePageLabel = lastPage > firstPage ? `${firstPage}–${lastPage}` : `${firstPage}`;

  if (!book) return null;

  const modes = (
    <div className="reader-modes" role="group" aria-label="Reading layout">
      {READING_MODES.map(({ value, label, Icon }) => (
        <button key={value} type="button" aria-label={label} title={label}
          aria-pressed={mode === value} onClick={() => changeMode(value)}>
          <Icon size={16} /><span>{value === "page" ? "Page" : value === "spread" ? "Spread" : "Scroll"}</span>
        </button>
      ))}
    </div>
  );
  const zoomControls = (
    <div className="reader-zoom" role="group" aria-label="Page zoom">
      <button type="button" className="reader-icon-button" aria-label="Zoom out" title="Zoom out"
        disabled={zoom <= MIN_ZOOM || !ready} onClick={() => setZoom(clampZoom(zoom - ZOOM_STEP))}><Minus size={16} /></button>
      <button type="button" className="reader-fit" aria-label="Fit page" title="Fit entire page" disabled={!ready}
        onClick={() => { setZoom(1); setFitWidth(false); viewerElement?.scrollTo({ top: 0, left: 0 }); }}>
        {zoom === 1 ? (fitWidth ? "Width" : "Fit") : `${Math.round(zoom * 100)}%`}
      </button>
      <button type="button" className="reader-icon-button" aria-label="Zoom in" title="Zoom in"
        disabled={zoom >= MAX_ZOOM || !ready} onClick={() => setZoom(clampZoom(zoom + ZOOM_STEP))}><Plus size={16} /></button>
    </div>
  );
  const themeButton = (
    <button type="button" className="reader-icon-button reader-theme-button" aria-label={darkMode ? "Switch to light mode" : "Switch to dark mode"}
      title={darkMode ? "Light mode" : "Dark mode"} aria-pressed={darkMode} onClick={toggleTheme}>
      {darkMode ? <Sun size={17} /> : <Moon size={17} />}
    </button>
  );
  const bookmark = (
    <button type="button" className="reader-icon-button reader-bookmark-button" disabled={!ready || unnumbered}
      aria-label={bookmarks.includes(firstPage) ? "Remove bookmark" : "Bookmark page"}
      title={bookmarks.includes(firstPage) ? "Remove bookmark" : "Bookmark this page"}
      aria-pressed={bookmarks.includes(firstPage)} onClick={() => setBookmarks((pages) =>
        pages.includes(firstPage) ? pages.filter((page) => page !== firstPage) : [...pages, firstPage])}>
      <Bookmark size={17} fill={bookmarks.includes(firstPage) ? "currentColor" : "none"} />
    </button>
  );
  const progressControl = (
    <div className="reader-progress"><input type="range" aria-label="Reading progress" min={1} max={pageCount || 1}
      value={pdfPage} disabled={!ready} onChange={(event) => goToPage(Number(event.target.value))} />
      <span>{Math.round(progress)}%</span></div>
  );

  return (
    <div className={cn("book-reader", focusMode && "reader-focus-mode", className)} data-theme={darkMode ? "dark" : "light"} data-dark-paper={darkMode && darkPaper} data-turning={!!activeTurn} style={{ "--page-spacing": `${pageSpacing + rim}px` } as CSSProperties}>
      <header className="reader-toolbar">
        <div className="reader-identity">
          <button ref={contentsButton} type="button" className="reader-icon-button" aria-label="Contents"
            title="Contents" aria-expanded={indexOpen} aria-controls="reader-contents"
            data-active={indexOpen} onClick={() => { setIndexOpen(!indexOpen); setSpacingOpen(false); setZoomOpen(false); }}>
            <List size={21} />
          </button>
          <span className="reader-toolbar-divider" />
          <div className="reader-book-title" title={`${book.title} · ${book.classLabel}`}>
            <strong>{book.title}</strong><span>{book.classLabel}</span>
          </div>
        </div>
        <div className="small-screen-tools">{modes}</div>
        <div className="reader-tools">
          <div className="small-screen-tools">{zoomControls}</div>
          <button className="reader-icon-button desktop-zoom" aria-label="Zoom" title="Zoom" aria-expanded={zoomOpen}
            onClick={() => { setZoomOpen(!zoomOpen); setSpacingOpen(false); }}><Search /></button>
          {zoomOpen && <div className="reader-spacing-panel desktop-zoom-panel">{zoomControls}</div>}
          <div className="desktop-bookmark">{bookmark}</div>
          <div className="reader-spacing-control">
            <button type="button" className="reader-icon-button" aria-label="Reading settings" title="Reading settings"
              aria-expanded={spacingOpen} aria-controls="reader-spacing-panel" data-active={spacingOpen}
              onClick={() => { setSpacingOpen(!spacingOpen); setZoomOpen(false); }}><SlidersHorizontal size={17} /><span className="desktop-type">Aa</span></button>
            {spacingOpen && <div className="reader-spacing-panel" id="reader-spacing-panel" role="region" aria-label="Page margins">
              <div className="reader-spacing-heading"><strong>Reading settings</strong><button type="button" className="reader-icon-button" aria-label="Close page margins" onClick={() => setSpacingOpen(false)}><X size={15} /></button></div>
              <div className="desktop-settings">
                {modes}
                <div className="reader-settings-actions">{themeButton}{downloadAction}{progressControl}</div>
              </div>
              <div className="reader-fit-options" role="group" aria-label="Page fitting">
                <button type="button" aria-pressed={!fitWidth} onClick={() => { setFitWidth(false); setZoom(1); }}>Fit page</button>
                <button type="button" aria-pressed={fitWidth} onClick={() => { setFitWidth(true); setZoom(1); }}>Fit width</button>
              </div>
              <label htmlFor="reader-spacing">Space around page <output>{pageSpacing}px</output></label>
              <input id="reader-spacing" type="range" min="0" max="48" step="4" value={pageSpacing} onChange={(event) => setPageSpacing(Number(event.target.value))} />
              <label htmlFor="reader-crop">Trim printed margins <output>{Math.round(pageCrop * 100)}%</output></label>
              <input id="reader-crop" type="range" min="0" max="10" step="1" value={Math.round(pageCrop * 100)} onChange={(event) => setPageCrop(Number(event.target.value) / 100)} />
              <p>Trimming enlarges the print and hides the page edges.</p>
              {darkMode && <label className="reader-dark-paper-option"><input type="checkbox" checked={darkPaper}
                onChange={(event) => {
                  setDarkPaper(event.target.checked);
                  try { localStorage.setItem("ncert-reader-dark-paper", String(event.target.checked)); } catch { /* Optional persistence. */ }
                }} />Dark PDF pages</label>}
              <button type="button" className="reader-spacing-reset" onClick={() => { setPageSpacing(0); setPageCrop(0); setZoom(1); setFitWidth(false); }}>Reset margins</button>
            </div>}
          </div>
          <div className="small-screen-tools">{themeButton}{downloadAction}</div>
          <button type="button" className="reader-icon-button reader-focus-button" aria-label="Focus mode" title="Focus mode (F)"
            onClick={() => { setFocusMode(true); setZoomOpen(false); setIndexOpen(false); setSpacingOpen(false); }}><Maximize2 size={17} /></button>
          <span className="reader-toolbar-divider reader-action-divider" />
          {closeAction}
        </div>
      </header>

      <div className="reader-body">
        {indexOpen && <>
          <button className="reader-drawer-scrim" aria-label="Dismiss contents" onClick={() => setIndexOpen(false)} />
          <aside className="reader-contents" id="reader-contents" aria-label="Table of contents">
            <div className="reader-contents-heading"><span>Contents</span>
              <button type="button" className="reader-icon-button" aria-label="Close contents" onClick={() => {
                setIndexOpen(false); contentsButton.current?.focus();
              }}><X size={16} /></button>
            </div>
            <nav aria-label="Chapters" className="reader-chapters">
              {bookmarks.length > 0 && <div className="reader-bookmarks">
                <p>BOOKMARKS</p><div>{[...bookmarks].sort((a, b) => a - b).map((page) =>
                  <button key={page} type="button" aria-label={`Go to bookmark, page ${page}`} onClick={() => {
                    goToPage(page);
                    if (window.matchMedia("(max-width: 767px)").matches) setIndexOpen(false);
                  }}><Bookmark size={11} />{page}</button>)}</div>
              </div>}
              {sections.map((section) => (
                <button type="button" key={section.id} disabled={!ready}
                  aria-label={`${section.label}, page ${section.startPage}`}
                  aria-current={section.id === activeSection?.id ? "location" : undefined}
                  onClick={() => {
                    goToPage(section.startPage);
                    if (window.matchMedia("(max-width: 767px)").matches) {
                      setIndexOpen(false); contentsButton.current?.focus();
                    }
                  }}>
                  <span>{section.label}</span><span>{section.startPage}</span>
                </button>
              ))}
            </nav>
            <div className="reader-contents-footer">NCERT EDITION<span>{pageCount ? `${pageCount} pages` : "Opening book…"}</span></div>
          </aside>
        </>}

        <main className="reader-workspace" aria-label="Book pages">
          <div className="reader-viewport" onPointerDown={() => { setSpacingOpen(false); setZoomOpen(false); }} ref={viewerRef} onScroll={handleViewerScroll}
            onTouchStart={(event) => { const touch = event.touches[0]; touchStart.current = { x: touch.clientX, y: touch.clientY }; }}
            onTouchEnd={(event) => {
              const start = touchStart.current; touchStart.current = null;
              if (!start || zoom > 1 || mode === "scroll" || draggable) return;
              const touch = event.changedTouches[0];
              const dx = touch.clientX - start.x; const dy = touch.clientY - start.y;
              if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) turnPage(dx < 0 ? 1 : -1);
            }}>
            {manifestState === "error" || pdfState === "error" ? (
              <ReaderMessageState title="Couldn’t open this book" description={manifestError ?? pdfError ?? "Please close the reader and try again."} />
            ) : ready || mode === "spread" ? (
              <div className={cn("reader-pages", mode === "scroll" ? "reader-pages-scroll" : "reader-pages-paged",
                mode === "spread" && "reader-pages-spread")}
                data-direction={direction}
                style={{
                  "--paper-width": `${paperWidth}px`, "--paper-height": `${paperHeight}px`,
                  "--reader-left-depth": `${geometry.left}px`, "--reader-right-depth": `${geometry.right}px`,
                  "--reader-foot": `${foot}px`, "--binding": binding,
                } as CSSProperties}
                data-draggable={draggable}
                data-opening={showJacket}
                key={mode === "scroll" ? "scroll" : "paged"}>
                <ReaderVolume volumeRef={volumeRef} geometry={mode === "spread" ? geometry : null}
                  closed={spread.closed} turn={activeTurn} viewport={viewerElement}
                  darkPaper={darkMode && darkPaper} onFinish={finishTurn}>
                  {pageNumbers.map((pageNumber, slot) => (
                    <div className="reader-paper" key={mode === "scroll" ? pageNumber : slot}
                      style={activeTurn ? { opacity: 0 } : undefined}
                      data-edge={slot === 1 ? "right" : "left"}
                      data-face={typeof pageNumber === "number" ? "paper" : pageNumber}
                      {...(draggable ? drag.handlers : {})}
                      ref={mode === "scroll" && typeof pageNumber === "number" ? (node) => {
                        if (node) pageRefs.current.set(pageNumber, node);
                        else pageRefs.current.delete(pageNumber);
                      } : undefined}>
                      {draggable && <span className="reader-stack-grip" aria-hidden="true"
                        title="Drag across to turn several sheets. Slide up or down first to adjust." />}
                      {typeof pageNumber === "number" && pdfDocument ? (
                        <PdfPageCanvas onSettled={finishOpening} fitWidth={fitWidth} crop={pageCrop} eager={mode !== "scroll"} displayZoom={zoom}
                          outputScaleLimit={mode === "spread" ? 1.5 : Infinity} pageNumber={pageNumber} pdfDocument={pdfDocument}
                          renderZoom={renderZoom} scrollRoot={viewerElement}
                          viewerHeight={layoutHeight} viewerWidth={layoutWidth} />
                      ) : pageNumber === "lining" ? (
                        <BookBoard book={book} front={slot === 0} closed={!!spread.closed}>
                          {pdfDocument && slot === 0 && hasCover && sections[0].href.endsWith(".pdf") ? (
                            <PdfPageCanvas onSettled={finishOpening} fitWidth={false} crop={0} eager displayZoom={zoom}
                              outputScaleLimit={1.5} pageNumber={1} pdfDocument={pdfDocument}
                              renderZoom={renderZoom} scrollRoot={viewerElement} viewerHeight={layoutHeight} viewerWidth={layoutWidth} />
                          ) : null}
                        </BookBoard>
                      ) : <div className="page-surface" aria-label="Blank reverse" />}
                    </div>
                  ))}
                </ReaderVolume>
              </div>
            ) : null}
          </div>
          {showJacket && manifestState !== "error" && pdfState !== "error" && (
            <div className="reader-loading" role="status" aria-label={`Opening ${book.title}`}>
              <div className="opening-cover"><BookJacket eager book={book} caption={book.classLabel} /></div>
            </div>
          )}
          {drag.hint && <output className="reader-drag-hint">{drag.hint}</output>}
        </main>
      </div>

      <footer className="reader-footer">
        <div className="reader-rail-title" title={`${book.title} · ${book.classLabel}`}><strong>{book.title}</strong><span>{book.classLabel}</span></div>
        <div className="reader-location"><span>{coverLabel ?? activeSection?.label ?? "Opening book…"}</span><span className="reader-key-hint" title="Use left and right arrow keys to turn pages">← →</span></div>
        <div className="small-screen-tools">{bookmark}</div>
        <div className="reader-pagination">
          <button type="button" className="reader-icon-button" aria-label="Go to previous page" disabled={!ready || atStart} onClick={() => turnPage(-1)}><ChevronLeft size={16} /></button>
          <div className="reader-page-position" aria-label={`Pages ${visiblePageLabel} of ${pageCount || "unknown"}`}>
            <strong>{visiblePageLabel}</strong><span>of {pageCount || "—"}</span>
          </div>
          <form title={`Pages ${visiblePageLabel} of ${pageCount} · Enter page number`} onSubmit={(event) => {
            event.preventDefault();
            const value = Number(new FormData(event.currentTarget).get("page"));
            if (Number.isFinite(value)) goToPage(value);
          }}>
            <label htmlFor="reader-page-number">Go to</label>
            <input id="reader-page-number" name="page" aria-label="Page number" type="number" min={1} max={pageCount || 1}
              key={currentPage} defaultValue={firstPage} disabled={!ready} />
            <span className="desktop-count">of<br />{pageCount || "—"}</span>
          </form>
          <button type="button" className="reader-icon-button" aria-label="Go to next page" disabled={!ready || atEnd} onClick={() => turnPage(1)}><ChevronRight size={16} /></button>
        </div>
        <div className="small-screen-tools">{progressControl}</div>
        <span className="sr-only" role="status" aria-live="polite">{ready ? coverLabel ?? `Page ${firstPage}${lastPage > firstPage ? ` to ${lastPage}` : ""} of ${pageCount}` : "Loading book"}</span>
      </footer>
      {focusMode && <div className="reader-focus-controls">
        <button type="button" className="reader-icon-button" aria-label="Exit focus mode" title="Exit focus mode (Esc)" onClick={() => setFocusMode(false)}><Minimize2 size={16} /></button>
        <button type="button" className="reader-icon-button" aria-label="Previous page in focus mode" disabled={atStart} onClick={() => turnPage(-1)}><ChevronLeft size={16} /></button>
        <span>{visiblePageLabel} of {pageCount}</span>
        <button type="button" className="reader-icon-button" aria-label="Next page in focus mode" disabled={atEnd} onClick={() => turnPage(1)}><ChevronRight size={16} /></button>
      </div>}
    </div>
  );
}
