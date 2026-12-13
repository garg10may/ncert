"use client";

import { useLayoutEffect, useRef } from "react";
import { createPageCurl } from "@/lib/page-curl-renderer";
import type { ReaderDocument } from "@/lib/reader-document";
import { renderSheet, type PageLayout } from "@/lib/page-preview";

export type PageTurn = {
  direction: "forward" | "backward";
  layoutKey: string;
  left: number;
  top: number;
  width: number;
  height: number;
  edges: { paddingTop: string; paddingBottom: string; clipPath: string }[];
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
export async function preparePageTurn({ elements, destination, pdf, layout, signal, viewport, direction, layoutKey }: {
  elements: [HTMLDivElement, HTMLDivElement];
  destination: [number, number];
  pdf: ReaderDocument;
  layout: PageLayout;
  signal: AbortSignal;
  viewport: HTMLDivElement;
  direction: PageTurn["direction"];
  layoutKey: string;
}): Promise<PageTurn | null> {
  const { crop } = layout;
  const sources = elements.map((element) => element.querySelector<HTMLCanvasElement>('canvas[data-rendered="true"]'));
  if (!sources[0] || !sources[1]) return null;
  const bounds = elements.map((element) => element.getBoundingClientRect());
  if (Math.abs(bounds[0].height - bounds[1].height) > 2 || Math.abs(bounds[0].width - bounds[1].width) > 2) return null;
  const edges = elements.map(element => {
    const { paddingTop, paddingBottom, clipPath } = getComputedStyle(element.querySelector(".page-surface")!);
    return { paddingTop, paddingBottom, clipPath };
  });
  const root = viewport.getBoundingClientRect();
  const before: PageTurn["before"] = [copyVisiblePage(sources[0], crop), copyVisiblePage(sources[1], crop)];
  const after = await Promise.all(destination.map(async number => {
    const { canvas } = await renderSheet(pdf, number, layout, signal);
    return crop ? copyVisiblePage(canvas, crop) : canvas;
  }));
  return { direction, edges, layoutKey, left: bounds[0].left - root.left, top: bounds[0].top - root.top,
    width: bounds[1].right - bounds[0].left, height: bounds[0].height, before, after: [after[0], after[1]] };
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

export function ReaderPageTurn({ turn, onFinish, viewport, darkPaper }: {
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
    const startEdge = turn.edges[forward ? 1 : 0];
    const fromTop = parseFloat(startEdge.paddingTop);
    const toTop = parseFloat(turn.edges[forward ? 0 : 1].paddingTop);
    const height = turn.height - fromTop - parseFloat(startEdge.paddingBottom);
    canvas.style.height = shadow.style.height = height + "px";
    const renderer = createPageCurl(canvas, shadow, { width: turn.width, height, forward, darkPaper, front, back });
    // Use the shadow canvas for a two-sided hinged sheet without WebGL.
    let face: HTMLCanvasElement | undefined;
    if (!renderer) {
      shadow.style.width = "50%";
      shadow.style.left = forward ? "50%" : "0";
      shadow.style.transformOrigin = forward ? "left center" : "right center";
      shadow.style.filter = darkPaper ? "invert(.9) hue-rotate(180deg)" : "none";
    }
    const draw = (progress: number) => {
      const y = fromTop + (toTop - fromTop) * progress;
      canvas.style.translate = shadow.style.translate = `0 ${y}px`;
      if (renderer) return renderer.draw(progress);
      const source = progress > .5 ? back : front;
      if (source !== face) {
        shadow.width = source.width;
        shadow.height = source.height;
        shadow.getContext("2d")?.drawImage(source, 0, 0);
        face = source;
      }
      shadow.style.transform = `perspective(5000px) rotateY(${progress * (forward ? -180 : 180)}deg) scaleX(${progress > .5 ? -1 : 1})`;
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
      const t = Math.min(1, elapsed / (motion ? 90 + 240 * Math.abs(to-from) : 365));
      draw(from + (to - from) * t * t * (3 - 2 * t));
      if (t === 1 && (!to || elapsed > 3000 ||
          viewport?.querySelectorAll('.reader-paper canvas[data-rendered="true"]').length === 2)) {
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
  }, [turn, darkPaper, onFinish, viewport]);
  const forward = turn.direction === "forward";
  return (
    <div className="reader-turn" data-direction={turn.direction} aria-hidden="true"
      style={{ left: turn.left, top: turn.top, width: turn.width, height: turn.height }}>
      <div className="reader-turn-base reader-turn-left" style={turn.edges[0]}><PageSnapshot source={forward ? turn.before[0] : turn.after[0]} /></div>
      <div className="reader-turn-base reader-turn-right" style={turn.edges[1]}><PageSnapshot source={forward ? turn.after[1] : turn.before[1]} /></div>
      <canvas className="reader-curl-shadow" ref={shadowRef} />
      <canvas className="reader-curl-sheet" ref={canvasRef} />
    </div>
  );
}
