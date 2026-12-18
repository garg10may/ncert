import { storedCover } from "@/lib/ncert/stored-books";
import { NextResponse } from "next/server";

import { NcertServiceError } from "@/lib/ncert/errors";
import { getNcertCatalogBook } from "@/lib/ncert/catalog";
import { createNcertErrorResponse } from "@/lib/ncert/route-response";
import { getImageCoverAsset } from "@/lib/ncert/service";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ bookId: string }> },
) {
  try {
    const { bookId } = await context.params;
    const cover = await storedCover(bookId);
    if (cover) return cover;
    const asset = await getImageCoverAsset(bookId);

    return new NextResponse(new Uint8Array(asset.bytes), {
      headers: {
        "cache-control": "public, max-age=3600, stale-while-revalidate=86400",
        "content-type": asset.contentType,
      },
    });
  } catch (error) {
    // The shelf supplies its own typeset jacket for books without a JPEG/PNG.
    if (error instanceof NcertServiceError && error.statusCode === 404 &&
        new URL(_request.url).searchParams.has("optional") && getNcertCatalogBook((await context.params).bookId)) {
      return new Response(null, { status: 204, headers: { "cache-control": "private, max-age=3600" } });
    }
    return createNcertErrorResponse(error);
  }
}
