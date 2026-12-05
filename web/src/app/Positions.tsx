import { ArrowUpRight, Coins } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import { useWalletClient } from "wagmi";

import { PageHeader } from "@/components/Shell";
import { Details } from "@/components/charts/Details";
import { Button, EASE, Flag, HealthMeter, Num, Reveal, Segmented, Skeleton, useToast } from "@/components/ui";
import { ConnectButton } from "@/components/Wallet";
import type { ChainEvent, Position } from "@/lib/api";
import { liqFxRate, quickCarry, unitsPerUsd } from "@/lib/carry";
import { txUrl } from "@/lib/config";
import { CURRENCIES, type CurrencyCode } from "@/lib/currencies";
import { ago, amount, cx, health, healthTone, n, pct, usd } from "@/lib/format";
import { qk, useAccount, useHistory, usePositions, refreshAfterWrite } from "@/lib/queries";
import { closePosition, explain } from "@/lib/tx";

const YEAR = 365 * 24 * 3600;

const EVENT_NAMES: Record<string, string> = {
  PositionOpened: "Opened carry position",
  PositionClosed: "Closed carry position",
  Supply: "Supplied to a pool",
  Withdraw: "Withdrew from a pool",
  Borrow: "Borrowed",
  Repay: "Repaid",
  SupplyCollateral: "Added collateral",
  WithdrawCollateral: "Removed collateral",
  Liquidate: "Liquidated",
  BadDebt: "Bad debt written off",
  OperatorSet: "Approved the router",
};

function currencyWord(code: string) {
  const name = CURRENCIES[code as CurrencyCode]?.name ?? code;
  return name.split(" ").pop()!.toLowerCase();
}

function debtSym(p: Position) {
  return p.market.debt.symbol === "WUSDC" ? "USDC" : p.market.debt.symbol;
}

export default function Positions() {
  const { address, isConnected } = useAccount();
  const positions = usePositions(address);
  const history = useHistory(address);

  if (!isConnected || !address) {
    return (
      <div>
        <PageHeader title="Positions" />
        <div className="card grid place-items-center px-6 py-20 text-center">
          <p className="mb-8 text-[18px]">Connect a wallet to see your positions.</p>
          <ConnectButton size="md" />
        </div>
      </div>
    );
  }

  const carry = positions.data?.filter((p) => p.collateral > 0n || p.borrowShares > 0n) ?? [];
  const lending = positions.data?.filter((p) => p.supplyAssets > 0n) ?? [];

  return (
    <div>
      <PageHeader title="Positions" aside={carry.length + lending.length > 0 ? <Button to="/carry">Open a position</Button> : undefined} />

      {positions.isLoading && <Skeleton className="h-72 w-full rounded-2xl" />}

      {!positions.isLoading && carry.length === 0 && lending.length === 0 && (
        <div className="card grid place-items-center px-6 py-20 text-center">
          <p className="mb-8 text-[18px]">No open positions.</p>
          <Button to="/carry">Build a carry trade</Button>
        </div>
      )}

      <div className="space-y-6">
        {carry.map((p, i) => (
          <Reveal key={p.marketId} delay={i * 0.06}>
            <CarryCard p={p} events={history.data ?? []} />
          </Reveal>
        ))}
      </div>

      {lending.length > 0 && (
        <section className="mt-14">
          <h2 className="title mb-5 text-[24px]">Lending</h2>
          <div className="card-flat divide-y divide-line">
            {lending.map((p) => (
              <div key={p.marketId} className="flex flex-wrap items-center gap-4 px-5 py-4">
                <Coins size={20} className="text-muted" />
                <div className="min-w-0 flex-1">
                  <div className="text-[14.5px]">
                    {debtSym(p)} pool
                  </div>
                  <div className="text-[12.5px] text-faint">{pct(n(p.market.supplyRate))} a year</div>
                </div>
                <div className="num text-right text-[15px]">
                  {amount(n(p.supplyAssets), 4)} <span className="unit">{debtSym(p)}</span>
                </div>
                <Button size="sm" variant="outline" to={`/lend?market=${p.marketId}`}>
                  Manage
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="mt-14">
        <h2 className="title mb-5 text-[24px]">History</h2>
        <HistoryTable events={history.data} loading={history.isLoading} />
      </section>
    </div>
  );
}

function CarryCard({ p, events }: { p: Position; events: ChainEvent[] }) {
  const m = p.market;
  const cv = n(p.collateralValue);
  const dv = n(p.debtValue);
  const equity = cv - dv;
  const leverage = equity > 0 ? cv / equity : 0;
  const hf = health(p.healthFactor);
  const tone = healthTone(hf);
  const yieldRate = n(m.collateralYield ?? 0n);
  const borrowRate = n(m.borrowRate);
  const lltv = n(m.lltv);
  const q = quickCarry(yieldRate, borrowRate, Math.max(1, leverage));
  // breakEven is how far the funding currency may rise; as a fall of the yield currency:
  const yieldCurrencyFall = q.breakEven > 0 ? q.breakEven / (1 + q.breakEven) : 0;
  const distance = p.borrowShares === 0n ? 1 : Math.max(0, 1 - 1 / hf);
  const fxNow = unitsPerUsd(m.priceCollateral.fx);
  const fxLiq = liqFxRate(fxNow, distance);

  // earnings split, estimated from the opening event
  const split = useMemo(() => {
    const opened = events.find((e) => e.name === "PositionOpened" && e.marketId?.toLowerCase() === p.marketId.toLowerCase());
    if (!opened) return null;
    const closedAfter = events.some((e) => e.name === "PositionClosed" && e.marketId?.toLowerCase() === p.marketId.toLowerCase() && e.block > opened.block);
    const equityAtOpen = n(BigInt(opened.args.equity ?? "0"));
    const elapsed = Math.max(0, Date.now() / 1000 - opened.timestamp);
    const total = equity - equityAtOpen;
    const fromInterest = equityAtOpen * q.netCarry * (elapsed / YEAR);
    return { equityAtOpen, total, fromInterest, fromFx: total - fromInterest, since: opened.timestamp, partial: closedAfter };
  }, [events, p.marketId, equity, q.netCarry]);

  const yieldWord = currencyWord(m.collateral.currency);
  const fundWord = currencyWord(m.debt.currency);

  const [closing, setClosing] = useState(false);

  return (
    <div className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-4 px-5 pt-5 sm:px-7 sm:pt-6">
        <span className="flex -space-x-2">
          <Flag code={m.collateral.currency} size={30} />
          <Flag code={m.debt.currency} size={30} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[16px]">
            Earn {yieldWord}, borrow {fundWord}
          </div>
          <div className="num text-[12.5px] text-faint">{leverage.toFixed(1)}x</div>
        </div>
        {tone !== "pos" && <span className={cx("text-[13px]", tone === "neg" ? "text-neg" : "text-warn")}>{p.liquidatable ? "Can be liquidated" : "Close to liquidation"}</span>}
      </div>

      <div className="grid gap-8 px-5 py-6 sm:px-7 sm:py-7 md:grid-cols-[1fr_1fr_1.2fr]">
        <div>
          <div className="mb-2 text-[13px] text-muted">Equity</div>
          <div className="text-[30px] leading-none tracking-[-0.03em]">
            <Num value={equity} format={{ style: "currency", currency: "USD" }} />
          </div>
        </div>
        <div>
          <div className="mb-2 text-[13px] text-muted">Net carry</div>
          <div className="text-[30px] leading-none tracking-[-0.03em] text-accent-ink">
            <Num value={q.netCarry * 100} suffix="%" format={{ maximumFractionDigits: 1, minimumFractionDigits: 1 }} />
          </div>
        </div>
        <div>
          <div className="mb-2 text-[13px] text-muted">Health factor</div>
          <div className={cx("text-[30px] leading-none tracking-[-0.03em]", tone === "neg" ? "text-neg" : tone === "warn" ? "text-warn" : "text-fg")}>
            {Number.isFinite(hf) ? <Num value={hf} format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }} /> : <span className="num">∞</span>}
          </div>
          <HealthMeter value={hf} className="mt-4" />
        </div>
      </div>

      <div className="border-t border-line px-5 py-5 sm:px-7">
        <p className="max-w-2xl text-[17px] leading-snug tracking-[-0.01em] sm:text-[19px]">
          {p.borrowShares === 0n ? (
            <>No debt, so no liquidation.</>
          ) : yieldCurrencyFall > 0 ? (
            <>
              You are in profit unless the {yieldWord} loses more than <span className="num text-accent-ink">{pct(yieldCurrencyFall, 1)}</span> a year against the {fundWord}.
            </>
          ) : (
            <>At today's rates this position earns nothing even if the exchange rate stays flat.</>
          )}
        </p>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-4">
          <Details>
            <div className="grid max-w-2xl gap-x-10 sm:grid-cols-2">
              <div className="divide-y divide-line text-[13.5px]">
                <DRow k="Collateral" v={`${usd(cv)}`} />
                <DRow k="Debt" v={`${amount(n(p.debt), 2)} ${debtSym(p)}`} />
                <DRow k="Earned / paid" v={`${pct(yieldRate, 1)} / ${pct(borrowRate, 2)}`} />
                {split && <DRow k={`Since opening, ${ago(split.since)}`} v={`${split.total >= 0 ? "+" : ""}${usd(split.total)}`} tone={split.total < 0 ? "neg" : undefined} />}
              </div>
              <div className="divide-y divide-line text-[13.5px]">
                {split && <DRow k="From interest (est.)" v={`${split.fromInterest >= 0 ? "+" : ""}${usd(split.fromInterest)}`} />}
                {split && <DRow k="From FX and fees (est.)" v={`${split.fromFx >= 0 ? "+" : ""}${usd(split.fromFx)}`} tone={split.fromFx < 0 ? "neg" : undefined} />}
                <DRow k="Liquidation if collateral falls" v={p.borrowShares === 0n ? "Never" : pct(distance, 1)} />
                <DRow k={`Liquidation at ${m.collateral.currency} per USD`} v={Number.isFinite(fxLiq) ? amount(fxLiq, 2) : "None"} />
                <DRow k="Liquidation threshold" v={pct(lltv, 0)} />
              </div>
            </div>
          </Details>
          {!closing && (
            <Button variant="outline" size="sm" onClick={() => setClosing(true)}>
              Close
            </Button>
          )}
        </div>
        <AnimatePresence initial={false}>
          {closing && (
            <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.45, ease: EASE }} className="overflow-hidden">
              <ClosePanel p={p} equity={equity} onCancel={() => setClosing(false)} />
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

function DRow({ k, v, tone }: { k: string; v: string; tone?: "neg" }) {
  return (
    <div className="flex justify-between gap-4 py-2.5">
      <span className="text-muted">{k}</span>
      <span className={cx("num", tone === "neg" && "text-neg")}>{v}</span>
    </div>
  );
}

function ClosePanel({ p, equity, onCancel }: { p: Position; equity: number; onCancel: () => void }) {
  const [share, setShare] = useState<"25" | "50" | "75" | "100">("100");
  const [busy, setBusy] = useState(false);
  const { data: wallet } = useWalletClient();
  const toast = useToast();
  const qc = useQueryClient();
  const frac = Number(share) / 100;
  const estimate = Math.max(0, equity * frac * 0.997);

  const close = async () => {
    if (!wallet?.account) return;
    setBusy(true);
    try {
      const { hash, usdcOut } = await closePosition(wallet as Parameters<typeof closePosition>[0], p.market, frac, { borrowShares: p.borrowShares, collateral: p.collateral });
      toast({
        title: frac >= 1 ? "Position closed" : `Closed ${share}%`,
        tone: "pos",
        body: (
          <a href={txUrl(hash)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-fg">
            {amount(n(usdcOut), 2)} USDC back · view transaction <ArrowUpRight size={11} />
          </a>
        ),
      });
      refreshAfterWrite(qc, [qk.positions(p.account), qk.balance(p.account), qk.markets, qk.history(p.account)]);
    } catch (e) {
      toast({ title: "Could not close", body: explain(e), tone: "neg" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-md pt-6">
      <div className="mb-3 flex items-center justify-between gap-3">
        <Segmented
          id={`close-${p.marketId}`}
          size="sm"
          value={share}
          onChange={setShare}
          options={(["25", "50", "75", "100"] as const).map((v) => ({ value: v, label: `${v}%` }))}
        />
        <AnimatePresence mode="wait">
          <motion.span key={share} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.25, ease: EASE }} className="num text-right text-[13px] text-muted">
            about {usd(estimate)}
          </motion.span>
        </AnimatePresence>
      </div>
      <div className="flex gap-2">
        <Button className="flex-1" disabled={busy || !wallet} onClick={close}>
          {busy ? "Closing…" : share === "100" ? "Close position" : `Close ${share}%`}
        </Button>
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function HistoryTable({ events, loading }: { events?: ChainEvent[]; loading: boolean }) {
  if (loading) return <Skeleton className="h-40 w-full rounded-2xl" />;
  const rows = (events ?? []).filter((e) => e.name !== "Accrue");
  if (rows.length === 0) return <div className="card-flat p-8 text-center text-[14px] text-muted">Nothing yet.</div>;
  return (
    <div className="card-flat divide-y divide-line">
      {rows.slice(0, 8).map((e) => (
        <a key={`${e.txHash}-${e.logIndex}`} href={txUrl(e.txHash)} target="_blank" rel="noreferrer" className="group flex items-center gap-4 px-5 py-3.5 hover:bg-[var(--line)]/40">
          <span className={cx("min-w-0 flex-1 truncate text-[14px]", e.name === "Liquidate" && "text-neg")}>{EVENT_NAMES[e.name] ?? e.name}</span>
          <span className="tabular w-20 text-right text-[12.5px] text-muted">{ago(e.timestamp)}</span>
          <ArrowUpRight size={13} className="text-faint group-hover:text-fg" />
        </a>
      ))}
    </div>
  );
}
