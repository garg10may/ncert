import { mkdir, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { NCERT_CATALOG } from "../src/lib/ncert/catalog";
import { chapterCodes } from "../src/lib/ncert/chapters";
import { getNcertSourceClient } from "../src/lib/ncert/source";

const root = path.resolve(".ncert-cache/source");
const client = getNcertSourceClient();
if (client.mode !== "live") throw new Error("Import requires the live source.");
const selection = process.argv.slice(2);
const books = NCERT_CATALOG.filter(book => !selection.length || selection.includes(book.id));
if (!books.length) throw new Error("No matching books");

async function fetchBooks() {
  const tasks = books.flatMap(book =>
    ["cc", ...chapterCodes(book)].map(part => ({ book, part }))
  ).values();
  let saved = 0, failed = 0;
  async function worker() {
    for (const { book, part } of tasks) {
      const name = book.id + part;
      const dir = path.join(root, book.id);
      const cover = part === "cc";
      const file = path.join(dir, name + (cover ? ".jpg" : ".pdf"));
      try {
        if (await stat(file).catch(() => null)) continue;
        await mkdir(dir, { recursive: true });
        const asset = cover ? await client.getCoverAsset(book) : await client.getEntryAsset(book, name + ".pdf");
        if (!asset) throw new Error("Source unavailable");
        const bytes = Buffer.from(asset.bytes);
        const valid = cover ? (bytes[0] === 0xff && bytes[1] === 0xd8) || bytes.subarray(1, 4).toString() === "PNG"
          : bytes.subarray(0, 1024).includes("%PDF-") && bytes.subarray(-2048).includes("%%EOF");
        if (!valid) throw new Error("Unexpected response or incomplete file");
        await writeFile(file + ".tmp", bytes);
        await rename(file + ".tmp", file);
        if (++saved % 25 === 0) console.log({ saved, failed, name });
      } catch (error) {
        failed++;
        console.error("Failed", name, String(error).slice(0, 140));
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  console.log("Finished", { saved, failed });
  if (failed) process.exitCode = 1;
}

fetchBooks().catch(error => { console.error(error); process.exitCode = 1; });
