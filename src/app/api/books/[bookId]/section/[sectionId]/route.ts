import { storedManifest } from "@/lib/ncert/stored-books";
import { NextResponse } from "next/server";

import { createNcertErrorResponse } from "@/lib/ncert/route-response";
import { asSectionPdf, getSectionAsset } from "@/lib/ncert/service";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ bookId: string; sectionId: string }> },
) {
  try {
    const { bookId, sectionId } = await context.params;
    const stored = storedManifest(bookId);
    if (stored) {
      const section = stored.sections.find(entry => entry.id === sectionId);
      if (!section) return new Response(null, { status: 404 });
      // R2 editions have a single indexed PDF. Deep links open at the section.
      return new Response(null, { status: 307, headers: { location: section.href } });
    }
    const source = await getSectionAsset(bookId, sectionId);
    const asset = new URL(_request.url).searchParams.get("pdf") === "1"
      ? await asSectionPdf(source) : source;

    return new NextResponse(new Uint8Array(asset.bytes), {
      headers: {
        "cache-control": "private, max-age=3600",
        "content-type": asset.contentType,
      },
    });
  } catch (error) {
    return createNcertErrorResponse(error);
  }
}
