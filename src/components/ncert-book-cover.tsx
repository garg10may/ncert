"use client";

import { Download, LoaderCircle } from "lucide-react";
import { BookJacket } from "./book-jacket";
import { loadPdfJs } from "@/components/ncert-book-reader";
import type { NcertCatalogBook } from "@/lib/ncert/types";

type NcertBookCoverProps = {
  book: NcertCatalogBook;
  onOpen: () => void;
  onDownload: () => void;
  isDownloading?: boolean;
  caption: string;
};

export function NcertBookCover({
  book,
  onOpen,
  onDownload,
  isDownloading = false,
  caption,
}: NcertBookCoverProps) {
  const label = `${book.classLabel} ${book.subject} ${book.title}`;

  return (
    <div className="group relative shelf-book shrink-0 snap-start">
      <button
        aria-label={`Open ${label}`} title={label}
        className="relative z-10 block aspect-[7/10] w-full translate-y-px overflow-visible text-left transition duration-300 hover:-translate-y-1 focus-visible:-translate-y-1 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-amber-300/65"
        onPointerEnter={() => void loadPdfJs().catch(() => {})}
        onFocus={() => void loadPdfJs().catch(() => {})}
        onClick={onOpen}
        type="button"
      >
        <BookJacket book={book} caption={caption} />
      </button>

      <button
        aria-label={`${isDownloading ? "Downloading" : "Download"} ${label} PDF`}
        title={isDownloading ? "Downloading PDF…" : "Download PDF"}
        aria-busy={isDownloading}
        className="shelf-download"
        disabled={isDownloading}
        onClick={(event) => {
          event.stopPropagation();
          onDownload();
        }}
        type="button"
      >
        {isDownloading ? <LoaderCircle className="size-4 animate-spin" /> : <Download className="size-4" />}
      </button>
    </div>
  );
}
