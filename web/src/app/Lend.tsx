import { toSharesUp } from "@carrywall/math";
import { ArrowUpRight, Check, CircleNotch } from "@phosphor-icons/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useWalletClient } from "wagmi";

import { PageHeader } from "@/components/Shell";
import { Button, EASE, Flag, Num, Pct, Reveal, Segmented, Skeleton, useSpotlight, useToast } from "@/components/ui";
import { ConnectButton } from "@/components/Wallet";
import type { Market } from "@/lib/api";
import { deployment, txUrl } from "@/lib/config";
import { amount, cx, n, pct, toWad, usd } from "@/lib/format";
import { qk, useAccount, useMarkets, usePositions, useUsdcBalance, refreshAfterWrite } from "@/lib/queries";
import { explain, supply, tokenBalance, withdraw } from "@/lib/tx";

const GAS_RESERVE = 0.05;

function sym(m: Market) {
  return m.debt.symbol === "WUSDC" ? "USDC" : m.debt.symbol;
}
function isUsdc(m: Market) {
  return m.debt.address.toLowerCase() === deployment.wusdc.toLowerCase();
}

export default function Lend() {
  const markets = useMarkets();
  const [params, setParams] = useSearchParams();
  const { address } = useAccount();
  const positions = usePositions(address);
  const selectedId = params.get("market") ?? markets.data?.[0]?.id;
  const selected = markets.data?.find((m) => m.id.toLowerCase() === selectedId?.toLowerCase());

  return (
    <div>
      <PageHeader title="Lend">Earn what borrowers pay. No exchange rate risk.</PageHeader>

      <div className="grid gap-6 lg:grid-cols-[1fr_420px]">
        <div className="space-y-3">
          {markets.isLoading && [0, 1].map((i) => <Skeleton key={i} className="h-28 w-full rounded-2xl" />)}
          {markets.data?.map((m, i) => {
            const mine = positions.data?.find((p) => p.marketId.toLowerCase() === m.id.toLowerCase());
            return (
              <Reveal key={m.id} delay={i * 0.05}>
                <PoolRow m={m} active={m.id === selected?.id} supplied={mine ? n(mine.supplyAssets) : 0} onClick={() => setParams({ market: m.id }, { replace: true })} />
              </Reveal>
            );
          })}
        </div>
        <div className="lg:sticky lg:top-24 lg:self-start">{selected ? <LendPanel m={selected} /> : <Skeleton className="h-96 w-full rounded-2xl" />}</div>
      </div>
    </div>
  );
}

function PoolRow({ m, active, supplied, onClick }: { m: Market; active: boolean; supplied: number; onClick: () => void }) {
  const available = n(m.totalSupplyAssets - m.totalBorrowAssets);
  const spot = useSpotlight<HTMLButtonElement>();
  return (
    <button
      ref={spot.ref}
      onMouseMove={spot.onMouseMove}
      onClick={onClick}
      className={cx("spot card-flat block w-full p-5 text-left transition-colors", active ? "border-accent-line" : "hover:border-line-2")}
    >
      <div className="flex flex-wrap items-center gap-4">
        <Flag code={m.debt.currency} size={34} />
        <div className="min-w-0 flex-1">
          <div className="text-[16px]">{sym(m)} pool</div>
          <div className="text-[12.5px] text-faint">Lent against {m.collateral.symbol}</div>
        </div>
        <div className="text-right">
          <div className="num text-[22px] text-accent-ink">{pct(n(m.supplyRate))}</div>
          <div className="text-[12px] text-faint">supply rate</div>
        </div>
      </div>
      <div className="mt-5 grid grid-cols-2 gap-4 text-[12.5px] text-faint">
        <div>
          Available
          <div className="num mt-0.5 text-[14px] text-fg">
            {amount(available, 0)} <span className="unit">{sym(m)}</span>
          </div>
        </div>
        <div>
          Your supply
          <div className="num mt-0.5 text-[14px] text-fg">{supplied > 0 ? amount(supplied, 4) : "None"}</div>
        </div>
      </div>
    </button>
  );
}

function LendPanel({ m }: { m: Market }) {
  const [mode, setMode] = useState<"supply" | "withdraw">("supply");
  const [value, setValue] = useState("");
  const [steps, setSteps] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const { address, isConnected } = useAccount();
  const { data: wallet } = useWalletClient();
  const positions = usePositions(address);
  const native = useUsdcBalance(address);
  const tokenBal = useQuery({
    queryKey: ["tokenBalance", m.debt.address, address],
    enabled: !!address && !isUsdc(m),
    queryFn: () => tokenBalance(m.debt.address, address!),
    refetchInterval: 15_000,
  });
  const toast = useToast();
  const qc = useQueryClient();
  const mine = positions.data?.find((p) => p.marketId.toLowerCase() === m.id.toLowerCase());
  const supplied = mine ? n(mine.supplyAssets) : 0;
  const walletBal = isUsdc(m) ? Math.max(0, n(native.data ?? 0n) - GAS_RESERVE) : n(tokenBal.data ?? 0n);
  const available = n(m.totalSupplyAssets - m.totalBorrowAssets);
  const max = mode === "supply" ? walletBal : Math.min(supplied, available);
  const amt = Number(value) || 0;
  const price = n(m.priceDebt.price);
  const tooMuch = amt > max + 1e-9;

  const after = useMemo(() => {
    const delta = mode === "supply" ? amt : -amt;
    return Math.max(0, supplied + delta);
  }, [mode, amt, supplied]);

  const submit = async () => {
    if (!wallet?.account || !address || amt <= 0) return;
    setBusy(true);
    setSteps([]);
    const onStep = (s: string) => setSteps((all) => [...all, s]);
    try {
      let hash;
      const w = wallet as Parameters<typeof supply>[0];
      if (mode === "supply") {
        hash = await supply(w, m, toWad(amt), onStep);
      } else {
        const shareCap = mine?.supplyShares ?? 0n;
        let shares = amt >= supplied - 1e-9 ? shareCap : toSharesUp(toWad(amt), m.totalSupplyAssets, m.totalSupplyShares);
        if (shares > shareCap) shares = shareCap;
        hash = await withdraw(w, m, shares, onStep);
      }
      onStep("Done");
      toast({
        title: mode === "supply" ? `Supplied ${amount(amt, 4)} ${sym(m)}` : `Withdrew ${amount(amt, 4)} ${sym(m)}`,
        tone: "pos",
        body: (
          <a href={txUrl(hash)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-fg">
            View transaction <ArrowUpRight size={11} />
          </a>
        ),
      });
      setValue("");
      refreshAfterWrite(qc, [qk.positions(address), qk.balance(address), qk.markets, ["tokenBalance"]]);
    } catch (e) {
      toast({ title: mode === "supply" ? "Could not supply" : "Could not withdraw", body: explain(e), tone: "neg" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card p-5 sm:p-6">
      <div className="mb-5 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <Flag code={m.debt.currency} size={26} />
          <span className="text-[16px]">{sym(m)} pool</span>
        </div>
        <Segmented
          id="lend-mode"
          size="sm"
          value={mode}
          onChange={(v) => {
            setMode(v);
            setValue("");
          }}
          options={[
            { value: "supply", label: "Supply" },
            { value: "withdraw", label: "Withdraw" },
          ]}
        />
      </div>

      <div className="rounded-2xl border border-line bg-bg-2 p-4 focus-within:border-accent-line">
        <div className="mb-2 flex justify-between text-[12.5px] text-muted">
          <span>{mode === "supply" ? "You supply" : "You withdraw"}</span>
          <button className="num hover:text-fg" onClick={() => setValue(max > 0 ? String(Math.floor(max * 1e6) / 1e6) : "")}>
            {mode === "supply" ? "Wallet" : "Supplied"} {amount(mode === "supply" ? walletBal : supplied, 4)} <span className="text-accent-ink">MAX</span>
          </button>
        </div>
        <div className="flex items-center gap-3">
          <input
            className="amount num text-[30px] tracking-[-0.02em]"
            inputMode="decimal"
            placeholder="0.00"
            value={value}
            onChange={(e) => setValue(e.target.value.replace(/[^0-9.]/g, ""))}
          />
          <span className="text-[15px] text-muted">{sym(m)}</span>
        </div>
        <div className="num mt-1 text-[12.5px] text-faint">{usd(amt * price)}</div>
      </div>

      <div className="mt-5 divide-y divide-line text-[13.5px]">
        <div className="flex justify-between py-2.5">
          <span className="text-muted">Supply rate</span>
          <Pct value={n(m.supplyRate)} className="text-fg" />
        </div>
        <div className="flex justify-between py-2.5">
          <span className="text-muted">Your supply</span>
          <span className="num">
            {amount(supplied, 4)} <span className="text-faint">→</span> <Num value={after} format={{ maximumFractionDigits: 4 }} />
          </span>
        </div>
        <div className="flex justify-between py-2.5">
          <span className="text-muted">Earnings a year</span>
          <span className="num">{amount(after * n(m.supplyRate), 4)} {sym(m)}</span>
        </div>
      </div>

      <AnimatePresence>
        {steps.length > 0 && (
          <motion.ol initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }} transition={{ duration: 0.4, ease: EASE }} className="mt-4 space-y-1.5 overflow-hidden">
            {steps.map((s, i) => {
              const done = i < steps.length - 1 || s === "Done";
              return (
                <li key={s + i} className="flex items-center gap-2.5 text-[13px]">
                  <span className={cx("grid size-4 place-items-center rounded-full", done ? "bg-accent text-white" : "border border-accent-line")}>
                    {done ? <Check size={10} weight="bold" /> : <CircleNotch size={11} className="animate-spin" />}
                  </span>
                  <span className={done ? "text-muted" : "text-fg"}>{s}</span>
                </li>
              );
            })}
          </motion.ol>
        )}
      </AnimatePresence>

      <div className="mt-5">
        {!isConnected ? (
          <ConnectButton size="lg" className="[&>button]:w-full" />
        ) : (
          <Button size="lg" className="w-full" disabled={busy || amt <= 0 || tooMuch} onClick={submit}>
            {busy ? "Working…" : tooMuch ? "Amount too high" : mode === "supply" ? `Supply ${sym(m)}` : `Withdraw ${sym(m)}`}
          </Button>
        )}
      </div>
      {!isUsdc(m) && <p className="mt-3 text-[12px] text-faint">Needs {m.debt.symbol} test tokens in your wallet.</p>}
    </div>
  );
}
