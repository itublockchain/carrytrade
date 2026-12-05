import {
  ArrowRight,
  ArrowUpRight,
  Clock,
  GasPump,
  GithubLogo,
  Lock,
  ShieldCheck,
  Stack,
  Users,
} from "@phosphor-icons/react";
import { motion, useInView, useMotionValueEvent, useReducedMotion, useTransform } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { DiscoverButton } from "@/components/block/DiscoverButton";
import { Globe, type GlobeMarker } from "@/components/Globe";
import { Button, EASE, Flag, Lines, Logo, Num, Pct, Reveal, ThemeToggle, useSpotlight } from "@/components/ui";
import { quickCarry, yieldCurrencyLoss } from "@/lib/carry";
import { EXPLORER_URL } from "@/lib/config";
import { CURRENCIES, type CurrencyCode } from "@/lib/currencies";
import { cx, short, n, usd } from "@/lib/format";
import { useLeaderboard } from "@/lib/queries";

import { Scrub, ScrubWords, usePinProgress } from "./scroll";
import { useLiveRates } from "./useLiveRates";

/* ------------------------------------------------------------------ nav */

export function LandingNav() {
  // Flat and full width at the top of the page; once you scroll it gathers into a
  // floating, blurred bar. Every property moves with the same expo-out curve.
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 24);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  const ease = "duration-700 ease-[cubic-bezier(0.16,1,0.3,1)]";
  return (
    <header className={cx("fixed inset-x-0 z-50 transition-[padding]", ease, scrolled ? "px-3 pt-3 sm:pt-4" : "px-0 pt-0")}>
      <motion.nav
        initial={{ y: -20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: 0.8, ease: EASE }}
        className={cx(
          "mx-auto flex items-center gap-2 border transition-[max-width,height,padding,border-radius,background-color,border-color,box-shadow,backdrop-filter]",
          ease,
          scrolled
            ? "h-14 max-w-[1120px] rounded-2xl border-line bg-bg/70 pr-2 pl-4 shadow-[0_20px_50px_-30px_rgba(0,0,0,0.6)] backdrop-blur-xl"
            : "h-[76px] max-w-[1320px] rounded-none border-transparent bg-transparent px-5 shadow-none backdrop-blur-0 sm:px-6",
        )}
      >
        <Link to="/" className="flex items-center">
          <Logo />
        </Link>
        <div className={cx("hidden items-center gap-1 text-[14px] text-muted transition-[margin] md:flex", ease, scrolled ? "ml-6" : "ml-10")}>
          <a href="#how" className="rounded-lg px-3 py-1.5 hover:text-fg">How it works</a>
          <a href="#map" className="rounded-lg px-3 py-1.5 hover:text-fg">Rate map</a>
          <a href="#safety" className="rounded-lg px-3 py-1.5 hover:text-fg">Safety</a>
          <Link to="/docs" className="rounded-lg px-3 py-1.5 hover:text-fg">Docs</Link>
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <ThemeToggle />
          <DiscoverButton size="sm" label="Launch app" to="/carry" />
        </div>
      </motion.nav>
    </header>
  );
}

/* ------------------------------------------------------------------ the sentence */

export function Sentence() {
  const { rates } = useLiveRates();
  const ref = useRef<HTMLElement>(null);
  const progress = usePinProgress(ref);
  const reduce = useReducedMotion();
  const [lev, setLev] = useState(1);
  const [touched, setTouched] = useState(false);
  // the leverage walks up with the scroll until you take the slider yourself
  useMotionValueEvent(progress, "change", (v) => {
    if (touched) return;
    // continuous, so the thumb glides instead of stepping
    setLev(1 + 1.5 * Math.max(0, Math.min(1, (v - 0.45) / 0.4)));
  });
  const c = quickCarry(rates.TRY.rate, rates.USD.rate, lev);
  const liq = c.liqDistance(0.72);
  const controls = useTransform(progress, [0.3, 0.45], [0, 1]);
  const controlsY = useTransform(progress, [0.3, 0.45], [30, 0]);
  return (
    <section ref={ref} className="relative" style={{ height: reduce ? "auto" : "240vh" }}>
      <div className={cx("top-0 flex h-[100svh] items-center overflow-hidden", !reduce && "sticky")}>
        <div className="mx-auto w-full max-w-[1320px] px-5 py-20 sm:px-6">
          <p className="display max-w-[1150px] text-[38px] sm:text-[64px] lg:text-[80px]">
            <ScrubWords text="You are in profit unless the lira loses more than" progress={progress} from={0.02} to={0.32} />
            <motion.span style={{ opacity: useTransform(progress, [0.3, 0.36], [0.16, 1]) }} className="inline-block whitespace-nowrap text-accent">
              <span className="tabular inline-block min-w-[2.6ch]">{Math.round(yieldCurrencyLoss(c.breakEven) * 100)}%</span>
            </motion.span>{" "}
            <ScrubWords text="a year against the dollar." progress={progress} from={0.34} to={0.42} />
          </p>
          <motion.div style={reduce ? undefined : { opacity: controls, y: controlsY }} className="mt-12 grid max-w-[980px] items-end gap-8 sm:grid-cols-[1fr_auto]">
            <div>
              <div className="mb-2 flex items-baseline justify-between text-[13px] text-muted">
                <span>Leverage</span>
                <span className="num text-[18px] text-fg">{lev.toFixed(1)}x</span>
              </div>
              <input
                type="range"
                min={1}
                max={2.9}
                step={0.01}
                value={lev}
                onChange={(e) => {
                  setTouched(true);
                  setLev(Number(e.target.value));
                }}
                className="slider"
                style={{ ["--fill" as string]: `${((lev - 1) / 1.9) * 100}%` }}
                aria-label="Leverage"
              />
            </div>
            <div className="flex gap-8 sm:gap-10">
              <div>
                <div className="text-[12.5px] text-muted">Net carry</div>
                <div className="num text-[28px] tracking-[-0.03em]">
                  {(c.netCarry * 100).toFixed(1)}
                  <span className="unit">%</span>
                </div>
              </div>
              <div>
                <div className="text-[12.5px] text-muted">Liquidation after</div>
                {liq >= 1 ? (
                  <div className="text-[28px] text-muted">none</div>
                ) : (
                  <div className="num text-[28px] tracking-[-0.03em]">
                    {(liq * 100).toFixed(1)}
                    <span className="unit">%</span>
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ rate map + pair matrix */

const MAP_CENTER: [number, number] = [20, 10];

function useNarrow() {
  const q = "(max-width: 767px)";
  const [narrow, setNarrow] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setNarrow(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return narrow;
}

const LIVE_ARCS: Array<[CurrencyCode, CurrencyCode]> = [
  ["TRY", "USD"],
  ["TRY", "JPY"],
  ["EUR", "USD"],
  ["EUR", "JPY"],
  ["BRL", "JPY"],
  ["MXN", "USD"],
];

export function RateMap() {
  const { rates, earn, fund, earnCodes, fundCodes, hasPair } = useLiveRates();
  const [hover, setHover] = useState<[CurrencyCode, CurrencyCode] | null>(null);
  const pin = useRef<HTMLDivElement>(null);
  const progress = usePinProgress(pin);
  const reduce = useReducedMotion();
  const [p, setP] = useState(reduce ? 1 : 0);
  useMotionValueEvent(progress, "change", (v) => !reduce && setP(v));
  // the globe unrolls into a map, then the pairs draw in one by one
  // a 2:1 map is a thin strip on a phone, so phones keep the globe and only draw the arcs
  const narrow = useNarrow();
  const flatten = narrow ? 0 : Math.max(0, Math.min(1, (p - 0.12) / 0.38));
  const shownArcs = Math.floor(Math.max(0, (p - (narrow ? 0.15 : 0.52)) / (narrow ? 0.12 : 0.07)));
  const globeScale = narrow ? 1 : 1 + 0.25 * (1 - Math.min(1, p / 0.5));
  const markers: GlobeMarker[] = (Object.keys(CURRENCIES) as CurrencyCode[]).map((code) => {
    const on = hover ? hover.includes(code) : CURRENCIES[code].status === "live";
    return {
      id: `m-${code.toLowerCase()}`,
      location: CURRENCIES[code].location,
          labelSide: code === "TRY" || code === "MXN" ? ("bottom" as const) : ("top" as const),
          priority: on ? 2 : CURRENCIES[code].status === "live" ? 1 : 0,
      size: on ? 0.06 : 0.035,
      color: on ? [0.36, 0.64, 0.96] : [0.5, 0.56, 0.72],
      label: (
        <span className={cx("flex items-center gap-1.5 text-[12px] whitespace-nowrap", on ? "text-fg" : "text-muted")} style={{ textShadow: "0 1px 8px var(--bg), 0 0 2px var(--bg)" }}>
          {CURRENCIES[code].city} <span className={cx("tabular", on && "text-accent-ink")}>{(rates[code].rate * 100).toFixed(1)}%</span>
        </span>
      ),
    };
  });
  const arcs = hover
    ? [{ id: `x-${hover[1]}-${hover[0]}`.toLowerCase(), from: CURRENCIES[hover[1]].location, to: CURRENCIES[hover[0]].location, drawMs: 900 }]
    : LIVE_ARCS.slice(0, shownArcs).map(([y, f]) => ({ id: `p-${f}-${y}`.toLowerCase(), from: CURRENCIES[f].location, to: CURRENCIES[y].location, drawMs: 900 }));

  return (
    <section id="map" className="border-t border-line">
      <div className="mx-auto max-w-[1320px] px-5 pt-24 sm:px-6 sm:pt-32">
        <div className="grid gap-10 lg:grid-cols-[1fr_1fr] lg:items-end">
          <Lines className="title text-[36px] sm:text-[56px]" lines={["Every rate token meets", <span className="text-muted">every funding currency.</span>]} />
          <Scrub className="max-w-[520px] text-[16px] leading-relaxed text-muted lg:justify-self-end">
            Each new rate token is paired at once with every funding currency on the chain. Three yields and three funding currencies make nine carry pairs, each one its own isolated market. Today the lira rate is live against the dollar and the yen.
          </Scrub>
        </div>
      </div>

      <div ref={pin} className="relative" style={{ height: reduce ? "auto" : narrow ? "200vh" : "300vh" }}>
        <div className={cx("top-0 flex h-[100svh] items-center overflow-hidden", !reduce && "sticky")}>
          <div className="relative mx-auto w-full px-2 sm:px-4">
            <Globe
              markers={markers}
              arcs={arcs}
              flatten={reduce && !narrow ? 1 : flatten}
              focus={narrow ? MAP_CENTER : flatten > 0.04 ? MAP_CENTER : undefined}
              autoRotate={!narrow && flatten < 0.05}
              className={
                narrow
                  ? "mx-auto aspect-square w-full max-w-[520px]"
                  : // as wide as the screen allows while the whole 2:1 map still fits the height
                    "mx-auto aspect-[2/1] w-[min(100%,calc((100svh-40px)*2))] [mask-image:radial-gradient(ellipse_at_center,black_62%,transparent_82%)]"
              }
              scale={globeScale}
            />
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-[1320px] px-5 pb-28 sm:px-6 sm:pb-36">
        <Scrub>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] border-separate border-spacing-0 text-[14px]">
              <thead>
                <tr>
                  <th className="pb-4 text-left text-[12.5px] font-normal text-muted">Net carry at 2x</th>
                  {fundCodes.map((f) => (
                    <th key={f} className="pb-4 text-left font-normal">
                      <div className="flex items-center gap-2.5">
                        <Flag code={f} size={22} />
                        <div>
                          <div className="text-[13.5px]">Borrow {CURRENCIES[f].token}</div>
                          <div className="num text-[12px] text-muted">{(fund[f].rate * 100).toFixed(2)}%</div>
                        </div>
                      </div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {earnCodes.map((y) => (
                  <tr key={y}>
                    <td className="border-t border-line py-4 pr-4">
                      <div className="flex items-center gap-2.5">
                        <Flag code={y} size={22} />
                        <div>
                          <div className="text-[13.5px]">Earn {CURRENCIES[y].yieldToken ?? CURRENCIES[y].token}</div>
                          <div className="num text-[12px] text-muted">{(earn[y].rate * 100).toFixed(earn[y].rate < 0.1 ? 2 : 1)}%</div>
                        </div>
                      </div>
                    </td>
                    {fundCodes.map((f) => {
                      // earning and borrowing the same currency is no carry trade
                      if (y === f) return <td key={f} className="border-t border-line py-2 pr-2 text-center text-faint">·</td>;
                      const live = hasPair(y, f);
                      const c = quickCarry(earn[y].rate, fund[f].rate, 2);
                      return (
                        <td key={f} className="border-t border-line py-2 pr-2">
                          <Link
                            to={live ? `/carry?earn=${y}&borrow=${f}` : "/markets"}
                            onMouseEnter={() => setHover([y, f])}
                            onMouseLeave={() => setHover(null)}
                            className={cx(
                              "group flex items-center justify-between rounded-xl px-3.5 py-3 transition-colors",
                              live ? "bg-accent-soft hover:bg-[color-mix(in_srgb,var(--accent)_18%,transparent)]" : "hover:bg-[var(--line)]",
                            )}
                          >
                            <span className={cx("num text-[20px] tracking-[-0.03em]", !live && "text-muted")}>{(c.netCarry * 100).toFixed(1)}%</span>
                            <span className={cx("text-[12px]", live ? "text-accent-ink" : "text-faint")}>{live ? "Live" : "Planned"}</span>
                          </Link>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-4 text-[12.5px] text-faint">Live pairs read their rates from the L1. The lira token is a test token; waEURS is Aave's EURS deposit on Sepolia, bridged in. Planned pairs use the plan's reference rates.</p>
        </Scrub>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ three layers */

function LayerCard({ n: num, title, body, status, children, className }: { n: string; title: string; body: string; status: string; children?: React.ReactNode; className?: string }) {
  const spot = useSpotlight<HTMLDivElement>();
  return (
    <div ref={spot.ref} onMouseMove={spot.onMouseMove} className={cx("spot card flex flex-col overflow-hidden p-6 sm:p-7", className)}>
      <div className="flex items-baseline justify-between">
        <span className="num text-[12px] text-faint">{num}</span>
        <span className="text-[12px] text-muted">{status}</span>
      </div>
      <h3 className="mt-6 text-[22px] tracking-[-0.025em]">{title}</h3>
      <p className="mt-2 text-[14.5px] leading-relaxed text-muted">{body}</p>
      <div className="mt-auto pt-8">{children}</div>
    </div>
  );
}

export function Layers() {
  const { rates } = useLiveRates();
  const basket = [
    { code: "TRY" as const, w: 40 },
    { code: "BRL" as const, w: 35 },
    { code: "MXN" as const, w: 25 },
  ];
  return (
    <section className="border-t border-line">
      <div className="mx-auto max-w-[1320px] px-5 py-24 sm:px-6 sm:py-32">
        <div className="mb-14 grid gap-6 lg:grid-cols-2 lg:items-end">
          <Lines className="title text-[36px] sm:text-[56px]" lines={["Three layers.", <span className="text-muted">You see the top two.</span>]} />
          <Scrub className="max-w-[500px] text-[16px] leading-relaxed text-muted lg:justify-self-end">
            Build your own position block by block, or hold one token that does it for you. Both run on the same markets.
          </Scrub>
        </div>
        <div className="grid gap-4 md:grid-cols-6">
          <Scrub className="md:col-span-2">
            <LayerCard n="01" title="Token cards" status="Live" body="Every rate token arrives with an identity card: issuer, currency, fund value, exchange rate feed, mint limit and access rule.">
              <div className="rounded-2xl border border-line bg-bg-2 p-4 text-[12.5px]">
                <div className="flex items-center gap-2.5">
                  <Flag code="TRY" size={26} />
                  <div>
                    <div className="text-[14px]">mTRY</div>
                    <div className="text-faint">Lira rate token, test</div>
                  </div>
                </div>
                <dl className="num mt-4 grid grid-cols-2 gap-y-2 text-muted">
                  <dt>Fund value</dt>
                  <dd className="text-right text-fg">1.2003 TRY</dd>
                  <dt>Yield</dt>
                  <dd className="text-right text-fg">{(rates.TRY.rate * 100).toFixed(1)}%</dd>
                  <dt>Mint limit used</dt>
                  <dd className="text-right text-fg">10%</dd>
                </dl>
              </div>
            </LayerCard>
          </Scrub>
          <Scrub className="md:col-span-4" delay={0.06}>
            <LayerCard n="02" title="Cross-currency money market" status="Live" body="Put a rate token up as collateral and borrow another currency against it. Every collateral and loan pair is its own isolated market with its own risk settings.">
              <div className="grid grid-cols-2 gap-3 text-[13px] sm:grid-cols-4">
                {[
                  ["Loan to value", "65%"],
                  ["Liquidation at", "72%"],
                  ["Liquidation bonus", "8%"],
                  ["Max in one go", "50%"],
                ].map(([k, v]) => (
                  <div key={k} className="rounded-xl border border-line bg-bg-2 px-3.5 py-3">
                    <div className="text-faint">{k}</div>
                    <div className="num mt-1 text-[20px] tracking-[-0.02em]">{v}</div>
                  </div>
                ))}
              </div>
            </LayerCard>
          </Scrub>
          <Scrub className="md:col-span-4" delay={0.04}>
            <LayerCard n="03" title="Carry Index" status="Written and tested, not deployed" body="One token that holds a basket of high-rate currencies. A curator sets the weights and rebalances every month. Put in dollars, hold the world's rate basket.">
              <div>
                <div className="flex h-3 overflow-hidden rounded-full">
                  {basket.map((b, i) => (
                    <motion.div key={b.code} initial={{ width: 0 }} whileInView={{ width: `${b.w}%` }} viewport={{ once: true }} transition={{ duration: 1.1, ease: EASE, delay: 0.2 + i * 0.12 }} style={{ background: ["var(--accent)", "#79aaf2", "#c2d8f7"][i] }} />
                  ))}
                </div>
                <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-[13px]">
                  {basket.map((b, i) => (
                    <span key={b.code} className="inline-flex items-center gap-2 text-muted">
                      <span className="h-[3px] w-3 rounded-sm" style={{ background: ["var(--accent)", "#79aaf2", "#c2d8f7"][i] }} />
                      {CURRENCIES[b.code].name} <span className="num text-fg">{b.w}%</span>
                    </span>
                  ))}
                  <span className="num ml-auto text-fg">20.4% basket yield</span>
                </div>
              </div>
            </LayerCard>
          </Scrub>
          <Scrub className="md:col-span-2" delay={0.08}>
            <LayerCard n="04" title="Carry League" status="Live on testnet" body="A weekly race with play money. The highest net carry wins, and the table shows which rate each winner earned and which currency they borrowed.">
              <LeagueMini />
            </LayerCard>
          </Scrub>
        </div>
      </div>
    </section>
  );
}

function LeagueMini() {
  const lb = useLeaderboard(0);
  const rows = (lb.data ?? []).slice(0, 3);
  if (!rows.length) return <div className="text-[13px] text-faint">The table fills as people open positions.</div>;
  return (
    <ul className="space-y-2 text-[13px]">
      {rows.map((r) => (
        <li key={r.account} className="flex items-center gap-3">
          <span className="num w-4 text-faint">{r.rank}</span>
          <span className="num">{short(r.account)}</span>
          <span className={cx("num ml-auto", r.profit >= 0n ? "text-pos" : "text-neg")}>{usd(n(r.profit))}</span>
        </li>
      ))}
      <li>
        <Link to="/league" className="link-u text-[12.5px] text-muted">
          Full table
        </Link>
      </li>
    </ul>
  );
}

/* ------------------------------------------------------------------ safety */

const WATERFALL = [
  { k: "Liquidation", who: "The position's own collateral", w: 100 },
  { k: "Insurance fund", who: "A fifth of protocol revenue", w: 72 },
  { k: "Issuer bond", who: "If the issuer caused the gap", w: 48 },
  { k: "That market only", who: "Its lenders, pro rata. Never another market", w: 26 },
];

export function Safety() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: "-20%" });
  return (
    <section id="safety" className="border-t border-line">
      <div className="mx-auto max-w-[1320px] px-5 py-24 sm:px-6 sm:py-32">
        <Lines className="title max-w-[900px] text-[36px] sm:text-[56px]" lines={["Risk you can read", <span className="text-muted">as numbers, not promises.</span>]} />
        <div className="mt-14 grid gap-10 lg:grid-cols-[1fr_1.1fr] lg:gap-16">
          <div className="grid gap-px overflow-hidden rounded-[20px] border border-line bg-[var(--line)] sm:grid-cols-2">
            {[
              { icon: Stack, t: "Everything isolated", b: "A loss in the lira market cannot reach the peso market. Each pair has its own lenders." },
              { icon: Clock, t: "Every price has an age", b: "FX goes stale after 10 minutes in market hours, fund value after 36 hours. No new loans on a stale price." },
              { icon: Lock, t: "Every token has a limit", b: "Mint caps and daily inflow caps bound what a broken bridge or issuer could ever put on chain." },
              { icon: ShieldCheck, t: "Exits never pause", b: "Repaying, adding collateral, withdrawing and liquidating stay open even when a market is paused." },
            ].map((x) => (
              <Scrub key={x.t} className="bg-surface p-6">
                <x.icon size={22} className="text-accent-ink" />
                <div className="mt-4 text-[16px] tracking-[-0.015em]">{x.t}</div>
                <p className="mt-1.5 text-[14px] leading-relaxed text-muted">{x.b}</p>
              </Scrub>
            ))}
          </div>
          <div ref={ref}>
            <ol className="space-y-3">
              {WATERFALL.map((w, i) => (
                <li key={w.k} className="relative">
                  <motion.div
                    className="absolute inset-y-0 left-0 rounded-2xl bg-accent-soft"
                    initial={{ width: 0 }}
                    animate={inView ? { width: `${w.w}%` } : undefined}
                    transition={{ duration: 1.1, ease: EASE, delay: 0.15 + i * 0.15 }}
                  />
                  <div className="relative flex items-baseline gap-4 rounded-2xl border border-line px-5 py-4">
                    <span className="num text-[12px] text-faint">{i + 1}</span>
                    <div>
                      <div className="text-[16px] tracking-[-0.015em]">{w.k}</div>
                      <div className="text-[13.5px] text-muted">{w.who}</div>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
            <p className="mt-5 text-[13px] leading-relaxed text-faint">Steps 2 and 3 are written and tested in GuaranteeVault and are not deployed on the test L1 yet. The contracts have not been audited.</p>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ why an L1 */

export function WhyL1() {
  return (
    <section className="border-t border-line">
      <div className="mx-auto grid max-w-[1320px] gap-12 px-5 py-24 sm:px-6 sm:py-32 lg:grid-cols-[1fr_1.4fr]">
        <div>
          <Lines className="title text-[36px] sm:text-[52px]" lines={["Its own chain,", <span className="text-muted">for three reasons.</span>]} />
          <Scrub className="mt-6 max-w-[420px] text-[15.5px] leading-relaxed text-muted">
            Carrywall is an Avalanche L1. Chain ID 818718 on Fuji, gas paid in USDC.
            <a href={EXPLORER_URL} target="_blank" rel="noreferrer" className="link-u mt-4 flex w-fit items-center gap-1 text-fg">
              Open the explorer <ArrowUpRight size={14} />
            </a>
          </Scrub>
        </div>
        <div className="divide-y divide-[var(--line)] border-y border-line">
          {[
            { icon: GasPump, t: "Gas in USDC", b: "The money you trade with pays for the transaction. Nobody has to buy a gas token first." },
            { icon: Lock, t: "Allow-listed deployment", b: "Only approved contracts run. A permissioned token cannot be wrapped by an unknown contract to slip past its issuer's rules." },
            { icon: Users, t: "Issuers as validators", b: "The plan: the parties that mint the rate tokens also validate the chain and bond collateral behind what they mint. Not live yet." },
          ].map((x, i) => (
            <Scrub key={x.t} delay={i * 0.05} className="grid grid-cols-[40px_1fr] gap-4 py-7 sm:grid-cols-[56px_220px_1fr]">
              <x.icon size={24} className="text-accent-ink" />
              <div className="text-[18px] tracking-[-0.02em]">{x.t}</div>
              <p className="col-start-2 text-[14.5px] leading-relaxed text-muted sm:col-start-3">{x.b}</p>
            </Scrub>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ final cta + footer */

export function FinalCta() {
  return (
    <section className="relative overflow-hidden border-t border-line">
      <div className="pointer-events-none absolute inset-0" aria-hidden>
        <div className="absolute -bottom-1/2 left-1/2 h-[120%] w-[120%] -translate-x-1/2 rounded-[50%] bg-accent opacity-[0.16] blur-[100px]" />
      </div>
      <div className="relative mx-auto max-w-[1320px] px-5 pt-32 pb-10 text-left sm:px-6 sm:pt-44 sm:pb-16">
        <Lines className="display text-[44px] sm:text-[80px]" lines={["Pick a rate.", "Pick a funding.", <span className="text-accent">Sign once.</span>]} />
        <Reveal delay={0.2} className="mt-10 flex flex-wrap items-center gap-4">
          <DiscoverButton label="Open the carry builder" to="/carry" />
          <Button variant="ghost" size="lg" to="/markets">
            Explore markets <ArrowRight size={16} />
          </Button>
        </Reveal>
      </div>
    </section>
  );
}

export function Footer() {
  return (
    <footer className="border-t border-line">
      <div className="mx-auto grid max-w-[1320px] gap-10 px-5 py-14 sm:px-6 md:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div>
          <Logo />
          <p className="mt-4 max-w-[320px] text-[13.5px] leading-relaxed text-muted">A carry trade exchange on its own Avalanche L1. Built at the DeFi Hackathon by 4Vision × Team1 Türkiye.</p>
        </div>
        {[
          { h: "Product", l: [["Carry builder", "/carry"], ["Markets", "/markets"], ["Positions", "/positions"], ["Lend", "/lend"], ["League", "/league"]] },
          { h: "Learn", l: [["Introduction", "/docs"], ["How carry works", "/docs/getting-started/how-carry-works"], ["Risks", "/docs/protocol/security"], ["API", "/docs/developers/api"]] },
          { h: "Chain", l: [["Explorer", EXPLORER_URL], ["Bridge status", "/bridge"], ["Carry Index", "/index"]] },
        ].map((c) => (
          <div key={c.h}>
            <div className="eyebrow mb-4">{c.h}</div>
            <ul className="space-y-2.5 text-[14px]">
              {c.l.map(([label, to]) => (
                <li key={label}>
                  {to!.startsWith("http") ? (
                    <a href={to} target="_blank" rel="noreferrer" className="link-u text-muted hover:text-fg">
                      {label}
                    </a>
                  ) : (
                    <Link to={to!} className="link-u text-muted hover:text-fg">
                      {label}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <div className="mx-auto flex max-w-[1320px] flex-col gap-3 border-t border-line px-5 py-6 text-[12.5px] text-faint sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <span>Test network. Rate tokens, prices and liquidity are test values. Not audited. Not financial advice.</span>
        <a href="https://github.com/itublockchain/carrytrade" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 hover:text-fg">
          <GithubLogo size={15} /> Source
        </a>
      </div>
    </footer>
  );
}
