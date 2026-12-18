// Store individual, versioned PDF slices. Cache Storage rejects HTTP 206
// responses, so store the verified bytes under a distinct key per slice.
export const CHUNK_SIZE = 1024 * 1024;
const MAX_CHUNKS = 1024; // 1 GiB across all books
const accessKey = "ncert-last-read:";
const recent = new Map<string, number>();

function touch(book: string) {
  const now = Date.now();
  if (now - (recent.get(book) ?? 0) < 1000) return;
  recent.set(book, now);
  try { localStorage.setItem(accessKey + book, String(now)); } catch { /* Session only. */ }
}

function lastRead(book: string) {
  try { return Number(localStorage.getItem(accessKey + book)) || recent.get(book) || 0; }
  catch { return recent.get(book) ?? 0; }
}

async function trimCache(cache: Cache) {
  const entries = await cache.keys();
  if (entries.length > MAX_CHUNKS) {
    // Rank books once per eviction. Within a book, remove the oldest slices first.
    const dates = new Map<string, number>();
    const ranked = entries.map(entry => {
      const book = new URL(entry.url).searchParams.get("v") ?? "";
      if (!dates.has(book)) dates.set(book, lastRead(book));
      return { entry, date: dates.get(book)! };
    });
    ranked.sort((a, b) => a.date - b.date);
    await Promise.all(ranked.slice(0, entries.length - MAX_CHUNKS).map(({ entry }) => cache.delete(entry)));
  }
}

export async function readBookRange(url: string, length: number, begin: number, end: number, signal: AbortSignal, signedUrl?: string) {
  const slices = [];
  for (let start = begin; start < end; start += CHUNK_SIZE) {
    const stop = Math.min(start + CHUNK_SIZE, end);
    slices.push({ start, stop, key: url + "&slice=" + start + "-" + stop });
  }
  let cache: Cache | undefined;
  try {
    if (typeof caches !== "undefined") {
      touch(new URL(url, "https://localhost").searchParams.get("v") ?? "");
      cache = await caches.open("ncert-pdf-ranges-v1");
      const storage = cache;
      const hits = await Promise.all(slices.map(({ key }) => storage.match(key)));
      if (hits.every(hit => hit !== undefined)) {
        const bytes = hits.length > 1 ? new Uint8Array(end - begin) : undefined;
        let valid = true;
        for (const [i, { start, stop }] of slices.entries()) {
          const part = await hits[i].arrayBuffer();
          if (part.byteLength !== stop - start) { valid = false; break; }
          if (!bytes) return new Uint8Array(part);
          bytes.set(new Uint8Array(part), start - begin);
        }
        if (valid && bytes) return bytes;
      }
    }
  } catch { /* Browsers may disable persistent storage. */ }

  // Use the Worker directly for the first hour, then let the stable app URL
  // renew the signature. A long reading session can outlive its first link.
  const expiry = signedUrl && Number(new URL(signedUrl).searchParams.get("expires"));
  const direct = expiry && Number(expiry) * 1000 > Date.now() + 60_000 ? signedUrl : undefined;
  const options = { headers: { Range: `bytes=${begin}-${end - 1}` }, signal };
  let response = await fetch(direct ?? url, options);
  if (direct && response.status === 403) response = await fetch(url, options);
  if (response.status !== 206 || response.headers.get("content-range") !== `bytes ${begin}-${end - 1}/${length}`) {
    await response.body?.cancel();
    throw new Error("The requested book pages are unavailable. Please reopen the book.");
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== end - begin) throw new Error("Incomplete PDF range");
  // Response copies the data before PDF.js takes ownership of the buffer.
  if (cache) {
    const storage = cache;
    const writes = slices.map(async ({ key, start, stop }) => {
      const part = new Response(bytes.subarray(start - begin, stop - begin));
      await storage.put(key, part);
    });
    void Promise.allSettled(writes).then(() => trimCache(storage)).catch(() => {});
  }
  return bytes;
}

type Link = { saveData?: boolean; effectiveType?: string; downlink?: number; type?: string };

export function canFillBook(length: number, link?: Link) {
  return length > CHUNK_SIZE && length <= 48 * CHUNK_SIZE &&
    !link?.saveData && link?.type !== "cellular" &&
    (!link?.effectiveType || link.effectiveType === "4g") &&
    (link?.downlink === undefined || link.downlink >= 5);
}

// One low-priority read, from the first gap through the last. R2 doesn't
// support multiple ranges in one request. Keep completed slices on cancellation.
export async function fillBook(url: string, length: number, signed: string, signal: AbortSignal) {
  const link = (navigator as Navigator & { connection?: Link }).connection;
  if (!canFillBook(length, link) || !navigator.onLine || typeof caches === "undefined") return;
  const expires = Number(new URL(signed).searchParams.get("expires"));
  if (!(expires * 1000 > Date.now() + 120_000)) return;
  const guard = "ncert-fill:" + url;
  if (Date.now() - Number(localStorage.getItem(guard)) < 86400000) return;
  const estimate = await navigator.storage?.estimate?.();
  if (estimate?.quota && estimate.quota - (estimate.usage ?? 0) < length * 2) return;

  const cache = await caches.open("ncert-pdf-ranges-v1");
  const missing = new Map<number, string>();
  for (let start = 0; start < length; start += CHUNK_SIZE) {
    const key = url + "&slice=" + start + "-" + Math.min(length, start + CHUNK_SIZE);
    if (!(await cache.match(key))) missing.set(start, key);
    signal.throwIfAborted();
  }
  if (!missing.size) return;
  const begin = Math.min(...missing.keys());
  const end = Math.min(length, Math.max(...missing.keys()) + CHUNK_SIZE);
  localStorage.setItem(guard, String(Date.now()));
  const response = await fetch(signed, {
    signal, priority: "low", headers: { Range: `bytes=${begin}-${end - 1}` },
  });
  if (response.status !== 206 || response.headers.get("content-range") !== `bytes ${begin}-${end - 1}/${length}`) {
    await response.body?.cancel();
    return;
  }
  const reader = response.body?.getReader();
  if (!reader) return;
  let start = begin;
  let used = 0;
  const buffer = new Uint8Array(CHUNK_SIZE);
  try {
    while (start < end) {
      const { value, done } = await reader.read();
      if (done) break;
      for (let offset = 0; offset < value.length && start < end;) {
        signal.throwIfAborted();
        const size = Math.min(CHUNK_SIZE, end - start);
        const count = Math.min(size - used, value.length - offset);
        buffer.set(value.subarray(offset, offset + count), used);
        used += count;
        offset += count;
        if (used === size) {
          const key = missing.get(start);
          if (key) await cache.put(key, new Response(buffer.subarray(0, size)));
          start += size;
          used = 0;
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    await trimCache(cache);
  }
}
