"""Combine a cover and ordered NCERT PDFs into a range-friendly book."""
import io
import json
from pathlib import Path
import sys

import img2pdf
import pikepdf


def compile_book(dest, cover, chapters):
    counts = []
    temp = dest.with_suffix(".tmp")
    with pikepdf.Pdf.new() as book:
        with pikepdf.Pdf.open(io.BytesIO(img2pdf.convert(cover))) as jacket:
            book.pages.extend(jacket.pages)
        for chapter in chapters:
            with pikepdf.Pdf.open(chapter) as pdf:
                if not len(pdf.pages):
                    raise ValueError(f"No pages in {chapter}")
                counts.append(len(pdf.pages))
                book.pages.extend(pdf.pages)
        # Optimize for PDF.js byte-range reads. Keep the original text, images
        # and page boxes, including the NCERT watermarks.
        book.save(temp, object_stream_mode=pikepdf.ObjectStreamMode.generate, deterministic_id=True)
    with pikepdf.Pdf.open(temp) as check:
        if len(check.pages) != sum(counts) + 1:
            raise ValueError(f"Inconsistent page count or layout in {dest}")
    temp.replace(dest)
    print(json.dumps(counts))


if __name__ == "__main__":
    compile_book(Path(sys.argv[1]), sys.argv[2], sys.argv[3:])
