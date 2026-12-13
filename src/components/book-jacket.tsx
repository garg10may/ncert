"use client";

import Image from "next/image";
import { useState } from "react";
import type { NcertCatalogBook } from "@/lib/ncert/types";

// Each sheet contains two rows of six text-free illustrations. Keep the
// catalog title selectable and independent of the artwork and PDF edition.
export function illustration(book: NcertCatalogBook) {
  const grade = book.classValue;
  switch (book.canonicalSubject) {
    case "English": return book.id === "lefl1" ? 10 : grade - 1;
    case "Mathematics": return 12 + (grade <= 3 ? grade - 1 : 3 + (grade - 4) % 3);
    case "Science": return 18 + (grade - 6) % 4;
    case "Chemistry": return 21;
    case "Physics": return 20;
    case "Biology": return 18;
    case "History": return 22;
    case "Geography": return 23;
    default: return 12 + [...book.id].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 12;
  }
}

type JacketProps = { book: NcertCatalogBook; caption: string; eager?: boolean };

export function BookJacket({ book, caption, eager = false }: JacketProps) {
  const [failedId, setFailedId] = useState<string | null>(null);
  if (failedId === book.id) return <FallbackJacket book={book} caption={caption} />;

  return (
    <span className="book-jacket official-jacket" aria-hidden="true">
      <Image
        alt=""
        src={`/api/books/${book.id}/cover?optional=1`}
        fill
        unoptimized
        loading={eager ? "eager" : "lazy"}
        onError={() => setFailedId(book.id)}
      />
      <span className="cover-spine" />
      <span className="cover-caption">{caption}</span>
    </span>
  );
}

function FallbackJacket({ book, caption }: JacketProps) {
  const tile = illustration(book);
  const title = book.title.replace(/ \(English\)$/, "");
  const size = title.length <= 10 ? "large" : title.length <= 22 ? "medium" : "small";
  return (
    <span className="book-jacket" aria-hidden="true" style={{
      backgroundImage: `url(/jackets-${Math.floor(tile / 12)}.webp)`,
      backgroundPosition: `${(tile % 6) * 20}% ${tile % 12 < 6 ? 0 : 100}%`,
    }}>
      {book.subject !== title && <span className="jacket-subject">{book.subject}</span>}
      <strong className={`jacket-title jacket-${size}`}>{title}</strong>
      {title.length <= 12 && <span className="jacket-subtitle">Textbook for {book.classLabel}</span>}
      <span className="cover-spine" />
      <span className="cover-caption">{caption}</span>
    </span>
  );
}
