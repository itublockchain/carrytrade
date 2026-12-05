import { ArrowLeft, ArrowUpRight } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { Details } from "@/components/charts/Details";
import { IrmChart } from "@/components/charts/IrmChart";
import { LineChart } from "@/components/charts/LineChart";
import { Button, EASE, Flag, Num, Pct, Segmented, Skeleton } from "@/components/ui";
import type { Market } from "@/lib/api";
import { unitsPerUsd } from "@/lib/carry";
import { addressUrl, deployment } from "@/lib/config";
import { amount, ago, n, pct } from "@/lib/format";
import { useMarket, usePriceHistory, useRates } from "@/lib/queries";

type Tab = "rates" | "risk" | "prices";

function debtSymbol(m: Market) {
  return m.debt.symbol === "WUSDC" ? "USDC" : m.debt.symbol;
}

function feedsFor(m: Market) {
  const fx: Record<string, string> = { TRY: deployment.feedFxTry, JPY: deployment.feedFxJpy };
  return {
    nav: m.collateral.address.toLowerCase() === deployment.liraToken.toLowerCase() ? deployment.feedNavLira : undefined,
    collateralFx: fx[m.collateral.currency],
    debtFx: fx[m.debt.currency],
  };
}

export default function MarketDetail() {
  const { id } = useParams();
  const { data: m, isLoading } = useMarket(id);
  const [tab, setTab] = useState<Tab>("rates");

  if (isLoading)
    return (
      <div className="space-y-6">
        <Skeleton className="h-10 w-72" />
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-20 w-full" />
          ))}
        </div>
      </div>
    );
  if (!m)
    return (
      <div className="py-24 text-center">
        <p className="mb-6 text-muted">No market with this id.</p>
        <Button to="/markets" variant="outline">
          Back to markets
        </Button>
      </div>
    );

  const supplied = n(m.totalSupplyAssets);
  const borrowed = n(m.totalBorrowAssets);
  const priceDebt = n(m.priceDebt.price);
  const sym = debtSymbol(m);
  const offHours = m.priceCollateral.offHours || m.priceDebt.offHours;

  return (
    <div>
      <Link to="/markets" className="mb-6 inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-fg">
        <ArrowLeft size={14} /> Markets
      </Link>

      <div className="mb-10 flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
        <div className="flex items-center gap-4">
          <span className="flex -space-x-3">
            <Flag code={m.collateral.currency} size={48} />
            <Flag code={m.debt.currency} size={48} />
          </span>
          <div>
            <h1 className="title text-[34px] sm:text-[44px]">
              {m.collateral.symbol} <span className="text-faint">/</span> <span className="text-muted">{sym}</span>
            </h1>
            {(m.paused || offHours) && (
              <div className="mt-1 text-[13px] text-warn">{m.paused ? "Paused. Repaying still works." : "Weekend mode. New loans are tighter."}</div>
            )}
          </div>
        </div>
        <div className="flex gap-2">
          <Button to={`/carry?market=${m.id}`}>Open carry</Button>
          <Button to={`/lend?market=${m.id}`} variant="outline">
            Lend {sym}
          </Button>
        </div>
      </div>

      <div className="mb-12 grid grid-cols-2 gap-x-6 gap-y-8 md:grid-cols-4">
        {[
          { k: "Supplied", v: <Num value={supplied * priceDebt} format={{ style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 }} /> },
          { k: "Borrowed", v: <Num value={borrowed * priceDebt} format={{ style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 }} /> },
          { k: "Borrow rate", v: <Pct value={n(m.borrowRate)} /> },
          { k: "Collateral yield", v: m.collateralYield !== null ? <Pct value={n(m.collateralYield)} /> : "Measuring" },
        ].map((t) => (
          <div key={t.k}>
            <div className="mb-2 text-[13px] text-muted">{t.k}</div>
            <div className="text-[30px] leading-none tracking-[-0.03em]">{t.v}</div>
          </div>
        ))}
      </div>

      <div className="mb-6">
        <Segmented
          id="market-tabs"
          value={tab}
          onChange={setTab}
          options={[
            { value: "rates", label: "Rates" },
            { value: "risk", label: "Risk" },
            { value: "prices", label: "Prices" },
          ]}
        />
      </div>

      <AnimatePresence mode="wait" initial={false}>
        <motion.div key={tab} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.35, ease: EASE }}>
          {tab === "rates" && <Rates m={m} />}
          {tab === "risk" && <Risk m={m} />}
          {tab === "prices" && <Prices m={m} />}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

function KV({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 border-b border-line py-3.5 last:border-b-0">
      <div className="text-[14px] text-muted">{k}</div>
      <div className="num shrink-0 text-right text-[14.5px]">{v}</div>
    </div>
  );
}

function Rates({ m }: { m: Market }) {
  const rates = useRates(m.id);
  const points = useMemo(() => (rates.data ?? []).map((r) => ({ x: r.timestamp, y: n(r.rate) * 100 })), [rates.data]);
  const c = m.curve;
  return (
    <div className="space-y-4">
      <div className="card-flat p-5 sm:p-6">
        <LineChart
          points={points}
          step
          formatY={(v) => `${v.toFixed(2)}%`}
          empty={rates.isLoading ? "Loading…" : "No rate history yet."}
          header={(p, hovering) => (
            <div className="mb-4">
              <div className="text-[13px] text-muted">{hovering ? "Borrow rate then" : "Borrow rate"}</div>
              <div className="text-[26px] tracking-[-0.02em]">
                <Num value={p ? p.y : n(m.borrowRate) * 100} format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }} />
                <span className="unit">%</span>
              </div>
            </div>
          )}
        />
      </div>
      <Details label="Rate curve">
        <div className="card-flat p-5 sm:p-6">
          <div className="mb-4 text-[13px] text-muted">
            <Pct value={n(m.utilization)} digits={1} /> of the pool is lent out
          </div>
          <IrmChart base={n(c.base)} slope1={n(c.slope1)} kink={n(c.kink)} slope2={n(c.slope2)} utilization={n(m.utilization)} />
        </div>
      </Details>
    </div>
  );
}

function Risk({ m }: { m: Market }) {
  const ltv = n(m.ltv);
  const lltv = n(m.lltv);
  const capUsed = m.borrowCap === 0n ? 0 : n(m.totalBorrowAssets) / n(m.borrowCap);
  return (
    <div className="card-flat max-w-2xl p-5 sm:p-6">
      <KV k="Borrow up to" v={pct(ltv, 0)} />
      <KV k="Liquidation at" v={pct(lltv, 0)} />
      <KV k="Liquidation bonus" v={pct(n(m.liqBonus), 0)} />
      <div className="pt-4">
        <div className="mb-2 flex items-baseline justify-between text-[14px]">
          <span className="text-muted">Borrow cap used</span>
          <span className="num">{pct(capUsed, 1)}</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-[var(--line)]">
          <div className="h-full rounded-full bg-accent" style={{ width: `${Math.min(100, capUsed * 100)}%` }} />
        </div>
      </div>
      <Details className="mt-5">
        <KV k="Close factor" v={pct(n(m.closeFactor), 0)} />
        <KV k="Weekend haircut" v={`${pct(n(m.weekendHaircut), 0)} off`} />
        <KV k="Protocol fee" v={`${(Number(m.protocolFeeBps) / 100).toFixed(0)}% of interest`} />
        <KV
          k="Rate model"
          v={
            <a href={addressUrl(m.rateModel)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-accent-ink">
              {m.rateModel.slice(0, 8)}… <ArrowUpRight size={11} />
            </a>
          }
        />
        <KV k="Last accrual" v={ago(m.lastAccrual)} />
      </Details>
    </div>
  );
}

function Prices({ m }: { m: Market }) {
  const feeds = feedsFor(m);
  const hist = usePriceHistory(feeds.collateralFx);
  const points = useMemo(() => (hist.data ?? []).map((p) => ({ x: p.timestamp, y: 1 / (n(p.value) || 1) })), [hist.data]);
  return (
    <div className="space-y-4">
      <div className="card-flat p-5 sm:p-6">
        <LineChart
          points={points}
          step
          formatY={(v) => `${v.toFixed(2)} ${m.collateral.currency}`}
          empty={hist.isLoading ? "Loading…" : "No price history"}
          header={(p, hovering) => (
            <div className="mb-4">
              <div className="text-[13px] text-muted">{hovering ? "Then" : `${m.collateral.currency} per USD`}</div>
              <div className="text-[26px] tracking-[-0.02em]">
                <Num value={p?.y ?? unitsPerUsd(m.priceCollateral.fx)} format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }} />{" "}
                <span className="unit text-[16px]">{m.collateral.currency}</span>
              </div>
            </div>
          )}
        />
      </div>
      <Details>
        <div className="card-flat max-w-2xl p-5 sm:p-6">
          <KV k="Fund value" v={`${n(m.priceCollateral.nav).toFixed(6)} ${m.collateral.currency}`} />
          <KV k="Dollar price" v={`$${n(m.priceCollateral.price).toFixed(6)}`} />
          {m.debt.currency !== "USD" && <KV k={`${m.debt.currency} per USD`} v={amount(unitsPerUsd(m.priceDebt.fx), 2)} />}
          <KV k="Source" v={m.priceCollateral.offHours || m.priceDebt.offHours ? <span className="text-warn">Off-hours</span> : "Market hours"} />
        </div>
      </Details>
    </div>
  );
}
