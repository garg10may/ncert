import { getNcertCatalogBook } from "./catalog";
import { chapterCodes } from "./chapters";
import { NcertServiceError } from "./errors";
import library from "./library.json";
import { signBookUrl, type StoredBook } from "./storage";
import type { NcertBookManifest } from "./types";

const editions: Record<string, StoredBook> = library;

function editionFor(id: string) {
  if (process.env.NCERT_SOURCE_MODE === "fixture" || !process.env.BOOK_WORKER_URL) return;
  const book = getNcertCatalogBook(id);
  if (!book) throw new NcertServiceError("Unknown book", 404);
  const edition = editions[id];
  if (!edition || !process.env.BOOK_SIGNING_KEY) {
    throw new NcertServiceError("This book is not available in storage.", 503);
  }
  return { book, edition };
}

export function storedManifest(id: string): NcertBookManifest | undefined {
  const stored = editionFor(id);
  if (!stored) return;
  const { book, edition } = stored;
  const codes = chapterCodes(book);
  if (codes.length !== edition.pages.length) throw new NcertServiceError("Inconsistent book index", 503);

  const pdfHref = `/api/books/${id}/download?inline=1&v=${edition.revision}-${edition.bytes}`;
  const previewHref = `/api/books/${id}/cover`;
  let startPage = 1;
  const sections = [1, ...edition.pages].map((pageCount, index) => {
    const code = codes[index - 1];
    const section = {
      id: index === 0 ? "00-cover" : `${String(index).padStart(2, "0")}-${code}`,
      label: index === 0 ? "Cover" : code === "ps" ? "Prelims" : `Chapter ${index - 1}`,
      href: index === 0 ? previewHref : `${pdfHref}#page=${startPage}`,
      sourceType: "asset" as const,
      includeInFullBook: true,
      kind: index === 0 ? "cover" as const : "content" as const,
      pageCount, startPage,
    };
    startPage += pageCount;
    return section;
  });
  return {
    book, sections, previewHref, pdfHref, pdfBytes: edition.bytes,
    signedPdfUrl: storedUrl(id),
    sourceSummary: { coverSource: "external-asset", sectionCount: sections.length },
    assemblyNotes: ["The cover, prelims and chapters are stored in one PDF."],
    warnings: [],
  };
}

export function storedUrl(id: string, cover = false) {
  const stored = editionFor(id);
  if (!stored) return;
  return signBookUrl(process.env.BOOK_WORKER_URL!, id, stored.edition, cover, process.env.BOOK_SIGNING_KEY!);
}

// Serve small covers from the same origin for canvas colour sampling. Vercel's
// CDN can reuse each one across readers without another Worker invocation.
export async function storedCover(id: string) {
  const url = storedUrl(id, true);
  if (!url) return;
  const response = await fetch(url, { cache: "no-store" });
  const type = response.headers.get("content-type");
  if (!response.ok || !type?.startsWith("image/")) throw new NcertServiceError("Cover unavailable", 503);
  return new Response(response.body, {
    headers: {
      "content-type": type,
      "cache-control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400",
    },
  });
}
