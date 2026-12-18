import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { tsImport } from "tsx/esm/api";
import worker from "../cloudflare/reader.mjs";
import { signBookUrl } from "../src/lib/ncert/storage.ts";
import { readBookRange, canFillBook, fillBook, CHUNK_SIZE } from "../src/lib/book-ranges.ts";

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const privateDer = privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
const publicDer = publicKey.export({ type: "spki", format: "der" }).toString("base64");
const origin = "https://reader.example.org";
const index = JSON.parse(readFileSync(new URL("../src/lib/ncert/library.json", import.meta.url)));
const url = signBookUrl(origin, "aemr1", index.aemr1, false, privateDer);

test("every available book has a consistent, precomputed index", async t => {
  const { NCERT_CATALOG } = await tsImport("../src/lib/ncert/catalog.ts", import.meta.url);
  const { storedManifest } = await tsImport("../src/lib/ncert/stored-books.ts", import.meta.url);
  const original = { ...process.env };
  t.after(() => { process.env = original; });
  process.env.BOOK_WORKER_URL = origin;
  process.env.BOOK_SIGNING_KEY = privateDer;
  delete process.env.NCERT_SOURCE_MODE;
  assert.deepEqual(Object.keys(index).sort(), NCERT_CATALOG.map(b => b.id).sort());
  for (const { id } of NCERT_CATALOG) {
    const manifest = storedManifest(id);
    assert.equal(manifest.sections[0].kind, "cover");
    assert.equal(manifest.sections[1].label, "Prelims");
    assert.equal(manifest.pdfBytes, index[id].bytes);
    assert.match(manifest.pdfHref, new RegExp(index[id].revision));
    assert.equal(new URL(manifest.signedPdfUrl).pathname, `/books/${id}/${index[id].revision}.pdf`);
    let start = 1;
    for (const section of manifest.sections) {
      assert.equal(section.startPage, start);
      assert.ok(Number.isInteger(section.pageCount) && section.pageCount > 0);
      start += section.pageCount;
    }
  }
  assert.throws(() => storedManifest("unknown"), { statusCode: 404 });
  delete process.env.BOOK_SIGNING_KEY;
  assert.throws(() => storedManifest("aemr1"), { statusCode: 503 });
  delete process.env.BOOK_WORKER_URL;
  assert.equal(storedManifest("aemr1"), undefined);
});

test("invalid, expired, and non-GET links consume no R2 operations", async () => {
  const env = { VERIFY_KEY: publicDer, BOOKS: { get: assert.fail } };
  const expired = new URL(url);
  expired.searchParams.set("expires", "1000000000");
  for (const target of [url.split("?")[0], expired, url.replace("aemr1", "aejm1"), url.replace(".pdf", ".jpg")]) {
    assert.equal((await worker.fetch(new Request(target), env)).status, 403);
  }
  assert.equal((await worker.fetch(new Request(url, { method: "PUT" }), env)).status, 405);
  assert.equal((await worker.fetch(new Request(url, { method: "OPTIONS" }), env)).status, 204);
  const invalid = new Request(url, { headers: { Range: "bytes=0-3,5-7" } });
  assert.equal((await worker.fetch(invalid, env)).status, 416);
});

test("a signed range streams exactly the requested bytes with one R2 call", async () => {
  let reads = 0;
  const env = { VERIFY_KEY: publicDer, BOOKS: { async get(key, { range }) {
    reads++;
    assert.equal(key, new URL(url).pathname.slice(1));
    assert.equal(range.get("Range"), "bytes=5-8");
    return {
      body: "data", size: 100, range: { offset: 5, length: 4 }, httpEtag: '"test"',
      writeHttpMetadata: headers => headers.set("content-type", "application/pdf"),
    };
  } } };
  const response = await worker.fetch(new Request(url, { headers: { Range: "bytes=5-8" } }), env);
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("content-range"), "bytes 5-8/100");
  assert.equal(response.headers.get("content-length"), "4");
  assert.equal(await response.text(), "data");
  assert.equal(reads, 1);
});

test("cached slices survive URL rotation and never cross editions", async t => {
  const cache = new Map();
  const original = globalThis.caches;
  globalThis.caches = { open: async () => ({
    put: async (key, value) => cache.set(key, value),
    match: async key => cache.get(key)?.clone(),
    keys: async () => [...cache.keys()],
    delete: async key => cache.delete(key),
  }) };
  t.after(() => { if (original) globalThis.caches = original; else delete globalThis.caches; });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (target, options) => {
    calls.push(target);
    assert.equal(options.headers.Range, "bytes=5-8");
    return new Response("data", { status: 206, headers: { "content-range": "bytes 5-8/100" } });
  });
  const signal = new AbortController().signal;
  const read = (version, signed) => readBookRange("/download?v=" + version, 100, 5, 9, signal, signed);
  const first = await read(1, url);
  assert.deepEqual(await read(1, origin + "/rotated"), first);
  await read(2, origin + "/expired?expires=1000000000");
  assert.deepEqual(calls, [url, "/download?v=2"]);
});

test("a broken range cannot silently download the entire PDF", async t => {
  const signal = new AbortController().signal;
  const mock = t.mock.method(globalThis, "fetch", async () => new Response("whole file"));
  await assert.rejects(readBookRange("/book?v=1", 100, 5, 9, signal), /unavailable/);
  mock.mock.mockImplementation(async () => new Response("x", {
    status: 206, headers: { "content-range": "bytes 5-8/100" },
  }));
  await assert.rejects(readBookRange("/book?v=1", 100, 5, 9, signal), /Incomplete/);
});

test("multi-slice reads are reusable and the 1 GiB cache protects recent books", async t => {
  const size = 1024 * 1024;
  const entries = new Map();
  const recentUrl = "https://example.org/download?v=recent";
  const oldest = "https://example.org/download?v=old&slice=0-1";
  entries.set(recentUrl + "&slice=0-1", new Response("x"));
  entries.set(oldest, new Response("y"));
  for (let i = 0; i < 1021; i++) entries.set("https://example.org/download?v=other&slice=" + i, null);
  const original = globalThis.caches;
  globalThis.caches = { open: async () => ({
    put: async (key, value) => entries.set(key, value),
    match: async key => entries.get(key)?.clone(),
    keys: async () => [...entries.keys()].map(url => ({ url })),
    delete: async entry => entries.delete(entry.url),
  }) };
  t.after(() => { if (original) globalThis.caches = original; else delete globalThis.caches; });
  const data = new Uint8Array(size + 1);
  data[size] = 42;
  const mock = t.mock.method(globalThis, "fetch", async () => new Response(data, {
    status: 206, headers: { "content-range": `bytes 0-${size}/${size + 1}` },
  }));
  const signal = new AbortController().signal;
  const read = (url, begin, end) => readBookRange(url, data.length, begin, end, signal);
  await read(recentUrl, 0, 1);
  const book = "https://example.org/download?v=new";
  await read(book, 0, data.length);
  assert.deepEqual(await read(book, size, data.length), new Uint8Array([42]));
  assert.deepEqual(await read(book, 0, data.length), data);
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(entries.size, 1024);
  assert.equal(entries.has(oldest), false);
  assert.ok(entries.has(recentUrl + "&slice=0-1"));
});

test("background reads skip large files, slow links, cellular and data saver", () => {
  assert.ok(canFillBook(48 * CHUNK_SIZE, { effectiveType: "4g", downlink: 10 }));
  assert.equal(canFillBook(48 * CHUNK_SIZE + 1), false);
  for (const link of [{ saveData: true }, { type: "cellular" }, { effectiveType: "3g" }, { downlink: 2 }]) {
    assert.equal(canFillBook(10 * CHUNK_SIZE, link), false);
  }
});

test("one background request fills gaps across stream boundaries and respects the cooldown", async t => {
  const book = "/download?v=fill";
  const length = 3 * CHUNK_SIZE + 7;
  const slices = new Map([[book + "&slice=0-" + CHUNK_SIZE, new Response("cached")]]);
  const settings = new Map();
  const globals = {
    navigator: { onLine: true, connection: { downlink: 10 } },
    localStorage: { getItem: k => settings.get(k) ?? null, setItem: (k, v) => settings.set(k, v) },
    caches: { open: async () => ({
      match: async key => slices.get(key),
      keys: async () => [...slices.keys()],
      put: async (key, value) => slices.set(key, value),
    }) },
  };
  for (const [key, value] of Object.entries(globals)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => { if (old) Object.defineProperty(globalThis, key, old); else delete globalThis[key]; });
  }
  const mock = t.mock.method(globalThis, "fetch", async (target, options) => {
    assert.equal(target, url);
    assert.equal(options.priority, "low");
    assert.equal(options.headers.Range, `bytes=${CHUNK_SIZE}-${length - 1}`);
    const stream = new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array(CHUNK_SIZE - 1).fill(1));
      controller.enqueue(new Uint8Array(CHUNK_SIZE + 8).fill(2));
      controller.close();
    } });
    return new Response(stream, { status: 206, headers: {
      "content-range": `bytes ${CHUNK_SIZE}-${length - 1}/${length}`,
    } });
  });
  const fill = () => fillBook(book, length, url, new AbortController().signal);
  await fill();
  assert.equal(slices.size, 4);
  const first = new Uint8Array(await [...slices.values()][1].arrayBuffer());
  assert.equal(first[0], 1);
  assert.equal(first.at(-1), 2);
  assert.equal((await [...slices.values()][3].arrayBuffer()).byteLength, 7);
  slices.clear();
  await fill();
  assert.equal(mock.mock.callCount(), 1);
});
