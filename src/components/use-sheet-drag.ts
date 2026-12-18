"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { EDGE_SLOPE, sheetsAtDepth, type bookGeometry, type BookLayout, type Spread } from "@/lib/book-geometry";
import { preparePageTurn, type PageTurn } from "./reader-page-turn";
import type { ReaderDocument } from "@/lib/reader-document";
import type { PageLayout } from "@/lib/page-preview";

type Drag = {
  pointer: number;
  origin: number;
  startY: number;
  width: number;
  bottom: boolean;
  forward: boolean;
  available: number;
  initial: number;
  sheets: number;
  board: boolean;
  destination: Spread;
  element: HTMLDivElement;
  volume: HTMLElement;
  controller: AbortController;
  motion: NonNullable<PageTurn["motion"]>;
  turn?: PageTurn;
  pending?: Promise<PageTurn | null>;
  started: boolean;
};

type Props = {
  enabled: boolean;
  model: BookLayout;
  spread: Spread;
  geometry: ReturnType<typeof bookGeometry>;
  pdf: ReaderDocument | null;
  layout: PageLayout;
  layoutKey: string;
  onTurn: (turn: PageTurn | null) => void;
  onLand: (destination: number, turn: PageTurn | Promise<PageTurn | null> | undefined, controller: AbortController) => void;
};

function selection(drag: Drag) {
  if (drag.board) return null;
  const label = drag.destination.faces[0] === "blank" ? "Endpaper" : `Page ${drag.destination.first}`;
  return `${label} · ${drag.sheets} ${drag.sheets === 1 ? "sheet" : "sheets"}`;
}

function resetSurface(drag: Drag) {
  drag.volume.removeAttribute("data-dragging-board");
  drag.volume.style.removeProperty("--board-drag");
  drag.element.removeAttribute("data-grabbing");
}

export function useSheetDrag({ enabled, model, spread, geometry, pdf, layout, layoutKey, onTurn, onLand }: Props) {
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
  }, [layoutKey, spread.index, onTurn]);

  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (!enabled || !pdf || event.button !== 0 || !event.isPrimary || active.current) return;
    const element = event.currentTarget;
    const bounds = element.getBoundingClientRect();
    const forward = element.dataset.edge === "right";
    if (spread.closed && forward !== (spread.closed === "front")) return;
    const available = forward ? geometry.leaves - geometry.turned : geometry.turned;
    const board = !!spread.closed || available === 0;
    const x = event.clientX, y = event.clientY;
    const depth = forward ? x - bounds.right : bounds.left - x;
    const stack = forward ? geometry.right : geometry.left;
    const nearHinge = bounds.width + depth < Math.min(74, bounds.width * .16);
    const bottomDepth = nearHinge ? 0 : stack - (bounds.bottom - y) / EDGE_SLOPE;
    const sheets = board ? 1 : sheetsAtDepth(Math.max(depth, bottomDepth), available, geometry.pitch);
    element.setPointerCapture(event.pointerId);
    element.dataset.grabbing = "true";
    active.current = {
      pointer: event.pointerId, origin: x, startY: y, width: bounds.width,
      bottom: y > bounds.top + bounds.height / 2, forward, available, sheets, initial: sheets,
      board, element, volume: element.parentElement!,
      destination: model.spread(spread.index + (forward ? sheets : -sheets)),
      controller: new AbortController(), motion: { progress: 0, phase: "held", updates: new EventTarget() }, started: false,
    };
    setHint(selection(active.current));
  };

  const move = (event: PointerEvent<HTMLDivElement>) => {
    const drag = active.current;
    if (!drag || drag.pointer !== event.pointerId || !pdf) return;
    const dx = (event.clientX - drag.origin) * (drag.forward ? -1 : 1);
    const animate = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!drag.started) {
      // Slide down before pulling to fine-tune a selection on narrow stacks.
      if (dx < 4) {
        if (drag.board) return;
        const extra = Math.trunc((event.clientY - drag.startY) / 6);
        const sheets = Math.min(drag.available, Math.max(1, drag.initial + extra));
        if (sheets !== drag.sheets) {
          drag.sheets = sheets;
          drag.destination = model.spread(spread.index + (drag.forward ? sheets : -sheets));
          setHint(selection(drag));
        }
        return;
      }
      drag.started = true;
      if (!drag.board && animate) {
        drag.pending = preparePageTurn({
          volume: drag.volume, geometry, destination: drag.destination.faces, sheets: drag.sheets, bottom: drag.bottom,
          pdf, layout, layoutKey, direction: drag.forward ? "forward" : "backward",
          signal: drag.controller.signal,
        }).then(turn => {
          if (!turn) return null;
          const prepared = { ...turn, motion: drag.motion };
          if (active.current === drag) {
            drag.turn = prepared;
            onTurn(prepared);
          }
          return prepared;
        }).catch(() => null);
      }
    }
    const travel = drag.width * (drag.board ? 1.4 : 1.85);
    drag.motion.progress = Math.max(0, Math.min(1, dx / travel));
    if (drag.board && animate) {
      drag.volume.dataset.draggingBoard = "true";
      drag.volume.style.setProperty("--board-drag", String(spread.closed ? 1 - drag.motion.progress : drag.motion.progress));
    }
    if (drag.turn) drag.motion.updates.dispatchEvent(new Event("change"));
  };

  function end(event: PointerEvent<HTMLDivElement>, cancel: boolean) {
    const drag = active.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    active.current = null;
    resetSurface(drag);
    setHint(null);
    const commit = !cancel && drag.started && drag.motion.progress >= .12;
    drag.motion.phase = commit ? "release" : "cancel";
    if (drag.turn) drag.motion.updates.dispatchEvent(new Event("change"));
    if (!commit) {
      drag.controller.abort();
      return;
    }
    onLand(drag.destination.page, drag.turn ?? drag.pending, drag.controller);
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
