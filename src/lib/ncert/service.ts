import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { PDFDocument } from "pdf-lib";
import sanitizeFilename from "sanitize-filename";

import { NcertServiceError, toNcertServiceError } from "@/lib/ncert/errors";
import { getNcertCatalogBook } from "@/lib/ncert/catalog";
import {
  getNcertSourceClient,
  getZipUrl,
  type NcertAssetPayload,
} from "@/lib/ncert/source";
import type { NcertBookManifest, NcertCatalogBook, NcertManifestSection } from "@/lib/ncert/types";

const CACHE_DIR = process.env.NCERT_CACHE_DIR
  ? path.resolve(process.env.NCERT_CACHE_DIR)
  : process.env.VERCEL
    ? path.join(tmpdir(), "ncert-cache")
    : path.join(process.cwd(), ".ncert-cache");

// Share direct chapter requests across Next's separately bundled route handlers.
type AssetCache = Map<string, Promise<NcertAssetPayload | undefined>>;
const processCache = globalThis as typeof globalThis & {
  ncertCovers?: AssetCache;
  ncertEntries?: AssetCache;
  ncertDirectManifests?: Map<string, Promise<NcertBookManifest>>;
};
const manifestCache = processCache.ncertDirectManifests ??= new Map<string, Promise<NcertBookManifest>>();
const compiledBookCache = new Map<string, Promise<Buffer>>();
const coverCache = processCache.ncertCovers ??= new Map<string, Promise<NcertAssetPayload | undefined>>();
const entryAssetCache = processCache.ncertEntries ??= new Map<string, Promise<NcertAssetPayload | undefined>>();

const SECTION_LABELS: Record<string, string> = {
  a1: "Answers I",
  a2: "Answers II",
  an: "Answers",
  ax: "Annexure",
  bt: "Brain Teasers",
  cc: "Cover",
  er: "Errata",
  ex: "Exercises",
  gl: "Glossary",
  gs: "Glossary",
  in: "Index",
  ix: "Appendix",
  lp: "Lekhak Parichay",
  mg: "Magazine",
  pp: "Practice Pages",
  pr: "Appendix",
  ps: "Prelims",
  qa: "Question Answers",
  rf: "References",
  sk: "Sabdkosh",
  sm: "Study Material",
  tn: "Teacher Notes",
  wc: "Worksheet",
};

function getBookOrThrow(bookId: string): NcertCatalogBook {
  const book = getNcertCatalogBook(bookId);
  if (!book) {
    throw new NcertServiceError(`Unknown NCERT book id: ${bookId}`, 404);
  }

  return book;
}

export function resetNcertServiceCaches() {
  manifestCache.clear();
  compiledBookCache.clear();
  coverCache.clear();
  entryAssetCache.clear();
}

function getSourceCacheKey(bookId: string): string {
  return `${getNcertSourceClient().mode}:${bookId}`;
}

function getCompiledBookPath(bookId: string, signature: string): string {
  return path.join(CACHE_DIR, "books", "live", `${bookId}-${signature}.pdf`);
}

function getBookFilename(book: NcertCatalogBook, withClassPrefix = false): string {
  const baseName = withClassPrefix ? `${book.classLabel} - ${book.title}` : book.title;
  return `${sanitizeFilename(baseName) || book.id}.pdf`;
}

async function ensureCacheDir(subdirectory: string): Promise<void> {
  await mkdir(path.join(CACHE_DIR, subdirectory), { recursive: true });
}

function getEntrySuffix(book: NcertCatalogBook, entryName: string): string {
  const basename = path.posix.basename(entryName, path.posix.extname(entryName));
  return basename.startsWith(book.routeKey)
    ? basename.slice(book.routeKey.length).toLowerCase()
    : basename.toLowerCase();
}

function getSectionKind(book: NcertCatalogBook, entryName: string): NcertManifestSection["kind"] {
  const suffix = getEntrySuffix(book, entryName);

  if (suffix === "cc") {
    return "cover";
  }

  if (/^\d{2}$/.test(suffix) || suffix === "ps") {
    return "content";
  }

  return "supplement";
}

function getSectionLabel(book: NcertCatalogBook, entryName: string): string {
  const suffix = getEntrySuffix(book, entryName);

  if (/^\d{2}$/.test(suffix)) {
    return `Chapter ${Number(suffix)}`;
  }

  return SECTION_LABELS[suffix] ?? `Section ${suffix.toUpperCase()}`;
}

type SectionAssetTarget = Pick<NcertManifestSection, "href" | "sourceType">;
type SectionDraft = Omit<NcertManifestSection, "pageCount" | "startPage">;

async function getEntryAsset(bookId: string, entryName: string): Promise<NcertAssetPayload | undefined> {
  const cacheKey = `${getSourceCacheKey(bookId)}:${entryName}`;
  const cached = entryAssetCache.get(cacheKey);
  if (cached) return cached;

  const book = getBookOrThrow(bookId);
  const assetPromise = getNcertSourceClient()
    .getEntryAsset(book, entryName)
    .catch((error) => {
      entryAssetCache.delete(cacheKey);
      throw toNcertServiceError(error);
    });

  entryAssetCache.set(cacheKey, assetPromise);
  return assetPromise;
}

async function getDirectBookData(bookId: string) {
  const book = getBookOrThrow(bookId);
  const chapterRange = book.routeQuery.match(/=(\d+)-(\d+)/);
  if (!chapterRange) {
    throw new NcertServiceError(`Could not determine the chapter range for ${book.title}.`, 500);
  }

  const firstChapter = Number(chapterRange[1]) + 1;
  const lastChapter = Number(chapterRange[2]);
  const entryNames = [
    `${book.routeKey}ps.pdf`,
    ...Array.from({ length: Math.max(0, lastChapter - firstChapter + 1) }, (_, index) =>
      `${book.routeKey}${String(firstChapter + index).padStart(2, "0")}.pdf`),
  ];
  const [cover, entries] = await Promise.all([
    getCoverAsset(bookId),
    Promise.all(entryNames.map((entryName) => getEntryAsset(bookId, entryName))),
  ]);
  const entryAssets = entries.filter((asset): asset is NcertAssetPayload => Boolean(asset));

  if (!entryAssets.length) {
    throw new NcertServiceError(`No chapter PDFs are available for ${book.title}.`, 404);
  }

  return { book, cover, entryAssets };
}

async function getCoverAsset(bookId: string): Promise<NcertAssetPayload | undefined> {
  const cacheKey = getSourceCacheKey(bookId);
  const cached = coverCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const book = getBookOrThrow(bookId);
  const coverPromise = getNcertSourceClient()
    .getCoverAsset(book)
    .catch((error) => {
      coverCache.delete(cacheKey);
      throw toNcertServiceError(error);
    });

  coverCache.set(cacheKey, coverPromise);
  return coverPromise;
}

export async function getImageCoverAsset(bookId: string): Promise<NcertAssetPayload> {
  const cover = await getCoverAsset(bookId);

  if (!cover || !cover.contentType.startsWith("image/")) {
    throw new NcertServiceError(`No image cover available for ${bookId}`, 404);
  }

  return cover;
}

async function loadSectionAsset(
  bookId: string,
  section: SectionAssetTarget,
): Promise<NcertAssetPayload> {
  if (section.sourceType === "asset") {
    const cover = await getCoverAsset(bookId);
    if (!cover || cover.url !== section.href) {
      throw new NcertServiceError(`Cover asset not available for ${bookId}`, 502);
    }
    return cover;
  }

  const asset = await getEntryAsset(bookId, section.href);
  if (!asset) {
    throw new NcertServiceError(`Missing archive entry ${section.href} for ${bookId}`, 404);
  }
  return asset;
}

async function getAssetPageCount(asset: NcertAssetPayload): Promise<number> {
  if (asset.contentType === "application/pdf") {
    const sourcePdf = await PDFDocument.load(asset.bytes);
    return sourcePdf.getPageCount();
  }

  return 1;
}

async function buildBookManifest(bookId: string): Promise<NcertBookManifest> {
  const { book, cover, entryAssets } = await getDirectBookData(bookId);
  const warnings: string[] = [];
  const sectionDrafts: SectionDraft[] = [];
  const coverSource: NcertBookManifest["sourceSummary"]["coverSource"] = cover ? "external-asset" : "none";

  if (cover) {
    sectionDrafts.push({
      id: "00-cover",
      label: "Cover",
      href: cover.url,
      sourceType: "asset",
      includeInFullBook: true,
      kind: "cover",
    });
  }

  sectionDrafts.push(
    ...entryAssets.map((asset, index) => {
      const entryName = path.posix.basename(new URL(asset.url).pathname);
      const suffix = getEntrySuffix(book, entryName);
      if (!SECTION_LABELS[suffix] && !/^\d{2}$/.test(suffix) && suffix !== "cc") {
        warnings.push(`Unmapped section suffix ${suffix.toUpperCase()} was included as a supplement.`);
      }

      return {
        id: `${String(index + 1).padStart(2, "0")}-${suffix}`,
        label: getSectionLabel(book, entryName),
        href: entryName,
        sourceType: "remote-pdf" as const,
        includeInFullBook: true,
        kind: getSectionKind(book, entryName),
      };
    }),
  );

  const sectionAssets = [...(cover ? [cover] : []), ...entryAssets];
  const sections: NcertManifestSection[] = [];
  let nextStartPage = 1;

  for (const [index, section] of sectionDrafts.entries()) {
    const asset = sectionAssets[index];
    const pageCount = await getAssetPageCount(asset);

    sections.push({
      ...section,
      pageCount,
      startPage: nextStartPage,
    });

    nextStartPage += pageCount;
  }

  if (coverSource === "none") {
    warnings.push("This book does not expose a separate cover asset, so preview starts with the first chapter PDF.");
  }

  return {
    book,
    previewHref: cover?.url,
    zipHref: getZipUrl(book),
    sections,
    assemblyNotes: [
      "The reader uses NCERT's standalone chapter PDFs and merges them in book order.",
      "When NCERT exposes a standalone cover, it is prepended to the chapters.",
      "Only the prelims and numbered chapters listed for this book are included.",
    ],
    warnings,
    sourceSummary: {
      zipHref: getZipUrl(book),
      coverSource,
      sectionCount: sections.length,
    },
  };
}

export function getBookManifest(bookId: string): Promise<NcertBookManifest> {
  const cacheKey = getSourceCacheKey(bookId);
  const cached = manifestCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const manifestPromise = buildBookManifest(bookId).catch((error) => {
    manifestCache.delete(cacheKey);
    throw toNcertServiceError(error);
  });

  manifestCache.set(cacheKey, manifestPromise);
  return manifestPromise;
}

async function appendAsset(mergedPdf: PDFDocument, asset: NcertAssetPayload): Promise<void> {
  if (asset.contentType === "application/pdf") {
    const sourcePdf = await PDFDocument.load(asset.bytes);
    const copiedPages = await mergedPdf.copyPages(sourcePdf, sourcePdf.getPageIndices());
    for (const page of copiedPages) {
      mergedPdf.addPage(page);
    }
    return;
  }

  if (asset.contentType === "image/png") {
    const image = await mergedPdf.embedPng(asset.bytes);
    const page = mergedPdf.addPage([image.width, image.height]);
    page.drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
    return;
  }

  if (asset.contentType === "image/jpeg") {
    const image = await mergedPdf.embedJpg(asset.bytes);
    const page = mergedPdf.addPage([image.width, image.height]);
    page.drawImage(image, { x: 0, y: 0, width: image.width, height: image.height });
    return;
  }

  throw new NcertServiceError(`Unsupported NCERT asset type: ${asset.contentType}`, 500);
}

export async function asSectionPdf(asset: NcertAssetPayload): Promise<NcertAssetPayload> {
  if (asset.contentType === "application/pdf") return asset;
  const pdf = await PDFDocument.create();
  await appendAsset(pdf, asset);
  return { ...asset, bytes: await pdf.save(), contentType: "application/pdf" };
}

async function buildCompiledBook(bookId: string): Promise<Buffer> {
  const { book, cover, entryAssets } = await getDirectBookData(bookId);
  const sourceMode = getNcertSourceClient().mode;
  let useDiskCache = sourceMode === "live";
  const signature = createHash("sha256")
    .update(JSON.stringify({ entries: entryAssets.map(({ url }) => url), cover: cover?.url ?? null }))
    .digest("hex")
    .slice(0, 16);
  const cachePath = getCompiledBookPath(book.id, signature);

  if (useDiskCache) {
    try {
      await ensureCacheDir(path.join("books", sourceMode));
    } catch {
      useDiskCache = false;
    }
  }

  if (useDiskCache) {
    try {
      await stat(cachePath);
      return await readFile(cachePath);
    } catch {
      // Cache miss.
    }
  }

  try {
    const mergedPdf = await PDFDocument.create();

    if (cover) {
      await appendAsset(mergedPdf, cover);
    }

    for (const asset of entryAssets) {
      await appendAsset(mergedPdf, asset);
    }

    const bytes = Buffer.from(await mergedPdf.save());

    if (useDiskCache) {
      try {
        await writeFile(cachePath, bytes);
      } catch {
        // A cache write failure should not fail the download response.
      }
    }

    return bytes;
  } catch (error) {
    throw new NcertServiceError(`Could not compile ${book.title}.`, 500, { cause: error });
  }
}

export function getCompiledBook(bookId: string): Promise<Buffer> {
  const cacheKey = getSourceCacheKey(bookId);
  const cached = compiledBookCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const compiledPromise = buildCompiledBook(bookId).catch((error) => {
    compiledBookCache.delete(cacheKey);
    throw toNcertServiceError(error);
  });
  compiledBookCache.set(cacheKey, compiledPromise);
  return compiledPromise;
}

export async function getPreviewAsset(bookId: string): Promise<NcertAssetPayload> {
  const manifest = await getBookManifest(bookId);
  for (const section of manifest.sections) {
    try {
      return await loadSectionAsset(bookId, section);
    } catch {
      // Try the next section if the preferred preview asset is temporarily unavailable.
    }
  }

  throw new NcertServiceError(`No preview section found for ${bookId}`, 404);
}

export async function getSectionAsset(
  bookId: string,
  sectionId: string,
): Promise<NcertAssetPayload> {
  const manifest = await getBookManifest(bookId);
  const section = manifest.sections.find((entry) => entry.id === sectionId);

  if (!section) {
    throw new NcertServiceError(`Section ${sectionId} not found for ${bookId}`, 404);
  }

  return loadSectionAsset(bookId, section);
}

export function getDownloadFilename(bookId: string): string {
  const book = getNcertCatalogBook(bookId);
  if (!book) {
    return `${bookId}.pdf`;
  }

  return getBookFilename(book);
}
