// One position, built in front of you. The section pins and the scrollbar drives the
// router's real call sequence: USDC in, flash loan, one swap, collateral, borrow, flash
// repaid, then the position earns. Coins travel between the nodes as you scroll, both
// ways, and the page only moves on once the story is told.
import { ArrowsClockwise, Bank, CurrencyCircleDollar, Stack, UserCircle } from "@phosphor-icons/react";
import { AnimatePresence, motion, useMotionValueEvent, useReducedMotion } from "motion/react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { EASE, Num } from "@/components/ui";
import { quickCarry } from "@/lib/carry";
import { cx } from "@/lib/format";

import { usePinProgress } from "./scroll";
import { useLiveRates } from "./useLiveRates";

const VB = { w: 840, h: 440 };
const NODES = {
  wallet: { x: 90, y: 330, label: "Your wallet", sub: "1,000 USDC", icon: UserCircle },
  router: { x: 340, y: 330, label: "CarryRouter", sub: "one transaction", icon: ArrowsClockwise },
  swap: { x: 600, y: 330, label: "Swap pool", sub: "at the oracle price", icon: CurrencyCircleDollar },
  lend: { x: 340, y: 110, label: "Yen lenders", sub: "lending pool", icon: Bank },
  market: { x: 600, y: 110, label: "Your position", sub: "isolated market", icon: Stack },
} as const;
type NodeKey = keyof typeof NODES;

const EDGES: Array<[NodeKey, NodeKey]> = [
  ["wallet", "router"],
  ["lend", "router"],
  ["router", "swap"],
  ["swap", "market"],
  ["market", "router"],
];

type Kind = "usdc" | "yen" | "lira";
const GLYPH: Record<Kind, string> = { usdc: "$", yen: "¥", lira: "₺" };
const COLORS: Record<Kind, string> = { usdc: "var(--accent)", yen: "var(--fg)", lira: "#79aaf2" };

interface Step {
  title: string;
  body: string;
  moves: Array<[NodeKey, NodeKey, Kind]>;
  active: NodeKey[];
}

const STEPS: Step[] = [
  { title: "Bring USDC", body: "It is the money you put in and the gas you pay. No second token, on an L1 of its own.", moves: [["wallet", "router", "usdc"]], active: ["wallet", "router"] },
  { title: "Flash-borrow the funding", body: "The router borrows the yen it will owe from the lending pool for the length of the transaction.", moves: [["lend", "router", "yen"]], active: ["lend", "router"] },
  { title: "One swap into the rate token", body: "Your USDC and the yen become the lira rate token in a single swap at the oracle price.", moves: [["router", "swap", "usdc"], ["swap", "market", "lira"]], active: ["router", "swap", "market"] },
  { title: "Collateral in, loan out", body: "The tokens become your collateral, the yen is borrowed in your name and the flash loan is repaid.", moves: [["market", "router", "yen"], ["router", "lend", "yen"]], active: ["market", "router", "lend"] },
  { title: "Earn the gap, every block", body: "The lira rate accrues into the token's value and the yen rate into your debt. You keep the difference.", moves: [], active: ["market"] },
];

const clamp = (v: number) => Math.max(0, Math.min(1, v));
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const px = (x: number) => `${(x / VB.w) * 100}%`;
const py = (y: number) => `${(y / VB.h) * 100}%`;

function Node({ k, active, children }: { k: NodeKey; active: boolean; children?: ReactNode }) {
  const n = NODES[k];
  const Icon = n.icon;
  return (
    <div className="absolute z-10 -translate-x-1/2 -translate-y-1/2" style={{ left: px(n.x), top: py(n.y) }}>
      <motion.div
        animate={{ scale: active ? 1 : 0.94, opacity: active ? 1 : 0.5 }}
        transition={{ duration: 0.5, ease: EASE }}
        className={cx("flex w-[100px] flex-col items-center rounded-2xl border px-2 py-2.5 text-center sm:w-[150px] sm:px-3 sm:py-3.5", active ? "border-accent-line" : "border-line")}
        style={{
          boxShadow: active ? "0 18px 50px -20px var(--accent)" : "none",
          background: active ? "color-mix(in srgb, var(--accent) 7%, var(--surface))" : "var(--surface)",
        }}
      >
        <Icon size={20} className={active ? "text-accent-ink" : "text-muted"} />
        <div className="mt-1.5 text-[11.5px] font-medium sm:text-[13.5px]">{n.label}</div>
        <div className="hidden text-[11.5px] text-faint sm:block">{n.sub}</div>
        {children}
      </motion.div>
    </div>
  );
}

function Coin({ from, to, kind, t }: { from: NodeKey; to: NodeKey; kind: Kind; t: number }) {
  const a = NODES[from];
  const b = NODES[to];
  const at = (u: number) => [a.x + (b.x - a.x) * clamp(u), a.y + (b.y - a.y) * clamp(u)] as const;
  const e = ease(t);
  const [x, y] = at(e);
  return (
    <>
      {[0.12, 0.07].map((lag, i) => {
        const [tx, ty] = at(e - lag);
        return <span key={i} className="absolute z-20 -translate-x-1/2 -translate-y-1/2 rounded-full" style={{ left: px(tx), top: py(ty), width: 14 - i * 4, height: 14 - i * 4, background: COLORS[kind], opacity: 0.18 + i * 0.12 }} />;
      })}
      <span
        className="absolute z-30 grid -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full text-[13px] font-semibold"
        style={{
          left: px(x),
          top: py(y),
          width: 28,
          height: 28,
          background: COLORS[kind],
          color: kind === "yen" ? "var(--bg)" : "#fff",
          boxShadow: `0 0 0 5px color-mix(in srgb, ${COLORS[kind]} 22%, transparent), 0 0 28px ${COLORS[kind]}`,
        }}
      >
        {GLYPH[kind]}
      </span>
    </>
  );
}

/* ------------------------------------------------------------------ after the story */

type SimEvent = { id: number; kind: "fx" | "supply" | "accrue" | "open"; text: string; at: NodeKey; tone?: "pos" | "neg" };

/**
 * The position keeps living once the story is told. Each second is a day: lira interest
 * grows the collateral, yen interest grows the debt, the oracle moves USD/TRY a little
 * (a random walk that leans back to 48), lenders add yen and other traders open
 * positions through the router. Every number follows from the one before it.
 */
function useLiveSim(on: boolean, yieldRate: number, borrowRate: number) {
  const [st, setSt] = useState({ day: 0, fx: 48, nav: 1, debtIdx: 1, pool: 40_000_000, events: [] as SimEvent[], flash: null as NodeKey | null, coin: null as null | { id: number; from: NodeKey; to: NodeKey; kind: Kind } });
  useEffect(() => {
    if (!on) {
      setSt((x) => ({ ...x, day: 0, fx: 48, nav: 1, debtIdx: 1, events: [], flash: null, coin: null }));
      return;
    }
    let id = 0;
    const t = setInterval(() => {
      setSt((x) => {
        const day = x.day + 1;
        const nav = x.nav * (1 + yieldRate / 365);
        const debtIdx = x.debtIdx * (1 + borrowRate / 365);
        // random walk with a pull back to 48, at most 0.6% a day
        const shock = (Math.random() - 0.5) * 0.012;
        const fx = Math.max(40, x.fx * (1 + shock + (48 - x.fx) * 0.0015));
        const roll = Math.random();
        let ev: SimEvent | null = null;
        let flash: NodeKey | null = null;
        let coin: typeof x.coin = null;
        let pool = x.pool;
        if (Math.abs(shock) > 0.004) {
          ev = { id: ++id, kind: "fx", text: `Price update, USD/TRY ${fx.toFixed(2)}`, at: "swap", tone: fx > x.fx ? "neg" : "pos" };
          flash = "swap";
        } else if (roll < 0.3) {
          const add = Math.round(20 + Math.random() * 80) * 1000;
          pool += add;
          ev = { id: ++id, kind: "supply", text: `A lender added ¥${add.toLocaleString("en-US")}`, at: "lend", tone: "pos" };
          flash = "lend";
          coin = { id, from: "wallet", to: "lend", kind: "yen" };
        } else if (roll < 0.55) {
          ev = { id: ++id, kind: "open", text: "Another trader opened a position", at: "router" };
          flash = "router";
          coin = { id, from: "wallet", to: "router", kind: "usdc" };
        } else {
          const gain = 2000 * (yieldRate / 365) * (48 / fx);
          ev = { id: ++id, kind: "accrue", text: `+$${gain.toFixed(2)} lira interest`, at: "market", tone: "pos" };
          flash = "market";
        }
        return { day, fx, nav, debtIdx, pool, events: ev ? [...x.events.slice(-2), ev] : x.events, flash, coin };
      });
    }, 1000);
    return () => clearInterval(t);
  }, [on, yieldRate, borrowRate]);
  const collateral = 2000 * st.nav * (48 / st.fx);
  const debt = 1000 * st.debtIdx;
  return { ...st, collateral, debt, earned: collateral - debt - 1000 };
}

const money = (v: number) => `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function Tick({ v, tone }: { v: string; tone?: "pos" | "neg" | "warn" }) {
  return (
    <span className="num tabular" style={{ color: tone ? `var(--${tone})` : undefined }}>
      {v}
    </span>
  );
}

function LiveLayer({ sim }: { sim: ReturnType<typeof useLiveSim> }) {
  const last = sim.events[sim.events.length - 1];
  return (
    <>
      {sim.coin && <TravelCoin key={sim.coin.id} from={sim.coin.from} to={sim.coin.to} kind={sim.coin.kind} />}
      <AnimatePresence>
        {last && (
          <motion.div
            key={last.id}
            initial={{ opacity: 0, y: 8, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.45, ease: EASE }}
            className="absolute z-40 -translate-x-1/2 rounded-xl border border-line-2 bg-bg px-3 py-1.5 text-[11.5px] whitespace-nowrap shadow-lg sm:text-[12.5px]"
            style={{ left: px(NODES[last.at].x), top: py(NODES[last.at].y - 78), color: last.tone ? `var(--${last.tone})` : "var(--fg)" }}
          >
            {last.text}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}

function TravelCoin({ from, to, kind }: { from: NodeKey; to: NodeKey; kind: Kind }) {
  const [t, setT] = useState(0);
  useEffect(() => {
    const start = performance.now();
    let f = 0;
    const loop = (now: number) => {
      const v = Math.min(1, (now - start) / 800);
      setT(v);
      if (v < 1) f = requestAnimationFrame(loop);
    };
    f = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(f);
  }, []);
  if (t <= 0 || t >= 1) return null;
  return <Coin from={from} to={to} kind={kind} t={t} />;
}

export function FlowStory() {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const progress = usePinProgress(ref);
  const [p, setP] = useState(reduce ? 1 : 0);
  useMotionValueEvent(progress, "change", (v) => !reduce && setP(v));

  const { rates } = useLiveRates();
  const carry = quickCarry(rates.TRY.rate, rates.JPY.rate, 2);

  const seg = Math.max(0, Math.min(STEPS.length - 0.0001, p * STEPS.length * 1.04));
  const step = Math.floor(seg);
  const t = seg - step;
  const s = STEPS[step]!;
  const active = new Set(s.active);

  const moveT = (j: number, n: number) => clamp((t - 0.1 - (j * 0.8) / n) / (0.8 / n));
  const edgeLit = (a: NodeKey, b: NodeKey) => {
    for (let i = 0; i <= step; i++) {
      const m = STEPS[i]!.moves.findIndex(([f, to]) => (f === a && to === b) || (f === b && to === a));
      if (m < 0) continue;
      if (i < step) return 1;
      return moveT(m, STEPS[i]!.moves.length) > 0 ? 1 : 0;
    }
    return 0;
  };

  // after the story the position lives on its own: one second is one day
  const live = step === STEPS.length - 1 && !reduce;
  const sim = useLiveSim(live, rates.TRY.rate, rates.JPY.rate);
  const collateral = live ? sim.collateral : 2000 * ease(clamp((seg - 2.55) / 0.4));
  const debt = live ? sim.debt : 1000 * ease(clamp((seg - 3.1) / 0.35));
  // only once the loan is fully drawn, a half-drawn loan would show a meaningless ratio
  const hf = debt > 999 ? (collateral * 0.72) / debt : null;
  const inTx = seg > 0.95 && seg < 3.95;
  const txDraw = clamp((seg - 0.9) / 2.9);


  return (
    <section ref={ref} id="how" className="relative" style={{ height: reduce ? "auto" : `${STEPS.length * 95 + 80}vh` }}>
      <div className={cx("top-0 flex h-[100svh] items-center overflow-hidden", !reduce && "sticky")}>
        <div className="mx-auto grid w-full max-w-[1320px] gap-5 px-4 pt-20 pb-6 sm:px-6 lg:grid-cols-[360px_1fr] lg:gap-14 lg:py-14">
          {/* captions */}
          <div className="order-2 lg:order-1 lg:self-center">
            <ol className="space-y-1">
              {STEPS.map((st, i) => (
                <li key={st.title} className={cx(i !== step && "hidden lg:block")}>
                  <div className={cx("flex items-baseline gap-4 py-2.5 transition-colors duration-500", i === step ? "text-fg" : i < step ? "text-muted" : "text-faint")}>
                    <span className="num w-5 text-[12px]">{String(i + 1).padStart(2, "0")}</span>
                    <span className="text-[19px] tracking-[-0.02em] sm:text-[22px]">{st.title}</span>
                  </div>
                  <AnimatePresence initial={false}>
                    {i === step && (
                      <motion.p
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: "auto", opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.5, ease: EASE }}
                        className="overflow-hidden pl-9 text-[14.5px] leading-relaxed text-muted"
                      >
                        <span className="block pb-3">{st.body}</span>
                      </motion.p>
                    )}
                  </AnimatePresence>
                </li>
              ))}
            </ol>
            <div className="mt-6 h-[2px] w-full overflow-hidden rounded bg-[var(--line)]">
              <div className="h-full bg-accent" style={{ width: `${clamp(p * 1.04) * 100}%` }} />
            </div>
          </div>

          {/* scene */}
          <div className="order-1 mx-auto w-full max-w-[min(100%,calc((100svh-330px)*1.95))] lg:order-2 lg:max-w-[min(100%,calc((100svh-220px)*1.95))]">
            <div className="card relative overflow-hidden p-3 sm:p-6">
              <div className="relative w-full" style={{ aspectRatio: `${VB.w} / ${VB.h}` }}>
                <svg viewBox={`0 0 ${VB.w} ${VB.h}`} className="absolute inset-0 size-full" aria-hidden>
                  {EDGES.map(([a, b]) => {
                    const A = NODES[a];
                    const B = NODES[b];
                    const on = edgeLit(a, b) > 0 && active.has(a) && active.has(b);
                    return (
                      <g key={`${a}${b}`}>
                        <line x1={A.x} y1={A.y} x2={B.x} y2={B.y} stroke="var(--line-2)" strokeWidth="1.5" />
                        <motion.line
                          x1={A.x}
                          y1={A.y}
                          x2={B.x}
                          y2={B.y}
                          stroke="var(--accent)"
                          strokeWidth="1.5"
                          strokeDasharray="4 6"
                          animate={{ opacity: on ? 0.9 : 0, strokeDashoffset: on ? [0, -40] : 0 }}
                          transition={{ opacity: { duration: 0.4 }, strokeDashoffset: { duration: 1.2, repeat: Infinity, ease: "linear" } }}
                        />
                      </g>
                    );
                  })}
                  {/* the single transaction, drawn as the scroll goes */}
                  <rect x={20} y={30} width={800} height={380} rx={26} fill="none" stroke="var(--accent)" strokeWidth={1.25} pathLength={1} strokeDasharray={`${txDraw} 1`} opacity={inTx ? 0.7 : 0.25} style={{ transition: "opacity .6s" }} />
                </svg>
                {(Object.keys(NODES) as NodeKey[]).map((k) => (
                  <Node key={k} k={k} active={active.has(k) || (live && sim.flash === k)}>
                    {k === "swap" && live && <div className="num mt-1 text-[11px] text-muted sm:text-[12px]">USD/TRY {sim.fx.toFixed(2)}</div>}
                    {k === "lend" && live && <div className="num mt-1 text-[11px] text-muted sm:text-[12px]">¥{(sim.pool / 1e6).toFixed(1)}M</div>}
                    {k === "market" && collateral > 1 && (
                      <div className="num mt-1 text-[11px] text-accent-ink sm:text-[12px]">${Math.round(collateral).toLocaleString("en-US")} mTRY</div>
                    )}
                  </Node>
                ))}
                {live && <LiveLayer sim={sim} />}
                {!reduce && s.moves.map(([from, to, kind], j) => {
                  const mt = moveT(j, s.moves.length);
                  return mt > 0 && mt < 1 ? <Coin key={`${step}-${j}`} from={from} to={to} kind={kind} t={mt} /> : null;
                })}
                <AnimatePresence>
                  {inTx && (
                    <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="absolute top-[1%] left-1/2 -translate-x-1/2 text-[12px] font-medium tracking-[-0.01em] text-accent-ink sm:text-[13.5px]">
                      Inside one transaction
                    </motion.div>
                  )}
                  {live && (
                    <motion.div initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="absolute top-[1%] left-1/2 -translate-x-1/2 text-[12px] font-medium tracking-[-0.01em] text-pos sm:text-[13.5px]">
                      Day {sim.day} of the position
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {/* ledger */}
              <div className="mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-line bg-[var(--line)] sm:mt-5 sm:grid-cols-4">
                {[
                  { k: "Collateral", v: live ? <Tick v={money(collateral)} /> : <Num value={collateral} prefix="$" format={{ maximumFractionDigits: 0 }} /> },
                  { k: "Yen debt", v: live ? <Tick v={money(debt)} /> : <Num value={debt} prefix="$" format={{ maximumFractionDigits: 0 }} /> },
                  {
                    k: "Health factor",
                    v: hf ? (
                      live ? (
                        <Tick v={hf.toFixed(2)} tone={hf < 1.2 ? "warn" : undefined} />
                      ) : (
                        <Num value={hf} format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }} />
                      )
                    ) : (
                      <span className="text-faint">-</span>
                    ),
                  },
                  {
                    k: live ? "Earned so far" : "Net carry at 2x",
                    v: live ? (
                        <Tick v={`${sim.earned >= 0 ? "+" : "-"}$${Math.abs(sim.earned).toFixed(2)}`} tone={sim.earned >= 0 ? "pos" : "neg"} />
                      ) : (
                        <Num value={carry.netCarry * 100} suffix="%" format={{ maximumFractionDigits: 1, minimumFractionDigits: 1 }} />
                      ),
                  },
                ].map((c) => (
                  <div key={c.k} className="bg-surface px-3 py-3 sm:px-4">
                    <div className="text-[11.5px] text-muted">{c.k}</div>
                    <div className="mt-1 text-[18px] tracking-[-0.02em] sm:text-[20px]">{c.v}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
