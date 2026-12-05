// Hero: the headline, and the product in one moving picture. A globe draws an arc from
// where money is borrowed to where it earns; two blocks, Earn and Borrow, snap together
// into a position whose net carry is computed live by @carrywall/math.
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useMemo, useState } from "react";

import { DiscoverButton } from "@/components/block/DiscoverButton";
import { Block } from "@/components/CarryBlocks";
import { Globe, type GlobeArc, type GlobeMarker } from "@/components/Globe";
import { Button, EASE, Flag, Lines, Num, Pct } from "@/components/ui";
import { quickCarry, yieldCurrencyLoss } from "@/lib/carry";
import { CURRENCIES, type CurrencyCode } from "@/lib/currencies";

import { useLiveRates, type Rate } from "./useLiveRates";

const PAIRS: Array<[CurrencyCode, CurrencyCode]> = [
  ["TRY", "JPY"],
  ["TRY", "USD"],
  ["EUR", "USD"],
  ["BRL", "JPY"],
];

function FlagPick({
  codes,
  value,
  onPick,
  label,
  live,
}: {
  codes: CurrencyCode[];
  value: CurrencyCode;
  onPick: (c: CurrencyCode) => void;
  label: string;
  live: Record<CurrencyCode, Rate>;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="w-[52px] text-[12.5px] text-muted">{label}</span>
      <div className="flex items-center gap-1.5">
        {codes.map((c) => {
          const on = c === value;
          return (
            <button
              key={c}
              onClick={() => onPick(c)}
              title={`${CURRENCIES[c].name}${live[c].live ? "" : ", planned"}`}
              aria-pressed={on}
              className={`relative grid size-10 place-items-center rounded-full transition-[transform,box-shadow] duration-300 hover:scale-110 active:scale-95 ${on ? "shadow-[0_0_0_2px_var(--bg),0_0_0_4px_var(--accent)]" : "opacity-70 hover:opacity-100"}`}
            >
              <Flag code={c} size={30} />
            </button>
          );
        })}
      </div>
    </div>
  );
}

const SHORT: Record<CurrencyCode, string> = { TRY: "lira", BRL: "real", MXN: "peso", USD: "dollar", JPY: "yen", EUR: "euro" };

/** A word that slides out and in when it changes. */
function SwapWord({ word }: { word: string }) {
  return (
    <span className="relative inline-block overflow-hidden pb-[0.1em] -mb-[0.1em] align-top">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={word}
          initial={{ y: "70%", opacity: 0, filter: "blur(6px)" }}
          animate={{ y: "0%", opacity: 1, filter: "blur(0px)" }}
          exit={{ y: "-70%", opacity: 0, filter: "blur(6px)" }}
          transition={{ duration: 0.55, ease: EASE }}
          className="inline-block"
        >
          {word}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** A live rate in the headline, rolling digits, in the accent colour. */
function RateWord({ value }: { value: number }) {
  return (
    <span className="tabular text-accent">
      <SwapWord word={`${(value * 100).toFixed(value < 0.1 ? 2 : 1)}%`} />
    </span>
  );
}

/**
 * One block on top of a small deck of the other currencies of its side. Hover fans
 * the deck out like a catalogue, a click on a card behind brings it forward, and the
 * front card can be thrown left or right to flip to the next one.
 */
function DeckBlock({
  side,
  codes,
  code,
  rates,
  onPick,
}: {
  side: "earn" | "borrow";
  codes: CurrencyCode[];
  code: CurrencyCode;
  rates: Record<CurrencyCode, { rate: number; live: boolean }>;
  onPick: (c: CurrencyCode) => void;
}) {
  const [open, setOpen] = useState(false);
  const i = codes.indexOf(code);
  const others = [codes[(i + 1) % codes.length]!, codes[(i + 2) % codes.length]!];
  const dir = side === "earn" ? -1 : 1;
  return (
    <div className="relative" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      {others
        .map((c, k) => (
          <motion.button
            key={c}
            onClick={() => onPick(c)}
            aria-label={`${side === "earn" ? "Earn" : "Borrow"} ${CURRENCIES[c].name}`}
            className="absolute inset-0 flex items-start gap-2 rounded-[18px] border border-line bg-surface p-3.5 text-left"
            initial={false}
            animate={
              open
                ? { x: dir * (k + 1) * 26, y: -(k + 1) * 46, rotate: dir * (k + 1) * 4, opacity: 1 }
                : { x: dir * (k + 1) * 5, y: -(k + 1) * 7, rotate: dir * (k + 1) * 1.5, opacity: 0.7 - k * 0.25 }
            }
            whileHover={{ scale: 1.03 }}
            transition={{ type: "spring", stiffness: 300, damping: 26 }}
            style={{ zIndex: -1 - k }}
          >
            <Flag code={c} size={22} />
            <span className="text-[13px] text-muted">
              {side === "earn" ? (CURRENCIES[c].yieldToken ?? CURRENCIES[c].token) : CURRENCIES[c].token} <span className="tabular text-fg">{(rates[c].rate * 100).toFixed(1)}%</span>
            </span>
          </motion.button>
        ))
        .reverse()}
      <motion.div
        drag="x"
        dragSnapToOrigin
        dragElastic={0.35}
        dragConstraints={{ left: 0, right: 0 }}
        onDragEnd={(_, info) => {
          if (Math.abs(info.offset.x) < 50) return;
          const next = info.offset.x < 0 ? (i + 1) % codes.length : (i - 1 + codes.length) % codes.length;
          onPick(codes[next]!);
        }}
        whileHover={{ y: -4 }}
        whileTap={{ scale: 0.98, cursor: "grabbing" }}
        className="relative cursor-grab"
      >
        <Block side={side} code={code} rate={rates[code].rate} compact />
      </motion.div>
    </div>
  );
}

/**
 * The result of the two blocks. It stays on screen and changes in place: it dims and
 * sinks a little while the blocks come apart, a band of light sweeps across when the
 * new pair lands, the number rolls to its new value and the side text cross-fades.
 */
function ResultCard({ pairKey, joined, carry, safe, earn, live }: { pairKey: string; joined: boolean; carry: number; safe: number; earn: CurrencyCode; live: boolean }) {
  const fade = {
    initial: { opacity: 0, y: 8, filter: "blur(6px)" },
    animate: { opacity: 1, y: 0, filter: "blur(0px)" },
    exit: { opacity: 0, y: -8, filter: "blur(6px)" },
    transition: { duration: 0.45, ease: EASE },
  };
  return (
    <motion.div
      initial={{ opacity: 0, y: -14 }}
      animate={{ opacity: joined ? 1 : 0.55, y: joined ? 0 : -8, scale: joined ? 1 : 0.97 }}
      transition={{ duration: 0.6, ease: EASE }}
      className="relative mx-auto -mt-1 w-[92%] overflow-hidden rounded-b-[18px] border border-t-0 border-accent-line bg-accent px-4 py-3 text-white shadow-[0_24px_60px_-24px_var(--accent)]"
    >
      {/* light sweep on every new pair */}
      <AnimatePresence>
        {joined && (
          <motion.span
            key={pairKey}
            aria-hidden
            className="pointer-events-none absolute inset-y-0 w-1/3 -skew-x-12"
            style={{ background: "linear-gradient(90deg, transparent, rgba(255,255,255,.28), transparent)" }}
            initial={{ left: "-40%" }}
            animate={{ left: "120%" }}
            exit={{ opacity: 0 }}
            transition={{ duration: 1.1, ease: [0.65, 0, 0.35, 1] }}
          />
        )}
      </AnimatePresence>
      <div className="relative flex items-center justify-between gap-3">
        <div>
          <div className="text-[11.5px] text-white/70">Net carry at 2x</div>
          <div className="text-[24px] leading-none tracking-[-0.03em]">
            <Num value={carry * 100} format={{ maximumFractionDigits: 1, minimumFractionDigits: 1 }} />
            <span className="text-white/60">%</span>
          </div>
        </div>
        <div className="relative min-h-[34px] text-right text-[11.5px] leading-snug text-white/75">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div key={pairKey} {...fade}>
              Safe until {earn} loses {(safe * 100).toFixed(1)}%
              <br />
              {live ? "Live on the L1" : "Planned pair"}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </motion.div>
  );
}

export function Hero() {
  const { rates, earn: earnR, fund: fundR, earnCodes, fundCodes, hasPair } = useLiveRates();
  const reduce = useReducedMotion();
  const [i, setI] = useState(0);
  const [pair, setPair] = useState<[CurrencyCode, CurrencyCode]>(PAIRS[0]!);
  const [auto, setAuto] = useState(true);
  const [phase, setPhase] = useState<"apart" | "joined">("apart");

  // plays on its own until the visitor picks something
  useEffect(() => {
    if (!auto) return;
    if (reduce) {
      setPhase("joined");
      return;
    }
    setPair(PAIRS[i]!);
    const join = setTimeout(() => setPhase("joined"), 1300);
    const next = setTimeout(() => {
      setPhase("apart");
      setI((x) => (x + 1) % PAIRS.length);
    }, 6200);
    return () => {
      clearTimeout(join);
      clearTimeout(next);
    };
  }, [i, reduce, auto]);

  const pick = (code: CurrencyCode, as?: "yield" | "funding") => {
    setAuto(false);
    const side = as ?? CURRENCIES[code].side;
    const nextPair: [CurrencyCode, CurrencyCode] = side === "yield" ? [code, pair[1]] : [pair[0], code];
    if (nextPair[0] === pair[0] && nextPair[1] === pair[1]) return;
    setPhase("apart");
    setPair(nextPair);
    setTimeout(() => setPhase("joined"), reduce ? 0 : 420);
  };

  const [earn, borrow] = pair;
  const e = earnR[earn];
  const b = fundR[borrow];
  const carry = quickCarry(e.rate, b.rate, 2);
  const live = hasPair(earn, borrow);

  const markers: GlobeMarker[] = useMemo(
    () =>
      (Object.keys(CURRENCIES) as CurrencyCode[]).map((code) => {
        const c = CURRENCIES[code];
        const on = code === earn || code === borrow;
        return {
          id: code.toLowerCase(),
          location: c.location,
          labelSide: code === "TRY" || code === "MXN" ? ("bottom" as const) : ("top" as const),
          priority: on ? 2 : rates[code].live ? 1 : 0,
          size: on ? 0.07 : 0.04,
          color: on ? [0.36, 0.64, 0.96] : [0.55, 0.62, 0.8],
          label: (
            <button
              onClick={() => pick(code)}
              className={`tabular flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-[12px] whitespace-nowrap transition-colors hover:bg-[var(--line)] ${on ? "text-fg" : "text-muted hover:text-fg"}`}
              style={{ textShadow: "0 1px 10px var(--bg), 0 0 3px var(--bg)" }}
              title={`${c.side === "yield" ? "Earn" : "Borrow"} ${c.name}`}
            >
              {code} <span className={on ? "text-accent-ink" : ""}>{((code === earn ? earnR[code] : code === borrow ? fundR[code] : rates[code]).rate * 100).toFixed(1)}%</span>
            </button>
          ),
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [earn, borrow, rates],
  );
  const arcs: GlobeArc[] = useMemo(
    () => [{ id: `${borrow}-${earn}`.toLowerCase(), from: CURRENCIES[borrow].location, to: CURRENCIES[earn].location, drawMs: 1300 }],
    [earn, borrow],
  );
  const mid: [number, number] = [
    (CURRENCIES[earn].location[0] + CURRENCIES[borrow].location[0]) / 2 + 8,
    (CURRENCIES[earn].location[1] + CURRENCIES[borrow].location[1]) / 2,
  ];

  return (
    <section className="relative overflow-hidden">
      {/* light from below the globe */}
      <div className="pointer-events-none absolute inset-0 -z-10" aria-hidden>
        <div className="absolute top-[18%] right-[-10%] h-[70vh] w-[70vh] rounded-full bg-accent opacity-[0.10] blur-[120px] dark:opacity-[0.16]" />
        <div className="hairgrid absolute inset-0 opacity-60 [mask-image:linear-gradient(to_bottom,transparent_0,transparent_90px,black_220px,transparent_85%)]" />
      </div>

      <div className="mx-auto grid max-w-[1320px] items-center gap-6 px-5 pt-28 pb-10 sm:px-6 lg:min-h-[100svh] lg:grid-cols-[1.05fr_1fr] lg:pt-24 lg:pb-16">
        <div className="relative z-10">
          <Lines
            className="display text-[36px] sm:text-[58px] sm:whitespace-nowrap lg:text-[54px] xl:text-[66px]"
            lines={[
              <>
                Earn <RateWord value={e.rate} /> on the <SwapWord word={SHORT[earn]} />,
              </>,
              <span className="text-muted">
                borrow the <SwapWord word={SHORT[borrow]} /> at <RateWord value={b.rate} />.
              </span>,
            ]}
            delay={0.1}
          />
          <motion.p initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.9, ease: EASE, delay: 0.5 }} className="mt-7 max-w-[500px] text-[17px] leading-relaxed text-muted sm:text-[18px]">
            A carry trade in one transaction, on an Avalanche L1 of its own. See what you earn, where you break even and where you get liquidated before you sign.
          </motion.p>
          <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.9, ease: EASE, delay: 0.7 }} className="mt-9 flex flex-wrap items-center gap-3">
            <DiscoverButton label="Open a carry position" to={`/carry?earn=${earn}&borrow=${borrow}`} />
            <Button variant="ghost" size="lg" to="/docs">
              How it works
            </Button>
          </motion.div>
        </div>

        <div>
          {/* globe + blocks */}
          <div className="relative mx-auto aspect-square w-full max-w-[min(640px,calc(100svh-150px))] lg:max-w-[min(100%,calc(100svh-210px))]">
            <Globe
              markers={markers}
              arcs={arcs}
              focus={mid}
              autoRotate={false}
              className="absolute inset-[-4%] sm:inset-0"
              labelClassName="z-10"
              labelsInteractive
            />
            {/* the two blocks, docked at the bottom of the globe */}
            <div className="absolute inset-x-0 bottom-0 z-20 px-1 sm:bottom-[4%] sm:px-6">
              <div className="relative flex items-stretch">
                <motion.div className="min-w-0 flex-1" animate={{ x: phase === "apart" ? -14 : 0, rotate: phase === "apart" ? -2 : 0 }} transition={{ type: "spring", stiffness: 260, damping: 22 }}>
                  <DeckBlock side="earn" codes={earnCodes} code={earn} rates={earnR} onPick={(c) => pick(c, "yield")} />
                </motion.div>
                <motion.div
                  className="relative z-10 -mx-3 grid size-9 shrink-0 place-items-center self-center rounded-full border border-line-2 bg-bg text-[15px]"
                  animate={{ scale: phase === "joined" ? 1 : 0.7, opacity: phase === "joined" ? 1 : 0.4 }}
                  transition={{ type: "spring", stiffness: 300, damping: 20 }}
                >
                  +
                </motion.div>
                <motion.div className="min-w-0 flex-1" animate={{ x: phase === "apart" ? 14 : 0, rotate: phase === "apart" ? 2 : 0 }} transition={{ type: "spring", stiffness: 260, damping: 22 }}>
                  <DeckBlock side="borrow" codes={fundCodes} code={borrow} rates={fundR} onPick={(c) => pick(c, "funding")} />
                </motion.div>
              </div>
              <ResultCard
                pairKey={`${earn}${borrow}`}
                joined={phase === "joined"}
                carry={carry.netCarry}
                safe={yieldCurrencyLoss(carry.breakEven)}
                earn={earn}
                live={live}
              />
            </div>
          </div>

          {/* pick a pair */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.8, ease: EASE, delay: 0.9 }}
            className="mx-auto mt-7 flex max-w-[640px] flex-col items-start gap-3 px-2 sm:flex-row sm:items-center sm:justify-center sm:gap-8"
          >
            <FlagPick label="Earn" codes={earnCodes} value={earn} live={earnR} onPick={(c) => pick(c, "yield")} />
            <FlagPick label="Borrow" codes={fundCodes} value={borrow} live={fundR} onPick={(c) => pick(c, "funding")} />
          </motion.div>
        </div>
      </div>

      {/* a quiet scroll cue: an outline with a dot that keeps falling */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 1.6, duration: 1 }}
        className="absolute bottom-6 left-1/2 hidden h-9 w-[22px] -translate-x-1/2 justify-center rounded-full border border-line-2 pt-1.5 xl:flex"
        aria-hidden
      >
        <motion.span
          className="block size-1 rounded-full bg-[var(--muted)]"
          animate={{ y: [0, 12, 12], opacity: [0, 1, 0] }}
          transition={{ duration: 1.8, repeat: Infinity, ease: [0.65, 0, 0.35, 1], times: [0, 0.6, 1] }}
        />
      </motion.div>
    </section>
  );
}

export function LiveStrip() {
  const { earn, fund, totals } = useLiveRates();
  const items = [
    { label: "Lira rate token yield", v: <Pct value={earn.TRY.rate} digits={1} /> },
    // the euro rate is real: Aave's EURS deposit on Sepolia, bridged to the L1
    earn.EUR.live
      ? { label: "Euro rate from Aave", v: <Pct value={earn.EUR.rate} digits={2} /> }
      : { label: "Borrowed", v: <Num value={totals.borrowed} prefix="$" format={{ notation: "compact", maximumFractionDigits: 2 }} /> },
    { label: "Dollar borrow rate", v: <Pct value={fund.USD.rate} digits={2} /> },
    { label: "Yen borrow rate", v: <Pct value={fund.JPY.rate} digits={2} /> },
    { label: "Supplied to lend", v: <Num value={totals.supplied} prefix="$" format={{ notation: "compact", maximumFractionDigits: 2 }} /> },
  ];
  return (
    <section className="border-y border-line">
      <div className="mx-auto grid max-w-[1320px] grid-cols-2 sm:grid-cols-3 lg:grid-cols-5">
        {items.map((it, k) => (
          <div key={it.label} className={`${k === 4 ? "hidden lg:block " : ""}px-5 py-6 sm:px-6 ${k > 0 ? "border-line lg:border-l" : ""} ${k % 2 === 1 ? "border-l sm:border-l-0" : ""} ${k >= 2 ? "border-t sm:border-t-0" : ""} ${k >= 3 ? "sm:border-t lg:border-t-0" : ""}`}>
            <div className="flex items-center gap-2 text-[12.5px] text-muted">
              {it.label}
            </div>
            <div className="mt-2 text-[26px] tracking-[-0.03em] sm:text-[30px]">{it.v}</div>
          </div>
        ))}
      </div>
    </section>
  );
}
