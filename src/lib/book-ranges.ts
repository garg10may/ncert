// Store individual, versioned PDF slices. Cache Storage rejects HTTP 206
// responses, so store the verified bytes under a distinct key per slice.
export const CHUNK_SIZE = 1024 * 1024;
const MAX_CHUNKS = 64;

async function remember(cache: Cache, key: string, response: Response) {
  await cache.put(key, response);
  const entries = await cache.keys();
  if (entries.length > MAX_CHUNKS) {
    await Promise.all(entries.slice(0, entries.length - MAX_CHUNKS).map(entry => cache.delete(entry)));
  }
}

export async function readBookRange(url: string, length: number, begin: number, end: number, signal: AbortSignal, signedUrl?: string) {
  const cacheable = end - begin <= CHUNK_SIZE;
  const key = url + "&slice=" + begin + "-" + end;
  let cache: Cache | undefined;
  try {
    if (cacheable && typeof caches !== "undefined") {
      cache = await caches.open("ncert-pdf-ranges-v1");
      const hit = await cache.match(key);
      if (hit) {
        const bytes = new Uint8Array(await hit.arrayBuffer());
        if (bytes.length === end - begin) return bytes;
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
  if (cache) void remember(cache, key, new Response(bytes)).catch(() => {});
  return bytes;
}
