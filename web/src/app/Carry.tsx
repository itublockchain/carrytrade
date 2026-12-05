// The carry builder: pick the rate to earn and the currency to borrow, set equity and
// leverage, read the three numbers, sign once. Numbers move with the slider from
// @carrywall/math; when the slider rests, CarryRouter.previewOpen confirms them on chain.
import { carryRouterAbi } from "@carrywall/abi";
import { ArrowRight, CaretDown, CheckCircle, CircleNotch, ShieldCheck } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useWalletClient } from "wagmi";

import { Block, Joint, type BlockOption } from "@/components/CarryBlocks";
import { PageHeader } from "@/components/Shell";
import { Button, EASE, HealthMeter, Num, Pct, Skeleton, useToast } from "@/components/ui";
import { ConnectButton } from "@/components/Wallet";
import type { Market } from "@/lib/api";
import { carryNumbers, liqFxRate, unitsPerUsd, UI_MAX_LEVERAGE, yieldCurrencyLoss } from "@/lib/carry";
import { chain, deployment, txUrl } from "@/lib/config";
import { CURRENCIES, type CurrencyCode } from "@/lib/currencies";
import { amount, cx, health, n, pct, toWad, usd } from "@/lib/format";
import { qk, refreshAfterWrite, useAccount, useMarkets, useOperator, usePools, useUsdcBalance } from "@/lib/queries";
import { approveRouter, explain, openPosition } from "@/lib/tx";
import { publicClient } from "@/lib/wagmi";

import { PayoffChart } from "./PayoffChart";

const GAS_RESERVE = 0.05; // USDC kept for gas when using MAX

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

function marketFor(markets: Market[] | undefined, earn: CurrencyCode, borrow: CurrencyCode) {
  return markets?.find((m) => m.collateral.currency === earn && m.debt.currency === borrow);
}

export default function Carry() {
  const markets = useMarkets();
  const pools = usePools();
  const [params] = useSearchParams();
  const { address, isConnected, chainId } = useAccount();
  const balance = useUsdcBalance(address);
  const operator = useOperator(address);
  const { data: walletClient } = useWalletClient();
  const toast = useToast();
  const qc = useQueryClient();

  const [earn, setEarn] = useState<CurrencyCode>("TRY");
  const [borrow, setBorrow] = useState<CurrencyCode>("USD");
  const [equityText, setEquityText] = useState("1000");
  const [leverage, setLeverage] = useState(2);
  const [step, setStep] = useState<"idle" | "approving" | "opening" | "done">("idle");
  const [lastTx, setLastTx] = useState<string | null>(null);
  const [showChart, setShowChart] = useState(false);

  // preselect from ?market=
  useEffect(() => {
    const e = params.get("earn") as CurrencyCode | null;
    const b = params.get("borrow") as CurrencyCode | null;
    if (e && CURRENCIES[e]) setEarn(e);
    if (b && CURRENCIES[b]) setBorrow(b);
    const id = params.get("market");
    const m = markets.data?.find((x) => x.id.toLowerCase() === id?.toLowerCase());
    if (m) {
      setEarn(m.collateral.currency as CurrencyCode);
      setBorrow(m.debt.currency as CurrencyCode);
    }
  }, [params, markets.data]);

  const market = marketFor(markets.data, earn, borrow);
  const equity = toWad(Math.max(0, Number(equityText) || 0));

  // Whatever the chain lists comes first, so a fork or a new token shows up without
  // code changes; the plan's other currencies follow as planned.
  const liveYield = [...new Set((markets.data ?? []).map((m) => m.collateral.currency))].filter((c): c is CurrencyCode => c in CURRENCIES);
  const liveFunding = [...new Set((markets.data ?? []).map((m) => m.debt.currency))].filter((c): c is CurrencyCode => c in CURRENCIES);
  const earnCodes = [...liveYield, ...(["TRY", "BRL", "MXN"] as CurrencyCode[]).filter((c) => !liveYield.includes(c))];
  const fundCodes = [...liveFunding, ...(["USD", "JPY", "EUR"] as CurrencyCode[]).filter((c) => !liveFunding.includes(c))];
  const earnOptions: BlockOption[] = earnCodes.map((code) => {
    const m = markets.data?.find((x) => x.collateral.currency === code);
    return { code, rate: m?.collateralYield != null ? n(m.collateralYield) : CURRENCIES[code].refRate, live: !!m, token: m?.collateral.symbol };
  });
  const borrowOptions: BlockOption[] = fundCodes.map((code) => {
    const m = marketFor(markets.data, earn, code);
    return { code, rate: m ? n(m.borrowRate) : CURRENCIES[code].refRate, live: !!m, token: m?.debt.symbol };
  });

  const numbers = useMemo(() => {
    if (!market) return null;
    const cPool = pools.data?.get(market.collateral.address.toLowerCase());
    const dPool = pools.data?.get(market.debt.address.toLowerCase());
    return carryNumbers({ market, equity, leverage, collateralPool: cPool, debtPool: dPool });
  }, [market, equity, leverage, pools.data]);

  const maxLev = numbers ? Math.max(1, numbers.uiMaxLeverage) : UI_MAX_LEVERAGE;
  useEffect(() => {
    if (leverage > maxLev) setLeverage(maxLev);
  }, [maxLev, leverage]);

  // on-chain confirmation once the inputs rest
  const rest = useDebounced({ id: market?.id, equity: equity.toString(), borrow: numbers?.borrowAmount.toString() }, 450);
  const onchain = useQuery({
    queryKey: ["previewOpen", rest.id, rest.equity, rest.borrow],
    enabled: !!rest.id && rest.equity !== "0" && rest.borrow !== undefined,
    staleTime: 10_000,
    queryFn: () =>
      publicClient.readContract({
        address: deployment.carryRouter,
        abi: carryRouterAbi,
        functionName: "previewOpen",
        args: [rest.id as `0x${string}`, BigInt(rest.equity), BigInt(rest.borrow!)],
      }),
  });
  const synced = onchain.data && numbers && rest.borrow === numbers.borrowAmount.toString() && rest.equity === equity.toString();

  const fx = market ? unitsPerUsd(market.priceCollateral.fx) : 0;
  const debtFx = market && market.debt.currency !== "USD" ? unitsPerUsd(market.priceDebt.fx) : null;
  const liqRate = numbers ? liqFxRate(fx, numbers.liqDistance) : Infinity;
  const hf = numbers ? health(numbers.preview.healthFactor) : Infinity;

  const bal = balance.data !== undefined ? n(balance.data) : null;
  const tooMuch = bal !== null && Number(equityText) > bal;
  // the router buys the rate token in its pool; a pool still being seeded cannot fill the order
  const cPool = market ? pools.data?.get(market.collateral.address.toLowerCase()) : undefined;
  const dryPool = !!(numbers && cPool && cPool.reserveBase < numbers.preview.collateralOut);
  const earnC = CURRENCIES[earn];
  const borrowC = CURRENCIES[borrow];

  const open = async () => {
    if (!market || !numbers || !walletClient?.account) return;
    try {
      if (!operator.data) {
        setStep("approving");
        const h = await approveRouter(walletClient as never);
        toast({ title: "Router allowed", body: <a className="link-u" href={txUrl(h)} target="_blank" rel="noreferrer">View transaction</a>, tone: "pos" });
        await qc.invalidateQueries({ queryKey: qk.operator(address) });
      }
      setStep("opening");
      const { hash } = await openPosition(walletClient as never, market, equity, numbers.borrowAmount);
      setLastTx(hash);
      setStep("done");
      toast({ title: "Position opened", body: <a className="link-u" href={txUrl(hash)} target="_blank" rel="noreferrer">View transaction</a>, tone: "pos" });
      refreshAfterWrite(qc, [["positions"], ["balance"], qk.markets, ["history"]]);
    } catch (e) {
      setStep("idle");
      toast({ title: "Not opened", body: explain(e), tone: "neg" });
    }
  };

  const busy = step === "approving" || step === "opening";

  return (
    <div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_400px] lg:gap-8">
        {/* left: build */}
        <div className="min-w-0 space-y-6">
          <div className="flex flex-col items-stretch sm:flex-row">
            <Block side="earn" code={earn} rate={earnOptions.find((o) => o.code === earn)?.rate ?? 0} token={earnOptions.find((o) => o.code === earn)?.token} options={earnOptions} onChange={setEarn} />
            <Joint className="-my-3 sm:-mx-3 sm:my-0" />
            <Block side="borrow" code={borrow} rate={borrowOptions.find((o) => o.code === borrow)?.rate ?? 0} token={borrowOptions.find((o) => o.code === borrow)?.token} options={borrowOptions} onChange={setBorrow} />
          </div>

          {!markets.isLoading && !market && (
            <div className="card-flat px-5 py-4 text-[14px] text-muted">
              {earnC.name} against {borrowC.name} is not listed on the L1 yet. Live today: lira rate against dollar or yen.
            </div>
          )}

          {/* equity + leverage */}
          <div className="card p-5 sm:p-6">
            <div className="flex items-center justify-between">
              <label htmlFor="equity" className="text-[13.5px] text-muted">
                You put in
              </label>
              {bal !== null && (
                <button className="num text-[12.5px] text-muted hover:text-fg" onClick={() => setEquityText(Math.max(0, bal - GAS_RESERVE).toFixed(2))}>
                  Balance {amount(bal)} · <span className="text-accent-ink">Max</span>
                </button>
              )}
            </div>
            <div className="mt-2 flex items-center gap-3">
              <input
                id="equity"
                inputMode="decimal"
                value={equityText}
                onChange={(e) => /^\d*\.?\d{0,6}$/.test(e.target.value) && setEquityText(e.target.value)}
                className="amount num text-[40px] leading-none sm:text-[48px]"
                placeholder="0"
              />
              <span className="flex shrink-0 items-center gap-2 rounded-xl border border-line px-3 py-2 text-[14px]">
                <span className="size-4 rounded-full bg-accent" /> USDC
              </span>
            </div>
            <AnimatePresence initial={false}>
              {tooMuch && bal !== null && (
                <motion.div
                  initial={{ opacity: 0, height: 0, y: -4 }}
                  animate={{ opacity: 1, height: "auto", y: 0 }}
                  exit={{ opacity: 0, height: 0, y: -4 }}
                  transition={{ duration: 0.35, ease: EASE }}
                  className="overflow-hidden"
                >
                  <div className="mt-2 flex flex-wrap items-center gap-x-2 text-[13px] text-muted">
                    {bal > GAS_RESERVE ? (
                      <>
                        <span>Just a little more than you hold.</span>
                        <button className="link-u text-accent-ink" onClick={() => setEquityText(Math.max(0, bal - GAS_RESERVE).toFixed(2))}>
                          Use {amount(Math.max(0, bal - GAS_RESERVE))} USDC
                        </button>
                      </>
                    ) : (
                      <span>This wallet has no USDC on Carrywall yet.</span>
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            <div className="mt-7 flex items-baseline justify-between">
              <span className="text-[13.5px] text-muted">Leverage</span>
              <span className="text-[26px] tracking-[-0.03em]">
                <Num value={leverage} format={{ minimumFractionDigits: 1, maximumFractionDigits: 1 }} />
                <span className="unit">x</span>
              </span>
            </div>
            <input
              type="range"
              min={1}
              max={maxLev}
              step={0.1}
              value={leverage}
              onChange={(e) => setLeverage(Number(e.target.value))}
              className="slider mt-2"
              style={{ ["--fill" as string]: `${((leverage - 1) / (maxLev - 1 || 1)) * 100}%` }}
              aria-label="Leverage"
            />
            <div className="tabular mt-1 flex justify-between text-[12px] text-faint">
              <span>1x, no loan</span>
              <span>{maxLev.toFixed(1)}x cap</span>
            </div>
          </div>

          {/* three numbers */}
          <div className="grid gap-px overflow-hidden rounded-[20px] border border-line bg-[var(--line)] sm:grid-cols-3">
            {[
              {
                label: "Net carry",
                value: numbers ? <Pct value={numbers.netCarry} digits={1} /> : <Skeleton className="h-8 w-24" />,
                sub: numbers ? `${usd(numbers.annualCarryUsd)} a year` : "",
              },
              {
                label: "Safe until it loses",
                value: numbers ? <Pct value={yieldCurrencyLoss(numbers.breakEven)} digits={1} /> : <Skeleton className="h-8 w-24" />,
                sub: numbers && fx ? `${borrow}/${earn} up to ${amount((debtFx ? fx / debtFx : fx) * (1 + Math.max(0, numbers.breakEven)), debtFx ? 4 : 2)}` : "",
              },
              {
                label: "Liquidation after",
                value: numbers ? numbers.liqDistance >= 1 ? <span className="text-muted">None</span> : <Pct value={numbers.liqDistance} digits={1} /> : <Skeleton className="h-8 w-24" />,
                sub: numbers && numbers.liqDistance < 1 && Number.isFinite(liqRate) ? `USD/${earn} at ${amount(liqRate, 2)}` : numbers ? "No loan, no liquidation" : "",
              },
            ].map((s) => (
              <div key={s.label} className="bg-surface p-5">
                <div className="text-[13px] text-muted">{s.label}</div>
                <div className="mt-3 text-[34px] leading-none tracking-[-0.04em]">{s.value}</div>
                <div className="tabular mt-2 min-h-[18px] text-[12.5px] text-faint">{s.sub}</div>
              </div>
            ))}
          </div>

          {/* the sentence */}
          {numbers && (
            <motion.p layout className="text-[22px] leading-snug tracking-[-0.025em] text-balance sm:text-[26px]">
              You are in profit unless the {earnC.name.split(" ").at(-1)} loses more than{" "}
              <span className="text-accent-ink">
                <Pct value={yieldCurrencyLoss(numbers.breakEven)} digits={1} />
              </span>{" "}
              a year against the {borrowC.name.split(" ").slice(-1)[0]}.
            </motion.p>
          )}

          {numbers && (
            <div>
              <button onClick={() => setShowChart((v) => !v)} className="flex items-center gap-2 text-[14px] text-muted hover:text-fg">
                <CaretDown size={14} className={cx("transition-transform duration-300", showChart && "rotate-180")} />
                What if the exchange rate moves
              </button>
              <AnimatePresence initial={false}>
                {showChart && (
                  <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.5, ease: EASE }} className="overflow-hidden">
                    <div className="card mt-4 p-5 sm:p-6">
                      <PayoffChart breakEven={numbers.breakEven} yieldRate={numbers.yieldRate} borrowRate={numbers.borrowRate} leverage={leverage} liqDistance={numbers.liqDistance} earn={earn} borrow={borrow} />
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}
        </div>

        {/* right: preview and sign */}
        <aside className="lg:sticky lg:top-24 lg:self-start">
          <div className="card overflow-hidden">
            <div className="flex items-center gap-2 px-5 pt-5 pb-1 text-[15px]">
              {market ? "Your position" : "Pick a listed pair"}
              {synced && (
                <span className="ml-auto text-faint" title="The router's on-chain preview agrees with these numbers">
                  <ShieldCheck size={16} weight="fill" className="text-pos" />
                </span>
              )}
            </div>
            <dl className="divide-y divide-[var(--line)] px-5 text-[14px]">
              {[
                ["Collateral", numbers ? <>{amount(n(numbers.preview.collateralOut), 0)} <span className="unit">{market?.collateral.symbol}</span></> : "-", numbers ? usd(n(numbers.preview.collateralValue)) : ""],
                ["Loan", numbers ? <>{amount(n(numbers.borrowAmount), 2)} <span className="unit">{market?.debt.symbol}</span></> : "-", numbers ? usd(n(numbers.preview.debtValue)) : ""],
              ].map(([k, v, sub], i) => (
                <div key={i} className="flex items-baseline justify-between gap-4 py-3">
                  <dt className="text-muted">{k}</dt>
                  <dd className="num text-right">
                    {v}
                    {sub && <div className="text-[12px] text-faint">{sub}</div>}
                  </dd>
                </div>
              ))}
              <div className="py-4">
                <div className="flex items-baseline justify-between">
                  <span className="text-muted">Health factor</span>
                  <span className="num text-[20px]" style={{ color: !Number.isFinite(hf) || hf >= 1.2 ? "var(--fg)" : hf >= 1.05 ? "var(--warn)" : "var(--neg)" }}>
                    {Number.isFinite(hf) ? <Num value={hf} format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }} /> : "∞"}
                  </span>
                </div>
                <HealthMeter value={hf} className="mt-3" />
              </div>
            </dl>

            {numbers?.offHours && (
              <div className="mx-5 mb-4 rounded-xl bg-[color-mix(in_srgb,var(--warn)_10%,transparent)] px-3.5 py-3 text-[12.5px] text-warn">
                FX markets are closed, so new loans allow a little less leverage.
              </div>
            )}

            <div className="border-t border-line p-5">
              {isConnected && chainId === chain.id && operator.data === false && (
                <ol className="mb-4 space-y-2 text-[13px]">
                  <li className="flex items-center gap-2.5">
                    {operator.data ? <CheckCircle size={17} weight="fill" className="text-pos" /> : step === "approving" ? <CircleNotch size={17} className="animate-spin text-accent" /> : <span className="grid size-[17px] place-items-center rounded-full border border-line-2 text-[10px] text-muted">1</span>}
                    <span>Allow the router, once</span>
                  </li>
                  <li className="flex items-center gap-2.5">
                    {step === "done" ? <CheckCircle size={17} weight="fill" className="text-pos" /> : step === "opening" ? <CircleNotch size={17} className="animate-spin text-accent" /> : <span className="grid size-[17px] place-items-center rounded-full border border-line-2 text-[10px] text-muted">2</span>}
                    <span>Open the position</span>
                  </li>
                </ol>
              )}

              {dryPool && (
                <p className="mb-3 text-[13px] leading-relaxed text-muted">
                  {cPool && cPool.reserveBase === 0n ? `The ${market?.collateral.symbol} pool is still being filled. Try again soon, or pick the lira.` : "Not enough in this market's pool for that size. Try a smaller amount."}
                </p>
              )}
              {!isConnected || chainId !== chain.id ? (
                <ConnectButton size="lg" className="w-full [&>button]:w-full" label="Connect to open" />
              ) : step === "done" ? (
                <div className="space-y-2">
                  <Button size="lg" to="/positions" className="w-full">
                    See your position <ArrowRight size={16} />
                  </Button>
                  <button className="w-full text-[13px] text-muted hover:text-fg" onClick={() => setStep("idle")}>
                    Open another
                  </button>
                </div>
              ) : (
                <Button size="lg" className="w-full" disabled={!market || !numbers || equity === 0n || tooMuch || dryPool || busy} onClick={open}>
                  {busy ? <CircleNotch size={17} className="animate-spin" /> : null}
                  {step === "approving" ? "Allowing router…" : step === "opening" ? "Opening…" : !operator.data && operator.data !== undefined ? "Allow and open" : `Open ${leverage.toFixed(1)}x position`}
                </Button>
              )}
              <AnimatePresence>
                {lastTx && (
                  <motion.a initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ ease: EASE }} href={txUrl(lastTx)} target="_blank" rel="noreferrer" className="mt-3 block text-center text-[12.5px] text-muted hover:text-fg">
                    Last transaction in the explorer
                  </motion.a>
                )}
              </AnimatePresence>
              <p className="mt-4 text-center text-[12px] text-faint">
                Test network. <Link to="/docs/concepts/carry-math" className="link-u text-muted">How this is computed</Link>
              </p>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}

