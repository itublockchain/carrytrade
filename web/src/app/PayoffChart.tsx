// One year return of the position against the move of the funding currency.
// The line is drawn from @carrywall/math's returnAtFxMove, the red band is where the
// position would already have been liquidated on the way.
import { motion } from "motion/react";
import { useMemo, useRef, useState } from "react";

import { returnAt } from "@/lib/carry";
import { pct } from "@/lib/format";

const W = 640;
const H = 260;
const PAD = { l: 44, r: 16, t: 18, b: 30 };

export function PayoffChart({
  breakEven,
  yieldRate,
  borrowRate,
  leverage,
  liqDistance,
  earn,
  borrow,
}: {
  breakEven: number;
  yieldRate: number;
  borrowRate: number;
  leverage: number;
  liqDistance: number;
  earn: string;
  borrow: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);

  const minX = -0.1;
  const maxX = 0.6;
  const data = useMemo(() => {
    const pts: Array<{ x: number; y: number; y1: number }> = [];
    for (let i = 0; i <= 70; i++) {
      const x = minX + ((maxX - minX) * i) / 70;
      pts.push({ x, y: returnAt(yieldRate, borrowRate, leverage, x), y1: returnAt(yieldRate, borrowRate, 1, x) });
    }
    return pts;
  }, [yieldRate, borrowRate, leverage]);

  const ys = data.flatMap((d) => [d.y, d.y1]);
  const maxY = Math.max(0.2, ...ys) * 1.08;
  const minY = Math.min(-0.2, ...ys.map((v) => Math.max(v, -1.2))) * 1.08;
  const sx = (x: number) => PAD.l + ((x - minX) / (maxX - minX)) * (W - PAD.l - PAD.r);
  const sy = (y: number) => PAD.t + ((maxY - Math.max(y, minY)) / (maxY - minY)) * (H - PAD.t - PAD.b);
  const path = (k: "y" | "y1") => data.map((d, i) => `${i ? "L" : "M"}${sx(d.x).toFixed(1)},${sy(d[k]).toFixed(1)}`).join(" ");

  // funding currency move at which the collateral has lost liqDistance of its dollar value
  const liqMove = liqDistance >= 1 ? null : liqDistance / (1 - liqDistance);
  const be = breakEven > minX && breakEven < maxX ? breakEven : null;

  const h = hover !== null ? data[hover] : null;

  const onMove = (e: React.PointerEvent) => {
    const r = svg.current!.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * W;
    const i = Math.round(((x - PAD.l) / (W - PAD.l - PAD.r)) * 70);
    setHover(Math.max(0, Math.min(70, i)));
  };

  const ticksY = [minY, 0, maxY / 2, maxY].map((v) => Math.round(v * 10) / 10).filter((v, i, a) => a.indexOf(v) === i);

  return (
    <div className="relative">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <div className="text-[13.5px] text-muted">
          One year return if {borrow} rises against {earn} by
        </div>
        <div className="num text-[13px] text-muted">
          {h ? (
            <>
              <span className="text-fg">{pct(h.x, 0)}</span> move · <span style={{ color: h.y >= 0 ? "var(--pos)" : "var(--neg)" }}>{pct(h.y, 1)}</span> at {leverage.toFixed(1)}x
            </>
          ) : (
            "hover the chart"
          )}
        </div>
      </div>
      <svg
        ref={svg}
        viewBox={`0 0 ${W} ${H}`}
        className="w-full touch-none select-none"
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label="Return against exchange rate move"
      >
        <defs>
          <linearGradient id="pf-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
          <pattern id="pf-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--neg)" strokeOpacity="0.35" strokeWidth="1.5" />
          </pattern>
        </defs>

        {ticksY.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={sy(t)} y2={sy(t)} stroke="var(--line)" strokeDasharray={t === 0 ? "" : "2 4"} />
            <text x={PAD.l - 8} y={sy(t) + 4} textAnchor="end" className="num" fontSize="10.5" fill="var(--faint)">
              {Math.round(t * 100)}%
            </text>
          </g>
        ))}
        {[0, 0.2, 0.4, 0.6].map((t) => (
          <text key={t} x={sx(t)} y={H - 8} textAnchor="middle" className="num" fontSize="10.5" fill="var(--faint)">
            {t === 0 ? "flat" : `+${t * 100}%`}
          </text>
        ))}

        {liqMove !== null && liqMove < maxX && (
          <motion.rect initial={false} animate={{ x: sx(liqMove), width: W - PAD.r - sx(liqMove) }} transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] }} y={PAD.t} height={H - PAD.t - PAD.b} fill="url(#pf-hatch)" />
        )}

        <motion.path initial={false} animate={{ d: path("y1") }} transition={{ duration: 0.5 }} fill="none" stroke="var(--faint)" strokeWidth="1.25" strokeDasharray="4 4" />
        <motion.path
          initial={false}
          animate={{ d: `${path("y")} L${sx(maxX)},${sy(0)} L${sx(minX)},${sy(0)} Z` }}
          transition={{ duration: 0.5 }}
          fill="url(#pf-fill)"
        />
        <motion.path initial={false} animate={{ d: path("y") }} transition={{ duration: 0.5 }} fill="none" stroke="var(--accent)" strokeWidth="2.25" strokeLinejoin="round" />

        {be !== null && (
          <g>
            <motion.circle initial={false} animate={{ cx: sx(be), cy: sy(0) }} r="4.5" fill="var(--bg)" stroke="var(--fg)" strokeWidth="1.5" />
          </g>
        )}

        {h && (
          <g>
            <line x1={sx(h.x)} x2={sx(h.x)} y1={PAD.t} y2={H - PAD.b} stroke="var(--fg)" strokeOpacity="0.35" strokeDasharray="2 3" />
            <circle cx={sx(h.x)} cy={sy(h.y)} r="4" fill="var(--accent)" stroke="var(--bg)" strokeWidth="2" />
          </g>
        )}
      </svg>
      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1.5 text-[12px] text-muted">
        <span className="inline-flex items-center gap-2">
          <span className="h-0.5 w-4 rounded bg-accent" /> {leverage.toFixed(1)}x position
        </span>
        <span className="inline-flex items-center gap-2">
          <span className="h-0 w-4 border-t border-dashed border-[var(--faint)]" /> Unlevered
        </span>
        {be !== null && (
          <span className="inline-flex items-center gap-2">
            <span className="size-2 rounded-full border border-fg" /> Break-even at {borrow} +{pct(be, 1)}
          </span>
        )}
        {liqMove !== null && (
          <span className="inline-flex items-center gap-2">
            <span className="h-2 w-4" style={{ background: "repeating-linear-gradient(45deg, color-mix(in srgb, var(--neg) 45%, transparent) 0 2px, transparent 2px 5px)" }} /> Liquidated past {borrow} +{pct(liqMove, 1)}
          </span>
        )}
      </div>
    </div>
  );
}
