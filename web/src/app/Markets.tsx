import { ArrowUpRight, CaretRight } from "@phosphor-icons/react";
import { motion } from "motion/react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { Globe, type GlobeMarker } from "@/components/Globe";
import { PageHeader } from "@/components/Shell";
import { Details } from "@/components/charts/Details";
import { EASE, Flag, Pct, Reveal, Segmented, Skeleton, useSpotlight } from "@/components/ui";
import type { Market, TokenCard } from "@/lib/api";
import { quickCarry, unitsPerUsd } from "@/lib/carry";
import { addressUrl } from "@/lib/config";
import { CURRENCIES, type CurrencyCode } from "@/lib/currencies";
import { useLiveRates } from "@/landing/useLiveRates";
import { amount, cx, n, pct, short, usd } from "@/lib/format";
import { useMarkets, useTokens } from "@/lib/queries";

const ALL = Object.keys(CURRENCIES) as CurrencyCode[];

export default function Markets() {
  const markets = useMarkets();
  const tokens = useTokens();
  const [view, setView] = useState<"globe" | "map">("globe");
  const [focus, setFocus] = useState<CurrencyCode>("TRY");
  const live = useLiveRates();
  const rates = new Map(ALL.map((c) => [c, live.rates[c]] as const));

  const markers: GlobeMarker[] = ALL.map((code) => {
    const c = CURRENCIES[code];
    const r = rates.get(code)!;
    const planned = !r.live;
    return {
      id: code.toLowerCase(),
      location: c.location,
      labelSide: code === "TRY" || code === "MXN" ? ("bottom" as const) : ("top" as const),
      priority: code === focus ? 2 : 1,
      size: code === focus ? 0.085 : planned ? 0.035 : 0.055,
      color: planned ? [0.55, 0.6, 0.72] : c.side === "yield" ? [0.24, 0.51, 0.94] : [0.75, 0.85, 1],
      label: (
        <div className={cx("text-[11.5px] whitespace-nowrap", code === focus ? "opacity-100" : "opacity-75")} style={{ textShadow: "0 1px 10px var(--bg), 0 0 3px var(--bg)" }}>
          <span className="font-medium text-fg">{code}</span> <span className="num text-muted">{pct(r.rate, 1)}</span>
        </div>
      ),
    };
  });

  const arcs = useMemo(() => {
    // one arc for every live market, from the currency borrowed to the one earned
    const out: Array<{ id: string; from: [number, number]; to: [number, number] }> = [];
    for (const m of markets.data ?? []) {
      const y = m.collateral.currency as CurrencyCode;
      const f = m.debt.currency as CurrencyCode;
      if (!CURRENCIES[y] || !CURRENCIES[f] || y === f) continue;
      out.push({ id: `${f}-${y}`.toLowerCase(), from: CURRENCIES[f].location, to: CURRENCIES[y].location });
    }
    return out;
  }, [markets.data]);

  return (
    <div>
      <PageHeader
        title="Markets"
        aside={
          <Segmented
            id="mapview"
            value={view}
            onChange={setView}
            options={[
              { value: "globe", label: "Globe" },
              { value: "map", label: "Map" },
            ]}
          />
        }
      >
        Earn one currency's rate, borrow another's.
      </PageHeader>

      <div className="card relative mb-14 grid overflow-hidden lg:grid-cols-[1fr_360px]">
        <div className="relative h-[340px] border-b border-line sm:h-[460px] lg:h-[520px] lg:border-r lg:border-b-0">
          <Globe
            className="absolute inset-0"
            markers={markers}
            arcs={arcs}
            focus={CURRENCIES[focus].location}
            flatten={view === "map" ? 1 : 0}
            autoRotate={false}
            scale={view === "map" ? 1 : 1.05}
          />
        </div>
        <div className="divide-y divide-line">
          {(["yield", "funding"] as const).map((side) => (
            <div key={side} className="p-2">
              <div className="eyebrow px-3 pt-3 pb-2">{side === "yield" ? "Earn" : "Borrow"}</div>
              {(side === "yield" ? live.earnCodes : live.fundCodes).map((code) => {
                const c = CURRENCIES[code];
                const r = side === "yield" ? live.earn[code] : live.fund[code];
                const token = side === "yield" ? (c.yieldToken ?? c.token) : c.token;
                const active = focus === code;
                return (
                  <button
                    key={code}
                    onClick={() => setFocus(code)}
                    className={cx("relative flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors", active ? "" : "hover:bg-[var(--line)]")}
                  >
                    {active && <motion.span layoutId="rate-focus" className="absolute inset-0 rounded-xl bg-accent-soft" transition={{ duration: 0.45, ease: EASE }} />}
                    <Flag code={code} size={26} />
                    <span className="relative min-w-0 flex-1">
                      <span className="block text-[14px]">{c.name}</span>
                      <span className="block text-[12px] text-faint">{r.live ? token : `${token}, planned`}</span>
                    </span>
                    <span className={cx("num relative text-[15px]", !r.live && "text-muted")}>{pct(r.rate, 2)}</span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <section className="mb-16">
        <h2 className="title mb-5 text-[24px]">Markets</h2>
        <MarketsTable markets={markets.data} loading={markets.isLoading} />
      </section>

      <section>
        <h2 className="title mb-5 text-[24px]">Tokens</h2>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {tokens.isLoading && [0, 1, 2].map((i) => <div key={i} className="card-flat h-56 skeleton" />)}
          {tokens.data?.map((t, i) => (
            <Reveal key={t.address} delay={i * 0.05}>
              <TokenCardView t={t} />
            </Reveal>
          ))}
        </div>
        <p className="mt-6 text-[13.5px] text-muted">
          Coming next: {(["BRL", "MXN", "EUR"] as CurrencyCode[]).map((c) => CURRENCIES[c].token).join(", ")}
        </p>
      </section>
    </div>
  );
}

function MarketsTable({ markets, loading }: { markets?: Market[]; loading: boolean }) {
  if (loading)
    return (
      <div className="card-flat space-y-3 p-5">
        {[0, 1].map((i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    );
  if (!markets?.length) return <div className="card-flat p-8 text-center text-muted">No markets yet.</div>;
  return (
    <>
      <div className="card-flat hidden overflow-hidden md:block">
        <div className="grid grid-cols-[1.6fr_repeat(4,1fr)_24px] gap-4 border-b border-line px-5 py-3 text-[12.5px] text-faint">
          <span>Market</span>
          <span className="text-right">Earn</span>
          <span className="text-right">Borrow rate</span>
          <span className="text-right">Net carry 2x</span>
          <span className="text-right">Liquidity</span>
          <span />
        </div>
        {markets.map((m) => (
          <MarketRow key={m.id} m={m} />
        ))}
      </div>
      <div className="grid gap-3 md:hidden">
        {markets.map((m) => (
          <MarketCardMobile key={m.id} m={m} />
        ))}
      </div>
    </>
  );
}

function marketNumbers(m: Market) {
  const earn = n(m.collateralYield ?? 0n);
  const borrow = n(m.borrowRate);
  const carry = quickCarry(earn, borrow, 2).netCarry;
  const liquidityUnits = n(m.totalSupplyAssets - m.totalBorrowAssets);
  const liquidityUsd = liquidityUnits * n(m.priceDebt.price);
  return { earn, borrow, carry, liquidityUnits, liquidityUsd, util: n(m.utilization), lltv: n(m.lltv) };
}

function Pair({ m, size = 26 }: { m: Market; size?: number }) {
  return (
    <span className="flex items-center gap-3">
      <span className="flex -space-x-2">
        <Flag code={m.collateral.currency} size={size} />
        <Flag code={m.debt.currency} size={size} />
      </span>
      <span>
        <span className="block text-[14.5px]">
          {m.collateral.symbol} <span className="text-faint">/</span> {m.debt.symbol === "WUSDC" ? "USDC" : m.debt.symbol}
        </span>
      </span>
    </span>
  );
}

function MarketRow({ m }: { m: Market }) {
  const x = marketNumbers(m);
  const spot = useSpotlight<HTMLAnchorElement>();
  return (
    <Link
      ref={spot.ref}
      onMouseMove={spot.onMouseMove}
      to={`/markets/${m.id}`}
      className="spot group grid grid-cols-[1.6fr_repeat(4,1fr)_24px] items-center gap-4 border-b border-line px-5 py-5 last:border-b-0"
    >
      <Pair m={m} />
      <span className="num text-right text-[14.5px]">{pct(x.earn)}</span>
      <span className="num text-right text-[14.5px]">{pct(x.borrow)}</span>
      <span className="num text-right text-[14.5px] text-accent-ink">{pct(x.carry)}</span>
      <span className="num text-right text-[14.5px]">{usd(x.liquidityUsd, true)}</span>
      <CaretRight size={14} className="text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-fg" />
    </Link>
  );
}

function MarketCardMobile({ m }: { m: Market }) {
  const x = marketNumbers(m);
  return (
    <Link to={`/markets/${m.id}`} className="card-flat block p-4">
      <div className="mb-4 flex items-center justify-between">
        <Pair m={m} size={24} />
        <CaretRight size={14} className="text-faint" />
      </div>
      <div className="grid grid-cols-2 gap-4 text-[12.5px] text-faint">
        <div>
          Earn
          <div className="num mt-0.5 text-[15px] text-fg">{pct(x.earn, 1)}</div>
        </div>
        <div>
          Borrow
          <div className="num mt-0.5 text-[15px] text-fg">{pct(x.borrow, 2)}</div>
        </div>
        <div>
          Carry 2x
          <div className="num mt-0.5 text-[15px] text-accent-ink">{pct(x.carry, 1)}</div>
        </div>
        <div>
          Liquidity
          <div className="num mt-0.5 text-[15px] text-fg">{usd(x.liquidityUsd, true)}</div>
        </div>
      </div>
    </Link>
  );
}

function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between py-2 text-[13px]">
      <span className="text-muted">{k}</span>
      <span className="num text-fg">{children}</span>
    </div>
  );
}

function TokenCardView({ t }: { t: TokenCard }) {
  const unlimited = t.mintCap > 10n ** 36n;
  const used = unlimited || t.mintCap === 0n ? 0 : n(t.minted) / n(t.mintCap);
  const c = CURRENCIES[t.currency as CurrencyCode];
  return (
    <div className="card-flat h-full p-5">
      <div className="mb-3 flex items-center gap-3">
        <Flag code={t.currency} size={30} />
        <div className="min-w-0 flex-1">
          <div className="text-[15px]">{t.symbol}</div>
          <div className="truncate text-[12.5px] text-faint">{c ? `Test stand-in for ${c.token}` : t.name}</div>
        </div>
      </div>
      <div className="divide-y divide-line">
        {t.isFunding ? <Row k="Role">Funding unit</Row> : <Row k="Yield">{t.annualYield !== null ? <Pct value={n(t.annualYield)} /> : "Measuring"}</Row>}
        <Row k="Price">${n(t.price).toFixed(t.currency === "USD" ? 2 : 5)}</Row>
      </div>
      <div className="mt-3">
        <div className="mb-1.5 flex justify-between text-[12.5px] text-faint">
          <span>Minted</span>
          <span className="num">{unlimited ? "No cap" : `${amount(n(t.minted), 0)} of ${amount(n(t.mintCap), 0)}`}</span>
        </div>
        <div className="h-1 overflow-hidden rounded-full bg-[var(--line)]">
          <motion.div className="h-full rounded-full bg-accent" initial={{ width: 0 }} whileInView={{ width: `${Math.max(used * 100, unlimited ? 0 : 1)}%` }} viewport={{ once: true }} transition={{ duration: 1, ease: EASE }} />
        </div>
      </div>
      <Details className="mt-4">
        <div className="divide-y divide-line">
          <Row k="Fund value (NAV)">{n(t.nav).toFixed(4)}</Row>
          <Row k="Exchange rate">{t.currency === "USD" ? "1 USD" : `${amount(unitsPerUsd(t.fx), 2)} ${t.currency} per USD`}</Row>
          <Row k="Issuer">
            <a href={addressUrl(t.issuer)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-accent-ink">
              {short(t.issuer)} <ArrowUpRight size={11} />
            </a>
          </Row>
          <Row k="Access">{t.permissioned ? "Access list" : "Open"}</Row>
        </div>
      </Details>
    </div>
  );
}
