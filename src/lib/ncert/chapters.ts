import type { NcertCatalogBook } from "./types";

// NCERT counts chapters in the catalogue, but some PDF filenames skip numbers
// between parts. Preserve the order in the corresponding official archives.
const chapterNumbers: Record<string, number[]> = {
  jewe2: [1, 2, 3, 5, 6, 7, 8],
  jehp1: [1, 2, 3, 4, 5, 7, 9, 10, 11, 12],
  keww1: [1, 2, 3, 4, 5, 6, 7, 8, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 31, 32, 33, 34, 35, 36, 37],
  kehb1: [1, 2, 3, 4, 5, 6, 11, 12, 13, 14, 15, 16],
  lekl1: [1, 2, 3, 4, 5, 11, 12, 13, 14, 15, 16, 17, 18, 21, 22, 23, 24, 25, 26, 31, 32],
  lefl1: [1, 2, 3, 4, 5, 6, 7, 8, 11, 12, 13, 14, 15],
};

export function chapterCodes(book: NcertCatalogBook) {
  const count = Number(book.routeQuery.split("-")[1]);
  const numbers = chapterNumbers[book.id] ?? Array.from({ length: count }, (_, i) => i + 1);
  return ["ps", ...numbers.map(n => String(n).padStart(2, "0"))];
}
