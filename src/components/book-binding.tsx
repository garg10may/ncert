"use client";

import { leafOutline } from "@/lib/book-geometry";
import { useLayoutEffect, useRef, useState } from "react";

// Sample the cover once, favoring the outer edges over interior text and art.
export function coverColor(source: HTMLImageElement | HTMLCanvasElement, tileIndex?: number) {
  const tile = document.createElement("canvas");
  tile.width = tile.height = 24;
  const ctx = tile.getContext("2d");
  if (!ctx) return;
  if (tileIndex === undefined) ctx.drawImage(source, 0, 0, 24, 24);
  else {
    const w = source.width / 6, h = source.height / 2;
    ctx.drawImage(source, tileIndex % 6 * w, tileIndex % 12 < 6 ? 0 : h, w, h, 0, 0, 24, 24);
  }
  const data = ctx.getImageData(0, 0, 24, 24).data;
  const bins = new Map<number, { score: number; rgb: number[] }>();
  for (let i = 0; i < data.length; i += 4) {
    const x = i / 4 % 24;
    const y = Math.floor(i / 96);
    if (Math.min(x, y, 23 - x, 23 - y) > 4) continue;
    const r = data[i], g = data[i+1], b = data[i+2];
    const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
    const bin = bins.get(key) ?? { score: 0, rgb: [0,0,0] };
    const weight = 1 + (Math.max(r,g,b) - Math.min(r,g,b)) / 75;
    bin.score += weight;
    bin.rgb[0] += r * weight;
    bin.rgb[1] += g * weight;
    bin.rgb[2] += b * weight;
    bins.set(key, bin);
  }
  const main = [...bins.values()].sort((a,b) => b.score - a.score)[0];
  return `rgb(${main.rgb.map(n => Math.round(n / main.score)).join(" ")})`;
}

type BindingProps = { id: string; foot: number; left: number; right: number; closed: boolean; dark: boolean };

export function BookBinding({ id, foot, left, right, closed, dark }: BindingProps) {
  const ref = useRef<SVGSVGElement>(null);
  const [{ w, h }, resize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const parent = ref.current!.parentElement!;
    const observer = new ResizeObserver(([entry]) => {
      resize({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    observer.observe(parent);
    return () => observer.disconnect();
  }, []);

  // The front, fore-edge and foot of every leaf share a single outer corner.
  // The buried ends of the leaves meet at the same point in the gutter.
  const mid = closed ? (left ? w : 0) : w / 2;
  const x0 = -left - 4, x1 = w + right + 4;
  const width = closed ? w : mid;
  const outline = (depth: number, offset = 0) =>
    leafOutline(width + offset, h, foot, depth - offset, closed);
  const board = (offset: number) => {
    const y = foot + offset, bottom = h + 2 + offset;
    const spine = closed ? "" : `H${mid+36} C${mid+13} ${bottom} ${mid+12} ${bottom+5} ${mid} ${bottom+5}
      S${mid-13} ${bottom} ${mid-36} ${bottom}`;
    return `M${x0+3} ${y} H${x1-3} q3 0 3 3 V${bottom-3} q0 3 -3 3
      ${spine} H${x0+3} q-3 0 -3 -3 V${y+3} q0 -3 3 -3 Z`;
  };
  function stack(depth: number, isLeft: boolean) {
    if (depth <= 0) return null;
    const lines = Math.ceil(depth / 2.35);
    return <g transform={`translate(${mid} 0) scale(${isLeft ? -1 : 1} 1)`}>
      {Array.from({ length: lines }, (_, i) => (
        <path key={i} d={outline(depth, depth * (1-i/lines))}
          fill={dark ? "#484845" : i % 3 ? "#f4efe3" : "#fffaf0"}
          stroke={dark ? "#282826" : "#a69f92"} strokeWidth={Math.min(.42,depth)} />
      ))}
      <path d={outline(depth, depth)} fill={`url(#${id}-shade)`} />
    </g>;
  }
  return (
    <svg className="book-binding" ref={ref} aria-hidden="true">
      <defs>
        <clipPath id={`${id}-left`}>
          <path transform={`translate(${width} 0) scale(-1 1)`} d={outline(left)} />
        </clipPath>
        <clipPath id={`${id}-right`}><path d={outline(right)} /></clipPath>
        <linearGradient id={`${id}-shade`}>
          <stop stopColor="#26170d" stopOpacity=".6" />
          <stop offset=".07" stopColor="#4a321a" stopOpacity=".12" />
          <stop offset=".92" stopColor="#624526" stopOpacity=".03" />
          <stop offset="1" stopColor="#422d18" stopOpacity=".17" />
        </linearGradient>
        <linearGradient id={id}>
          <stop stopColor="#000" stopOpacity=".28" />
          <stop offset=".008" stopColor="#fff" stopOpacity=".24" />
          <stop offset=".02" stopColor="#000" stopOpacity=".08" />
          <stop offset=".47" stopColor="#000" stopOpacity=".1" />
          <stop offset=".5" stopColor="#000" stopOpacity={closed ? ".1" : ".5"} />
          <stop offset=".53" stopColor="#000" stopOpacity=".1" />
          <stop offset=".98" stopColor="#000" stopOpacity=".08" />
          <stop offset=".992" stopColor="#fff" stopOpacity=".24" />
          <stop offset="1" stopColor="#000" stopOpacity=".28" />
        </linearGradient>
      </defs>
      {w > 0 && <g strokeLinejoin="round">
        <path d={board(2)} fill="currentColor" stroke="currentColor" strokeWidth="3" />
        <path d={board(2)} fill="#0006" stroke="#0005" strokeWidth="3" />
        <path d={board(0)} fill="currentColor" stroke="currentColor" strokeWidth="2" />
        <path d={board(0)} fill={`url(#${id})`} stroke="#fff4" />
        {!closed && <path d={`M${mid-26} ${h} h52 Q${mid+13} ${h} ${mid+8} ${h+4}
          Q${mid} ${h+8} ${mid-8} ${h+4} Q${mid-13} ${h} ${mid-26} ${h}`} fill="#20150dbd" />}
        {stack(left, true)}
        {stack(right, false)}
      </g>}
    </svg>
  );
}
