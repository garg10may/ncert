"use client";

import { useEffect, useRef, useState, type RefObject, type PointerEvent } from "react";
import { EDGE_SLOPE, dragDestination, sheetsAtDepth, type bookGeometry } from "@/lib/book-geometry";
import { preparePageTurn, type PageTurn } from "./reader-page-turn";
import type { ReaderDocument } from "@/lib/reader-document";
import type { PageLayout } from "@/lib/page-preview";

type Drag = {
  pointer: number;
  origin: number;
  startY: number;
  width: number;
  depth: number;
  forward: boolean;
  available: number;
  sheets: number;
  destination: number;
  element: HTMLDivElement;
  surface: HTMLDivElement;
  controller: AbortController;
  motion: NonNullable<PageTurn["motion"]>;
  turn?: PageTurn;
  pending?: Promise<PageTurn | null>;
  started: boolean;
};

type Props = {
  enabled: boolean;
  first: number;
  last: number;
  geometry: ReturnType<typeof bookGeometry>;
  pdf: ReaderDocument | null;
  layout: PageLayout;
  layoutKey: string;
  viewport: HTMLDivElement | null;
  pages: RefObject<Map<number, HTMLDivElement>>;
  onTurn: (turn: PageTurn | null) => void;
  onLand: (destination: number, turn: PageTurn | Promise<PageTurn | null> | undefined, controller: AbortController) => void;
};

function selection(drag: Drag) {
  return `Page ${drag.destination} · ${drag.sheets} ${drag.sheets === 1 ? "sheet" : "sheets"}`;
}

function resetSurface(drag: Drag) {
  drag.surface.style.removeProperty("transform");
  drag.surface.style.removeProperty("transform-origin");
  drag.element.removeAttribute("data-grabbing");
}

export function useSheetDrag({ enabled, first, last, geometry, pdf, layout, layoutKey,
  viewport, pages, onTurn, onLand }: Props) {
  const active = useRef<Drag | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  useEffect(() => () => {
    const drag = active.current;
    if (!drag) return;
    drag.controller.abort();
    resetSurface(drag);
    active.current = null;
    setHint(null);
    onTurn(null);
  }, [layoutKey, first, onTurn]);

  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (!enabled || !pdf || event.button !== 0 || !event.isPrimary || active.current) return;
    const element = event.currentTarget;
    const bounds = element.getBoundingClientRect();
    const forward = element.dataset.edge === "right";
    const available = forward ? Math.floor(pdf.numPages / 2) - geometry.turned : geometry.turned;
    if (available <= 0) return;
    const x = event.clientX, y = event.clientY;
    const depth = forward ? x - bounds.right : bounds.left - x;
    const stack = forward ? geometry.right : geometry.left;
    // At the hinge the exposed bottom edge tapers to zero. The page face
    // there still turns one sheet, even near its bottom corner.
    const nearHinge = bounds.width + depth < Math.min(74, bounds.width * .16);
    const bottomDepth = nearHinge ? 0 : stack - (bounds.bottom - y) / EDGE_SLOPE;
    const distance = Math.max(depth, bottomDepth);
    const sheets = sheetsAtDepth(distance, available, geometry.pitch);
    const surface = element.querySelector<HTMLDivElement>(".page-surface")!;
    element.setPointerCapture(event.pointerId);
    element.dataset.grabbing = "true";
    active.current = {
      pointer: event.pointerId, origin: x, startY: y, width: bounds.width,
      depth: distance, forward, available, sheets, element, surface,
      destination: dragDestination(first, pdf.numPages, forward, sheets),
      controller: new AbortController(), motion: { progress: 0, phase: "held", updates: new EventTarget() }, started: false,
    };
    setHint(selection(active.current));
  };

  const move = (event: PointerEvent<HTMLDivElement>) => {
    const drag = active.current;
    if (!drag || drag.pointer !== event.pointerId || !pdf) return;
    const dx = (event.clientX - drag.origin) * (drag.forward ? -1 : 1);
    if (!drag.started) {
      // Slide down before pulling to fine-tune a selection on narrow stacks.
      if (dx < 4) {
        const extra = Math.trunc((event.clientY - drag.startY) / 6);
        const initial = sheetsAtDepth(drag.depth, drag.available, geometry.pitch);
        const sheets = Math.min(drag.available, Math.max(1, initial + extra));
        if (sheets !== drag.sheets) {
          drag.sheets = sheets;
          drag.destination = dragDestination(first, pdf.numPages, drag.forward, sheets);
          setHint(selection(drag));
        }
        return;
      }
      drag.started = true;
      const left = pages.current.get(first), right = pages.current.get(last);
      if (first !== last && drag.destination > 1 && drag.destination < pdf.numPages &&
          left && right && viewport && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        drag.pending = preparePageTurn({
          elements: [left,right], destination: [drag.destination, drag.destination+1],
          pdf, layout, layoutKey, viewport, direction: drag.forward ? "forward" : "backward",
          signal: drag.controller.signal,
        }).then(turn => {
          if (!turn) return null;
          const prepared = { ...turn, motion: drag.motion };
          if (active.current === drag) {
            drag.turn = prepared;
            drag.surface.style.removeProperty("transform");
            onTurn(prepared);
          }
          return prepared;
        }).catch(() => null);
      }
    }
    drag.motion.progress = Math.max(0, Math.min(1, dx / (drag.width * 1.85)));
    if (drag.turn) drag.motion.updates.dispatchEvent(new Event("change"));
    else if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      drag.surface.style.transformOrigin = drag.forward ? "left center" : "right center";
      const angle = Math.min(78, drag.motion.progress * 145) * (drag.forward ? -1 : 1);
      drag.surface.style.transform = `perspective(5000px) rotateY(${angle}deg)`;
    }
  };

  function end(event: PointerEvent<HTMLDivElement>, cancel: boolean) {
    const drag = active.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    active.current = null;
    resetSurface(drag);
    setHint(null);
    const commit = !cancel && drag.started && drag.motion.progress * drag.width * 1.85 >= Math.min(80, drag.width * .23);
    drag.motion.phase = commit ? "release" : "cancel";
    if (drag.turn) drag.motion.updates.dispatchEvent(new Event("change"));
    if (!commit) {
      drag.controller.abort();
      return;
    }
    // A deep grab can cross into an unloaded PDF section. Update the page
    // immediately and let the live canvases reuse the in-flight previews.
    const prepared = drag.turn ?? (drag.sheets === 1 ? drag.pending : undefined);
    onLand(drag.destination, prepared, drag.controller);
  }

  return {
    hint,
    handlers: {
      onPointerDown: start,
      onPointerMove: move,
      onPointerUp: (event: PointerEvent<HTMLDivElement>) => end(event, false),
      onPointerCancel: (event: PointerEvent<HTMLDivElement>) => end(event, true),
      onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => end(event, true),
    },
  };
}
