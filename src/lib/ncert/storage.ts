import { createPrivateKey, sign } from "node:crypto";

export type StoredBook = { revision: string; cover: string; pages: number[]; bytes: number };

// Keep the private signing key server-side. It grants no direct access to R2.
export function signBookUrl(origin: string, id: string, edition: StoredBook, cover: boolean, privateKey: string) {
  const ext = cover ? edition.cover : "pdf";
  const url = new URL(`/books/${id}/${edition.revision}.${ext}`, origin);
  const expires = String(Math.floor(Date.now() / 1000) + 3600);
  const key = createPrivateKey({ key: Buffer.from(privateKey, "base64"), format: "der", type: "pkcs8" });
  const signature = sign("sha256", Buffer.from(url.pathname + "\n" + expires), {
    key, dsaEncoding: "ieee-p1363",
  });
  url.searchParams.set("expires", expires);
  url.searchParams.set("sig", signature.toString("base64url"));
  return url.href;
}
