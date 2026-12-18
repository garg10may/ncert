import assert from "node:assert/strict";
import test from "node:test";
import { openReaderDocument } from "../src/lib/reader-document.ts";
import { renderSheet } from "../src/lib/page-preview.ts";

test("reader loads only requested sections and translates global page numbers", async () => {
  const requests = [];
  let destroyed = 0;
  const pdf = {
    PDFWorker: { create: () => ({}) },
    GlobalWorkerOptions: {},
    getDocument({ url }) {
      requests.push(url);
      return {
        promise: Promise.resolve({ getPage: number => number }),
        destroy() { destroyed++; },
      };
    },
  };
  const reader = openReaderDocument(pdf, {
    book: { id: "example" },
    sections: [
      { id: "cover", includeInFullBook: true, startPage: 1, pageCount: 1 },
      { id: "chapter", includeInFullBook: true, startPage: 2, pageCount: 10 },
    ],
  });
  assert.equal(reader.numPages, 11);
  assert.deepEqual(await Promise.all([reader.getPage(2), reader.getPage(11)]), [1, 10]);
  assert.deepEqual(requests, ["/api/books/example/section/chapter?pdf=1"]);
  await assert.rejects(reader.getPage(12), RangeError);
  reader.destroy();
  assert.equal(destroyed, 1);
});

test("a cancelled prefetch does not cancel an overlapping turn or poison the preview cache", async t => {
  globalThis.document = { createElement: () => ({}) };
  t.after(() => { delete globalThis.document; });
  let renders = 0;
  const pdf = { getPage: async () => ({
    getViewport: () => ({ width: 600, height: 800 }),
    render() {
      renders++;
      return { promise: Promise.resolve(), cancel: assert.fail };
    },
  }) };
  const layout = { width: 600, height: 800, crop: 0, fitWidth: false, zoom: 1 };
  const prefetch = new AbortController();
  const active = new AbortController();
  const pending = renderSheet(pdf, 2, layout, prefetch.signal);
  const turn = renderSheet(pdf, 2, layout, active.signal);
  prefetch.abort();
  await assert.rejects(pending, { name: "AbortError" });
  const live = await renderSheet(pdf, 2, layout, active.signal);
  assert.equal(live, await turn);
  assert.equal(renders, 1);
  await renderSheet(pdf, 3, layout, active.signal);
  assert.equal(renders, 2);
});

test("sharp renders are reused without replacing the turn preview", async t => {
  globalThis.document = { createElement: () => ({}) };
  t.after(() => { delete globalThis.document; });
  let renders = 0;
  const pdf = { getPage: async () => ({
    getViewport: () => ({ width: 600, height: 800 }),
    render() { renders++; return { promise: Promise.resolve(), cancel: assert.fail }; },
  }) };
  const layout = { width: 600, height: 800, crop: 0, fitWidth: false, zoom: 1 };
  const draw = density => renderSheet(pdf, 2, layout, new AbortController().signal, density);
  const preview = await draw(1);
  const detail = await draw(1.5);
  assert.notEqual(preview, detail);
  assert.equal(detail.canvas.width, 900);
  assert.equal(await draw(1.5), detail);
  assert.equal(await draw(1), preview);
  assert.equal(renders, 2);
});
