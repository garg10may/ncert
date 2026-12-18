import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { S3Client, PutObjectCommand, paginateListObjectsV2 } from "@aws-sdk/client-s3";
import { NCERT_CATALOG } from "../src/lib/ncert/catalog";
import { chapterCodes } from "../src/lib/ncert/chapters";

const root = ".ncert-cache";
const prepared = path.join(root, "prepared");
const run = promisify(execFile);
const indexPath = "src/lib/ncert/library.json";
const limit = 9_000_000_000;
const upload = process.argv.includes("--upload");
const selected = process.argv.slice(2).filter(arg => !arg.startsWith("--"));
const books = NCERT_CATALOG.filter(book => !selected.length || selected.includes(book.id));
type Edition = { revision: string; pages: number[]; cover: string; bytes: number };

async function digest(files: string[]) {
  const hash = createHash("sha256");
  for (const file of files) {
    for await (const chunk of createReadStream(file)) hash.update(chunk);
  }
  return hash.digest("hex").slice(0, 24);
}

async function prepare(id: string, codes: string[]) {
  const dir = path.join(root, "source", id, id);
  const cover = dir + "cc.jpg";
  const chapters = codes.map(code => dir + code + ".pdf");
  const pdf = path.join(prepared, id + ".pdf");
  const metadata = path.join(prepared, id + ".json");
  const source = await digest(["scripts/compile-book.py", cover, ...chapters]);
  const existing = JSON.parse(await readFile(metadata, "utf8").catch(() => "null"));
  if (existing?.source === source && await digest([pdf]).catch(() => null) === existing.checksum) {
    return { pdf, cover, edition: existing.edition as Edition };
  }
  const { stdout } = await run(process.env.BOOK_PYTHON ?? path.join(root, "venv/bin/python"),
    ["scripts/compile-book.py", pdf, cover, ...chapters]);
  const pages: number[] = JSON.parse(stdout);
  const revision = await digest([pdf]);
  const image = await readFile(cover);
  const extension = image[0] === 0x89 ? "png" : "jpg";
  const edition = { revision, pages, cover: extension, bytes: (await stat(pdf)).size };
  await writeFile(metadata, JSON.stringify({ source, edition, checksum: revision }));
  return { pdf, cover, edition };
}

async function uploader() {
  const { R2_ACCOUNT_ID: account, R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey, R2_BUCKET: Bucket } = process.env;
  if (!account || !accessKeyId || !secretAccessKey || Bucket !== "ncert-atlas-books") {
    throw new Error("Missing bucket-specific R2 import credentials");
  }
  const client = new S3Client({
    region: "auto", endpoint: `https://${account}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId, secretAccessKey }, requestChecksumCalculation: "WHEN_REQUIRED",
  });
  const existing = new Map<string, number>();
  let bytes = 0;
  for await (const page of paginateListObjectsV2({ client }, { Bucket })) {
    for (const object of page.Contents ?? []) {
      bytes += object.Size!;
      existing.set(object.Key!, object.Size!);
    }
  }
  console.log("Bucket at start", existing.size, "objects,", bytes, "bytes");
  return async (Key: string, file: string, ContentType: string) => {
    const size = (await stat(file)).size;
    if (existing.has(Key)) {
      if (existing.get(Key) !== size) throw new Error("Inconsistent remote file: " + Key);
      return;
    }
    if (bytes + size > limit) throw new Error("Import would exceed the 9 GB storage guard");
    bytes += size;
    for (let attempt = 1; ; attempt++) {
      const Body = createReadStream(file);
      try {
        await client.send(new PutObjectCommand({
          Bucket, Key, Body, ContentLength: size, ContentType, IfNoneMatch: "*",
        }));
        break;
      } catch (error) {
        if (attempt >= 3) throw error;
      } finally { Body.destroy(); }
    }
    existing.set(Key, size);
  };
}

async function main() {
  if (!books.length) throw new Error("No matching books");
  await mkdir(prepared, { recursive: true });
  const put = upload ? await uploader() : null;
  const index: Record<string, Edition> = JSON.parse(await readFile(indexPath, "utf8"));
  const queue = books.values();
  async function worker() {
    for (const book of queue) {
      const { id } = book;
      try {
        const { pdf, cover, edition } = await prepare(id, chapterCodes(book));
        if (put) {
          const key = `books/${id}/${edition.revision}`;
          await put(key + ".pdf", pdf, "application/pdf");
          await put(key + "." + edition.cover, cover, edition.cover === "png" ? "image/png" : "image/jpeg");
          index[id] = edition;
        }
        console.log(put ? "Stored" : "Prepared", id, edition.bytes);
      } catch (error) {
        process.exitCode = 1;
        console.error("Skipped", id, String(error).slice(0, 230));
      }
    }
  }
  await Promise.all([worker(), worker()]);
  if (put) {
    const lines = Object.keys(index).sort().map(id => `  "${id}": ${JSON.stringify(index[id])}`);
    await writeFile(indexPath, "{\n" + lines.join(",\n") + "\n}\n");
    console.log("Uploaded editions", Object.keys(index).length);
  }
}

main().catch(error => { console.error(String(error)); process.exitCode = 1; });
