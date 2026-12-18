import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFWorker } from "pdfjs-dist/types/src/pdf";
import type { NcertBookManifest } from "./ncert/types";

type PdfJs = typeof import("pdfjs-dist/webpack.mjs");
let worker: PDFWorker | undefined;

export type ReaderDocument = Pick<PDFDocumentProxy, "getPage" | "numPages"> & {
  destroy(): void;
};

// The webpack entry owns one worker port. Pass its wrapper explicitly so closing
// one section doesn't destroy the worker used by every other open section.
export function openReaderDocument(pdf: PdfJs, manifest: NcertBookManifest,
  onOpeningProgress?: (loaded: number, total: number) => void): ReaderDocument {
  worker ??= pdf.PDFWorker.create({ port: pdf.GlobalWorkerOptions.workerPort ?? undefined });
  const tasks = new Map<string, PDFDocumentLoadingTask>();
  const sections = manifest.sections.filter(section => section.includeInFullBook);
  const numPages = sections.reduce((total, section) => total + section.pageCount, 0);
  if (manifest.pdfHref && manifest.pdfBytes) {
    return openStoredDocument(pdf, worker, manifest.pdfHref, manifest.pdfBytes, numPages, manifest.signedPdfUrl);
  }
  let closed = false;
  return {
    numPages,
    async getPage(number) {
      if (closed) throw new DOMException("Reader closed", "AbortError");
      const section = sections.find(s => number >= s.startPage && number < s.startPage + s.pageCount);
      if (!section) throw new RangeError(`Unknown page ${number}`);
      let task = tasks.get(section.id);
      if (!task) {
        task = pdf.getDocument({
          url: `/api/books/${manifest.book.id}/section/${section.id}?pdf=1`,
          wasmUrl: "/pdfjs/wasm/",
          worker,
        });
        if (!tasks.size && onOpeningProgress) {
          task.onProgress = ({ loaded, total }: { loaded: number; total: number }) => {
            if (!closed) onOpeningProgress(loaded, total);
          };
        }
        tasks.set(section.id, task);
        const pending = task;
        void task.promise.catch(() => {
          if (tasks.get(section.id) === pending) {
            tasks.delete(section.id);
            void pending.destroy();
          }
        });
      }
      const document = await task.promise;
      return document.getPage(number - section.startPage + 1);
    },
    destroy() {
      closed = true;
      for (const task of tasks.values()) void task.destroy();
      tasks.clear();
    },
  };
}

// Start directly with a range request. PDF.js otherwise issues a full GET
// before learning the file size, even when that size is already in our index.
function openStoredDocument(pdf: PdfJs, sharedWorker: PDFWorker, url: string,
  length: number, numPages: number, signedUrl?: string): ReaderDocument {
  const controller = new AbortController();
  const { signal } = controller;
  let task: PDFDocumentLoadingTask | undefined;
  let failure: Error | undefined;
  const pending = import("./book-ranges").then(({ readBookRange, CHUNK_SIZE }) => {
    signal.throwIfAborted();
    const range = new pdf.PDFDataRangeTransport(length, null);
    range.abort = () => controller.abort();
    // PDF.js reads the header, then the trailer to locate the cross-reference
    // table. Start the trailer now so these round trips can overlap.
    const tail = Math.floor((length - 1) / CHUNK_SIZE) * CHUNK_SIZE;
    let trailer = tail ? readBookRange(url, length, tail, length, signal, signedUrl) : undefined;
    void trailer?.catch(() => {}); // May close before the trailer is requested.
    range.requestDataRange = (begin, end) => {
      const prefetched = begin === tail && end === length ? trailer : undefined;
      if (prefetched) trailer = undefined;
      const request = prefetched ?? readBookRange(url, length, begin, end, signal, signedUrl);
      void request.then(bytes => {
        if (!signal.aborted) range.onDataRange(begin, bytes);
      }).catch(error => {
        if (signal.aborted) return;
        failure = error;
        controller.abort();
        void task?.destroy();
      });
    };
    task = pdf.getDocument({
      range, length, rangeChunkSize: CHUNK_SIZE, disableStream: true, disableAutoFetch: true,
      wasmUrl: "/pdfjs/wasm/", worker: sharedWorker,
    });
    return task.promise;
  });
  void pending.catch(() => {}); // The reader can close before its first getPage.
  return {
    numPages,
    async getPage(number) {
      if (number < 1 || number > numPages) throw new RangeError(`Unknown page ${number}`);
      if (failure) throw failure;
      signal.throwIfAborted();
      try { return await (await pending).getPage(number); }
      catch (error) { throw failure ?? error; }
    },
    destroy() {
      controller.abort();
      void task?.destroy();
    },
  };
}
