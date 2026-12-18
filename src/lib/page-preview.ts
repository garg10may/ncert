import type { ReaderDocument } from "./reader-document";

export type PageLayout = {
  width: number;
  height: number;
  zoom: number;
  crop: number;
  fitWidth: boolean;
};

export function getFitScale(
  pageWidth: number, pageHeight: number, viewerWidth: number, viewerHeight: number,
  crop = 0, fitWidth = false,
) {
  const visibleFraction = 1 - crop * 2;
  const widthScale = Math.max(1, viewerWidth) / (pageWidth * visibleFraction);
  return fitWidth ? widthScale : Math.min(widthScale, Math.max(1, viewerHeight) / (pageHeight * visibleFraction));
}

async function draw(pdf: ReaderDocument, number: number, layout: PageLayout, signal: AbortSignal, density: number) {
  const page = await pdf.getPage(number);
  signal.throwIfAborted();
  const base = page.getViewport({ scale: 1 });
  const { width, height, zoom, crop, fitWidth } = layout;
  const scale = getFitScale(base.width, base.height, width, height, crop, fitWidth) * zoom;
  const viewport = page.getViewport({ scale });
  const ratio = Math.min(density, Math.sqrt(8_000_000 / (viewport.width * viewport.height)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(viewport.width * ratio));
  canvas.height = Math.max(1, Math.ceil(viewport.height * ratio));
  const task = page.render({
    canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0],
    background: "white",
  });
  const cancel = () => task.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await task.promise;
    signal.throwIfAborted();
    return { canvas, width: base.width, height: base.height };
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}

type Preview = Awaited<ReturnType<typeof draw>>;
type Entry = { promise: Promise<Preview>; controller: AbortController; readers: number; pixels: number };
const previews = new WeakMap<ReaderDocument, Map<string, Entry>>();
const details = new WeakMap<ReaderDocument, Map<string, Entry>>();

// A prefetch, curl and live page may all need the same bitmap. Cancel unfinished
// work only when the last consumer leaves. Budget ~32 MB each for previews
// and sharp pages, so refinements never evict upcoming turn surfaces.
export async function renderSheet(pdf: ReaderDocument, number: number, layout: PageLayout, signal: AbortSignal, density = 1) {
  signal.throwIfAborted();
  const caches = density > 1 ? details : previews;
  const cache = caches.get(pdf) ?? new Map<string, Entry>();
  caches.set(pdf, cache);
  const key = [number, density, layout.width, layout.height, layout.zoom, layout.crop, layout.fitWidth].join(":");
  let entry = cache.get(key);
  if (!entry) {
    const controller = new AbortController();
    const promise = draw(pdf, number, layout, controller.signal, density);
    const item = { controller, promise, readers: 0, pixels: 0 };
    entry = item;
    void promise.then(({ canvas }) => {
      item.pixels = canvas.width * canvas.height;
      let pixels = 0;
      let count = 0;
      for (const [id, cached] of Array.from(cache).reverse()) {
        if (!cached.pixels) continue;
        pixels += cached.pixels;
        if (++count > 10 || pixels > 8_000_000) cache.delete(id);
      }
    }, () => {
      if (cache.get(key) === item) cache.delete(key);
    });
  }
  cache.delete(key);
  cache.set(key, entry);
  const current = entry;
  current.readers++;
  const release = () => {
    if (--current.readers === 0 && !current.pixels) {
      current.controller.abort();
      if (cache.get(key) === current) cache.delete(key);
    }
  };
  signal.addEventListener("abort", release, { once: true });
  try {
    const result = await current.promise;
    signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", release);
    if (!signal.aborted) release();
  }
}
