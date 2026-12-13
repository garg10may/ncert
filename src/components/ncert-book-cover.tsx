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
        {isDownloading ? (
          <div className="pointer-events-none absolute inset-x-2 top-2 z-30 flex justify-center">
            <span className="inline-flex items-center gap-1 rounded-full border border-amber-200/40 bg-stone-950/78 px-2.5 py-1 text-[0.56rem] font-semibold uppercase tracking-[0.18em] text-amber-50 shadow-[0_10px_24px_-16px_rgba(17,12,8,0.95)] backdrop-blur-sm">
              <LoaderCircle className="size-3 animate-spin" />
              Downloading
            </span>
          </div>
        ) : null}
      </button>

      <button
        aria-label={`${isDownloading ? "Downloading" : "Download"} ${label} PDF`}
        className="absolute top-2 left-2 z-20 inline-flex items-center gap-1 rounded-[999px] border border-white/12 bg-black/42 px-2 py-1 text-[0.6rem] uppercase tracking-[0.24em] text-white/90 opacity-0 shadow-[0_8px_18px_-14px_rgba(17,12,8,0.8)] transition duration-300 pointer-events-none group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100 hover:bg-black/56 focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-200/80 disabled:cursor-wait disabled:bg-black/72 disabled:opacity-100 disabled:pointer-events-auto"
        disabled={isDownloading}
        onClick={(event) => {
          event.stopPropagation();
          onDownload();
        }}
        type="button"
      >
        {isDownloading ? <LoaderCircle className="size-3 animate-spin" /> : <Download className="size-3" />}
        {isDownloading ? "Downloading" : "Download"}
      </button>
    </div>
  );
}
