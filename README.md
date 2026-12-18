This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Stored books

Production uses a private Cloudflare R2 Standard bucket. The files are accessible
to anyone who can open the site. The Worker in `cloudflare/reader.mjs` verifies
one-hour, file-specific links. The website does not require a password.

The shelf and reader use the committed metadata in `src/lib/ncert/library.json`.
Covers are cached on the Vercel CDN. The reader requests ranges of the same PDF
used for downloads and retains up to 1,024 one-MiB slices (1 GiB total) in browser
Cache Storage, subject to device quota. Slices from least recently read editions
are evicted first. Header and trailer reads overlap on opening.
The reader restores the last page and layout per edition and keeps separate
in-memory caches for turn previews and sharper page images (~32 MB each).
After five seconds inside a book up to 48 MiB, the browser can use one
low-priority Worker request from the first missing slice through the last.
The request can include already cached slices between gaps. It skips known
slow, cellular and data-saving connections and stops on close or tab hiding.
A local 24-hour cooldown per edition limits retries. Browser data clearing
resets it. Worker Free limits still apply to all requests across readers.

Chapter links open the full PDF at the relevant page. The PDFs contain the
cover, preliminary pages and numbered chapters. Separate supplementary files
in the source ZIPs are outside the import.

The Worker uses an R2 binding named `BOOKS` and a text variable `VERIFY_KEY`
containing the base64 SPKI public key of a P-256 keypair. The Next.js server
uses `BOOK_WORKER_URL` and the corresponding server-only `BOOK_SIGNING_KEY`
(base64 PKCS8). Leave both unset to use the original chapter-based source
locally, or set `NCERT_SOURCE_MODE=fixture` for offline test fixtures.
Keep private values out of Git and out of all NEXT_PUBLIC variables.

### Refreshing a book

Use Node 22.18+ and Python 3.11+ with a local virtual environment.

```sh
npm ci
python3 -m venv .ncert-cache/venv
.ncert-cache/venv/bin/python -m pip install -r scripts/requirements.txt
npm run books:fetch -- aemr1
npm run books:prepare -- aemr1
npm run books:upload -- aemr1
npm test
```

Omit the book ID for the whole catalogue. Fetch reuses existing files under
`.ncert-cache/source/<id>/`. To fetch a changed edition, move its source folder
aside first. Check `catalog.ts` and `chapters.ts` against the current edition
before importing. Preparation uses pikepdf object streams so PDF.js can read
the page index without fetching every image. It validates each page count.

Only the local upload command needs temporary R2 Object Read & Write access
scoped to `ncert-atlas-books`. Store `R2_BUCKET`, `R2_ACCOUNT_ID`,
`R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` in the ignored file
`.ncert-cache/import-credentials.txt` (mode 0600). Upload skips existing
keys and publishes metadata only for books whose PDF and cover are present.
Review the index diff and commit it to publish changes. No scheduled job
contacts NCERT or writes to the bucket.

### Usage controls

Run a single importer at a time. It counts all objects in this bucket and
stops new writes above 9 GB, including old editions. Check other buckets
before importing since R2 allowances are shared. The Workers Free daily limit
applies across the account. Each invocation makes at most one R2 read. Once
the limit is reached, new reads can fail until midnight UTC. A Workers plan
upgrade, direct bucket access or other workloads change these assumptions.
See [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
and [R2 pricing](https://developers.cloudflare.com/r2/pricing/).
