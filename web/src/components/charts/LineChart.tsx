// Light SVG line chart: area fill, hover scrub with a dotted crosshair, and a pulsing
// dot at the newest point. No chart library, so it stays small and themable.
import { motion } from "motion/react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { EASE } from "../ui";

export interface Point {
  x: number;
  y: number;
}

export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e?.contentRect.width ?? 0));
    ro.observe(el);
    setWidth(el.getBoundingClientRect().width);
    return () => ro.disconnect();
  }, []);
  return { ref, width };
}

export function LineChart({
  points,
  height = 220,
  formatY = (v) => v.toFixed(2),
  formatX = (v) => new Date(v * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }),
  color = "var(--accent)",
  empty = "No data yet",
  header,
  step = false,
  yMin,
}: {
  points: Point[];
  height?: number;
  formatY?: (v: number) => string;
  formatX?: (v: number) => string;
  color?: string;
  empty?: ReactNode;
  /** Renders above the chart and gets the hovered (or latest) point. */
  header?: (p: Point | null, hovering: boolean) => ReactNode;
  step?: boolean;
  yMin?: number;
}) {
  const { ref, width } = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { t: 12, r: 8, b: 22, l: 8 };
  const w = Math.max(0, width - pad.l - pad.r);
  const h = height - pad.t - pad.b;
  const id = useMemo(() => `g${Math.random().toString(36).slice(2, 8)}`, []);

  const sorted = useMemo(() => [...points].sort((a, b) => a.x - b.x), [points]);
  const scale = useMemo(() => {
    if (sorted.length === 0) return null;
    const xs = sorted.map((p) => p.x);
    const ys = sorted.map((p) => p.y);
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    let y0 = yMin ?? Math.min(...ys);
    let y1 = Math.max(...ys);
    if (y1 - y0 < 1e-12) {
      y0 -= Math.abs(y0) * 0.05 || 1;
      y1 += Math.abs(y1) * 0.05 || 1;
    }
    const span = y1 - y0;
    y0 -= span * 0.08;
    y1 += span * 0.08;
    const sx = (x: number) => pad.l + (x1 === x0 ? w : ((x - x0) / (x1 - x0)) * w);
    const sy = (y: number) => pad.t + h - ((y - y0) / (y1 - y0)) * h;
    return { sx, sy, x0, x1 };
  }, [sorted, w, h, yMin, pad.l, pad.t]);

  const path = useMemo(() => {
    if (!scale || sorted.length === 0) return "";
    return sorted
      .map((p, i) => {
        const X = scale.sx(p.x);
        const Y = scale.sy(p.y);
        if (i === 0) return `M${X},${Y}`;
        if (step) return `H${X}V${Y}`;
        return `L${X},${Y}`;
      })
      .join("");
  }, [scale, sorted, step]);

  const last = sorted[sorted.length - 1] ?? null;
  const active = hover !== null ? sorted[hover] ?? null : last;

  const onMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!scale || sorted.length === 0) return;
    const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    const px = e.clientX - r.left;
    let best = 0;
    let bestD = Infinity;
    sorted.forEach((p, i) => {
      const d = Math.abs(scale.sx(p.x) - px);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    setHover(best);
  };

  return (
    <div>
      {header?.(active, hover !== null)}
      <div ref={ref} className="relative w-full" style={{ height }}>
        {sorted.length < 2 || !scale ? (
          <div className="grid h-full place-items-center text-[13px] text-faint">{empty}</div>
        ) : (
          <svg width={width} height={height} onPointerMove={onMove} onPointerLeave={() => setHover(null)} className="touch-pan-y overflow-visible">
            <defs>
              <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity="0.22" />
                <stop offset="100%" stopColor={color} stopOpacity="0" />
              </linearGradient>
            </defs>
            {[0.25, 0.5, 0.75].map((f) => (
              <line key={f} x1={pad.l} x2={pad.l + w} y1={pad.t + h * f} y2={pad.t + h * f} stroke="var(--line)" />
            ))}
            <motion.path
              d={`${path}V${pad.t + h}H${pad.l}Z`}
              fill={`url(#${id})`}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.9, ease: EASE }}
            />
            <motion.path
              d={path}
              fill="none"
              stroke={color}
              strokeWidth={1.75}
              strokeLinejoin="round"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: 1.2, ease: EASE }}
            />
            {last && hover === null && (
              <g transform={`translate(${scale.sx(last.x)},${scale.sy(last.y)})`}>
                <circle r={9} fill={color} opacity={0.25}>
                  <animate attributeName="r" values="3;10;3" dur="2s" repeatCount="indefinite" />
                  <animate attributeName="opacity" values="0.35;0;0.35" dur="2s" repeatCount="indefinite" />
                </circle>
                <circle r={3.2} fill={color} />
              </g>
            )}
            {active && hover !== null && (
              <g>
                <line x1={scale.sx(active.x)} x2={scale.sx(active.x)} y1={pad.t} y2={pad.t + h} stroke="var(--faint)" strokeDasharray="2 4" />
                <circle cx={scale.sx(active.x)} cy={scale.sy(active.y)} r={4} fill="var(--bg)" stroke={color} strokeWidth={2} />
              </g>
            )}
            <text x={pad.l} y={height - 6} className="fill-[var(--faint)] text-[10.5px]" style={{ fontFamily: "var(--font-mono)" }}>
              {formatX(sorted[0]!.x)}
            </text>
            <text x={pad.l + w} y={height - 6} textAnchor="end" className="fill-[var(--faint)] text-[10.5px]" style={{ fontFamily: "var(--font-mono)" }}>
              {hover !== null && active ? formatX(active.x) : formatX(last!.x)}
            </text>
          </svg>
        )}
        {hover !== null && active && scale && (
          <div
            className="num pointer-events-none absolute -translate-x-1/2 rounded-lg border border-line-2 bg-surface px-2 py-1 text-[11.5px] shadow-lg"
            style={{ left: Math.min(Math.max(scale.sx(active.x), 40), width - 40), top: 0 }}
          >
            {formatY(active.y)}
          </div>
        )}
      </div>
    </div>
  );
}
