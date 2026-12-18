// Cloudflare Workers Free. Each request performs at most one R2 read.
// Only the public P-256 key lives here. Vercel signs short-lived URLs.
const algorithm = { name: "ECDSA", namedCurve: "P-256" };
const decode = s => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Range",
  "Access-Control-Expose-Headers": "Accept-Ranges, Content-Length, Content-Range, Content-Encoding, ETag",
  "Access-Control-Max-Age": "86400",
};
const empty = status => new Response(null, { status, headers: cors });

const reader = {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return empty(204);
    if (request.method !== "GET") return empty(405);
    const { pathname, searchParams } = new URL(request.url);
    const expires = searchParams.get("expires");
    const signature = searchParams.get("sig");
    if (!/^\/books\/[a-z0-9]{5}\/[a-f0-9]{24}\.(pdf|jpg|png)$/.test(pathname) ||
        !/^\d{10}$/.test(expires) || Number(expires) <= Date.now() / 1000 ||
        !/^[A-Za-z0-9_-]{86}$/.test(signature)) return empty(403);
    const key = await crypto.subtle.importKey("spki", decode(env.VERIFY_KEY), algorithm, false, ["verify"]);
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" }, key, decode(signature),
      new TextEncoder().encode(pathname + "\n" + expires)
    );
    if (!valid) return empty(403);

    const range = request.headers.get("range");
    if (range && !/^bytes=\d+-\d*$/.test(range)) return empty(416);
    let object;
    try {
      object = await env.BOOKS.get(pathname.slice(1), range ? { range: request.headers } : {});
    } catch (error) {
      return empty(String(error).endsWith("(10039)") ? 416 : 503);
    }
    if (!object) return empty(404);
    const headers = new Headers(cors);
    object.writeHttpMetadata(headers);
    headers.set("Cache-Control", "private, max-age=3600");
    headers.set("Accept-Ranges", "bytes");
    headers.set("ETag", object.httpEtag);
    headers.set("X-Content-Type-Options", "nosniff");
    const slice = object.range;
    if (range && slice) {
      const end = slice.offset + slice.length - 1;
      headers.set("Content-Range", `bytes ${slice.offset}-${end}/${object.size}`);
      headers.set("Content-Length", String(slice.length));
    } else {
      headers.set("Content-Length", String(object.size));
    }
    return new Response(object.body, { status: range && slice ? 206 : 200, headers });
  },
};

export default reader;
