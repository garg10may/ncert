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
