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
  let closed = false;
  return {
    numPages: sections.reduce((total, section) => total + section.pageCount, 0),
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
