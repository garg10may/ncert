"use client";

import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { BookBinding } from "./book-binding";
import { bundleThickness } from "@/lib/page-curl";
import { EDGE_SLOPE, turningStacks, type BookGeometry, type Face, type Spread } from "@/lib/book-geometry";
import { createPageCurl } from "@/lib/page-curl-renderer";
import type { ReaderDocument } from "@/lib/reader-document";
import { renderSheet, type PageLayout } from "@/lib/page-preview";

export type PageTurn = {
  direction: "forward" | "backward";
  layoutKey: string;
  bottom: boolean;
  sheets: number;
  expected: number;
  width: number;
  height: number;
  geometry: BookGeometry;
  motion?: { progress: number; phase: "held" | "release" | "cancel"; updates: EventTarget };
  before: [HTMLCanvasElement, HTMLCanvasElement];
  after: [HTMLCanvasElement, HTMLCanvasElement];
};

function copyVisiblePage(source: HTMLCanvasElement, crop: number) {
  const copy = document.createElement("canvas");
  const fraction = 1 - crop * 2;
  copy.width = Math.round(source.width * fraction);
  copy.height = Math.round(source.height * fraction);
  const context = copy.getContext("2d");
  if (!context) throw new Error("Page-turn canvas unavailable");
  context.drawImage(source, source.width * crop, source.height * crop,
    source.width * fraction, source.height * fraction, 0, 0, copy.width, copy.height);
  return copy;
}

/** Prepare both sides before moving the sheet, so a slow PDF cannot flash blank paper. */
export async function preparePageTurn({ volume, geometry, destination, pdf, layout, signal, direction, layoutKey, bottom, sheets }: {
  volume: HTMLElement;
  geometry: BookGeometry;
  destination: [Face, Face];
  pdf: ReaderDocument;
  layout: PageLayout;
  signal: AbortSignal;
  direction: PageTurn["direction"];
  layoutKey: string;
  bottom: boolean;
  sheets: number;
}): Promise<PageTurn | null> {
  const elements = volume.querySelectorAll<HTMLElement>(".reader-paper");
  if (elements.length !== 2) return null;
  const { width, height } = volume.getBoundingClientRect();
  const blank = (lining: boolean) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = lining ? "#f4edde" : "white";
    ctx.fillRect(0, 0, 1, 1);
    return canvas;
  };
  const snapshot = (element: HTMLElement) => {
    if (element.dataset.face !== "paper") return blank(element.dataset.face === "lining");
    const source = element.querySelector<HTMLCanvasElement>('canvas[data-rendered="true"]');
    return source && copyVisiblePage(source, layout.crop);
  };
  const left = snapshot(elements[0]), right = snapshot(elements[1]);
  if (!left || !right) return null;
  const after = await Promise.all(destination.map(async number => {
    if (typeof number !== "number") return blank(number === "lining");
    const { canvas } = await renderSheet(pdf, number, layout, signal);
    return layout.crop ? copyVisiblePage(canvas, layout.crop) : canvas;
  }));
  return { direction, layoutKey, sheets, bottom, geometry, width, height,
    expected: destination.filter(face => typeof face === "number").length,
    before: [left, right], after: [after[0], after[1]] };
}

function PageSnapshot({ source }: { source: HTMLCanvasElement }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    canvas.width = source.width;
    canvas.height = source.height;
    canvas.getContext("2d")?.drawImage(source, 0, 0);
  }, [source]);
  return <canvas ref={ref} />;
}

type VolumeProps = {
  volumeRef: RefObject<HTMLDivElement | null>;
  geometry: BookGeometry | null;
  closed: Spread["closed"];
  turn: PageTurn | null;
  onFinish: () => void;
  viewport: HTMLDivElement | null;
  darkPaper: boolean;
  children: ReactNode;
};

// Keep frame updates local to the binding. The PDF canvases passed as children
// stay mounted, including the element holding pointer capture during a drag.
export function ReaderVolume({ volumeRef, geometry, closed, turn, onFinish, viewport, darkPaper, children }: VolumeProps) {
  const id = useId();
  const [progress, setProgress] = useState(0);
  if (!geometry) return <div className="contents">{children}</div>;
  const moving = turn && turningStacks(turn.geometry, turn.direction === "forward", turn.sheets, progress);
  const { left, right } = moving ?? geometry;
  // Outer padding uses the current PDF spread, which changes on release.
  // Offset its centre so the book follows the turn through that hand-off.
  const shift = ((left - right) - (geometry.left - geometry.right)) / 2;
  return (
    <div className="reader-volume" ref={volumeRef} data-closed={closed} style={{
      translate: turn ? `${shift}px 0` : undefined,
      "--left-clip": `url(#${id}-left)`, "--right-clip": `url(#${id}-right)`,
      "--left-rise": `${left * EDGE_SLOPE}px`, "--right-rise": `${right * EDGE_SLOPE}px`,
      "--reader-left-depth": `${left}px`, "--reader-right-depth": `${right}px`,
    } as CSSProperties}>
      <BookBinding id={id} foot={geometry.foot} left={left} right={right} airborne={moving?.airborne} dark={darkPaper} />
      {children}
      {turn && <ReaderPageTurn turn={turn} onProgress={setProgress} viewport={viewport} darkPaper={darkPaper} onFinish={onFinish} />}
    </div>
  );
}

function ReaderPageTurn({ turn, onProgress, onFinish, viewport, darkPaper }: {
  onProgress: (progress: number) => void;
  turn: PageTurn;
  onFinish: () => void;
  viewport: HTMLDivElement | null;
  darkPaper: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const shadowRef = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = canvasRef.current, shadow = shadowRef.current;
    if (!canvas || !shadow) return;
    const forward = turn.direction === "forward";
    const front = turn.before[forward ? 1 : 0], back = turn.after[forward ? 0 : 1];
    const { foot, left, right } = turn.geometry;
    const landing = turningStacks(turn.geometry, forward, turn.sheets, 1);
    const fromRise = (forward ? right : left) * EDGE_SLOPE;
    const toRise = (forward ? landing.left : landing.right) * EDGE_SLOPE;
    const height = turn.height - foot;
    shadow.style.height = height + "px";
    const renderer = createPageCurl(canvas, shadow, { width: turn.width, height, foot, forward, darkPaper, front, back, bottom: turn.bottom, sheets: turn.sheets });
    // Use the shadow canvas for a two-sided hinged sheet without WebGL.
    let face: HTMLCanvasElement | undefined;
    if (!renderer) {
      shadow.style.width = "50%";
      shadow.style.left = forward ? "50%" : "0";
      shadow.style.transformOrigin = forward ? "left center" : "right center";
      shadow.style.filter = darkPaper ? "invert(.9) hue-rotate(180deg)" : "none";
    }
    const draw = (progress: number) => {
      onProgress(progress);
      const rise = fromRise + (toRise - fromRise) * progress;
      shadow.style.translate = `0 ${foot - rise}px`;
      if (renderer) return renderer.draw(progress, rise);
      const lift = Math.sin(Math.PI * progress);
      const skew = (turn.bottom ? -1 : 1) * (forward ? 1 : -1) * (turn.sheets > 1 ? 2 : 6) * lift;
      const edge = bundleThickness(turn.sheets, turn.width / 2, progress);
      shadow.style.transform = `perspective(5000px) rotateY(${progress * (forward ? -180 : 180)}deg) skewX(${skew}deg)`;
      shadow.style.boxShadow = `${forward ? edge : -edge}px 0 0 #e7dfcd, 0 6px 18px rgba(35,22,10,${.3 * lift})`;
      const source = progress > .5 ? back : front;
      if (source !== face) {
        shadow.width = source.width;
        shadow.height = source.height;
        const context = shadow.getContext("2d", { alpha: false });
        // Mirror the print on the reverse, keeping the hinge fixed.
        if (source === back) context?.setTransform(-1, 0, 0, 1, source.width, 0);
        context?.drawImage(source, 0, 0);
        face = source;
      }
    };
    let frame = 0;
    let start = 0;
    let disposed = false;
    const motion = turn.motion;
    const animate = (time: number) => {
      frame = 0;
      if (disposed) return;
      if (motion?.phase === "held") {
        draw(motion.progress);
        return;
      }
      if (!start) start = time;
      const from = motion?.progress ?? 0;
      const to = motion?.phase === "cancel" ? 0 : 1;
      const elapsed = time - start;
      const t = Math.min(1, elapsed / (motion ? 90 + 240 * Math.abs(to-from) : 410));
      draw(from + (to - from) * t * t * (3 - 2 * t));
      if (t === 1 && (!to || elapsed > 3000 ||
          viewport?.querySelectorAll('.reader-paper[data-face="paper"] canvas[data-rendered="true"]').length === turn.expected)) {
        onFinish();
      } else frame = requestAnimationFrame(animate);
    };
    draw(motion?.progress ?? 0);
    const redraw = () => {
      if (!frame && !disposed) frame = requestAnimationFrame(animate);
    };
    motion?.updates.addEventListener("change", redraw);
    if (motion?.phase !== "held") frame = requestAnimationFrame(animate);
    const contextLost = (event: Event) => { event.preventDefault(); onFinish(); };
    canvas.addEventListener("webglcontextlost", contextLost);
    return () => {
      disposed = true;
      motion?.updates.removeEventListener("change", redraw);
      cancelAnimationFrame(frame);
      canvas.removeEventListener("webglcontextlost", contextLost);
      renderer?.dispose();
      shadow.removeAttribute("style");
    };
  }, [turn, darkPaper, onProgress, onFinish, viewport]);
  const forward = turn.direction === "forward";
  return (
    <div className="reader-turn" data-direction={turn.direction} aria-hidden="true"
      data-sheets={turn.sheets} data-corner={turn.bottom ? "bottom" : "top"}>
      <div className="reader-turn-base reader-turn-left"><PageSnapshot source={forward ? turn.before[0] : turn.after[0]} /></div>
      <div className="reader-turn-base reader-turn-right"><PageSnapshot source={forward ? turn.after[1] : turn.before[1]} /></div>
      <div className="reader-turn-gutter" />
      <canvas className="reader-curl-shadow" ref={shadowRef} />
      <canvas className="reader-curl-sheet" ref={canvasRef} />
    </div>
  );
}
