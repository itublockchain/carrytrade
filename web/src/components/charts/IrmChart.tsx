// The market's kinked rate curve, with the kink (target) and today's utilization marked.
import { motion } from "motion/react";
import { useMemo, useState } from "react";

import { EASE } from "../ui";
import { useWidth } from "./LineChart";

export function IrmChart({
  base,
  slope1,
  kink,
  slope2,
  utilization,
  height = 220,
}: {
  base: number;
  slope1: number;
  kink: number;
  slope2: number;
  utilization: number;
  height?: number;
}) {
  const { ref, width } = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { t: 16, r: 12, b: 26, l: 40 };
  const w = Math.max(0, width - pad.l - pad.r);
  const h = height - pad.t - pad.b;
  const rate = (u: number) => (u <= kink ? base + slope1 * u : base + slope1 * kink + slope2 * (u - kink));
  const maxRate = rate(1);
  const sx = (u: number) => pad.l + u * w;
  const sy = (r: number) => pad.t + h - (r / (maxRate * 1.08 || 1)) * h;
  const path = useMemo(() => `M${sx(0)},${sy(rate(0))}L${sx(kink)},${sy(rate(kink))}L${sx(1)},${sy(rate(1))}`, [w, h, base, slope1, kink, slope2]);
  const u = Math.min(1, Math.max(0, utilization));
  const shown = hover ?? u;

  return (
    <div ref={ref} className="relative w-full" style={{ height }}>
      {width > 0 && (
        <svg
          width={width}
          height={height}
          className="touch-pan-y"
          onPointerMove={(e) => {
            const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
            setHover(Math.min(1, Math.max(0, (e.clientX - r.left - pad.l) / w)));
          }}
          onPointerLeave={() => setHover(null)}
        >
          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <g key={f}>
              <line x1={sx(f)} x2={sx(f)} y1={pad.t} y2={pad.t + h} stroke="var(--line)" />
              <text x={sx(f)} y={height - 8} textAnchor="middle" className="fill-[var(--faint)] text-[10.5px]" style={{ fontFamily: "var(--font-mono)" }}>
                {Math.round(f * 100)}%
              </text>
            </g>
          ))}
          {[0, 0.5, 1].map((f) => (
            <text key={f} x={pad.l - 8} y={sy(maxRate * f) + 3} textAnchor="end" className="fill-[var(--faint)] text-[10.5px]" style={{ fontFamily: "var(--font-mono)" }}>
              {(maxRate * f * 100).toFixed(0)}%
            </text>
          ))}
          <motion.path d={path} fill="none" stroke="var(--accent)" strokeWidth={2} initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 1.1, ease: EASE }} />
          <line x1={sx(kink)} x2={sx(kink)} y1={pad.t} y2={pad.t + h} stroke="var(--faint)" strokeDasharray="3 4" />
          <text x={sx(kink) + 6} y={pad.t + 10} className="fill-[var(--muted)] text-[11px]">
            Target {Math.round(kink * 100)}%
          </text>
          <line x1={sx(shown)} x2={sx(shown)} y1={pad.t} y2={pad.t + h} stroke={hover === null ? "var(--accent)" : "var(--faint)"} strokeDasharray={hover === null ? undefined : "2 4"} opacity={0.6} />
          <circle cx={sx(shown)} cy={sy(rate(shown))} r={4.5} fill="var(--bg)" stroke="var(--accent)" strokeWidth={2} />
        </svg>
      )}
      <div className="num pointer-events-none absolute top-0 right-0 text-right text-[12px] text-muted">
        {hover === null ? "Now" : "At"} {(shown * 100).toFixed(1)}% used <span className="text-fg">{(rate(shown) * 100).toFixed(2)}%</span>
      </div>
    </div>
  );
}
