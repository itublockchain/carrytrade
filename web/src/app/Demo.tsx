// Stage panel: moves the demo prices on the server and runs the liquidator. Needs the
// server's admin token and only works while the server is in demo mode.
import { ArrowUpRight, Lightning, Pulse } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { PageHeader } from "@/components/Shell";
import { Button, Flag, HealthMeter, Num, Segmented, useToast } from "@/components/ui";
import { api } from "@/lib/api";
import { unitsPerUsd } from "@/lib/carry";
import { txUrl } from "@/lib/config";
import { cx, health, healthTone, n, short, usd } from "@/lib/format";
import { useHealth, useLeaderboard, useMarkets } from "@/lib/queries";
import { explain } from "@/lib/tx";

const KEY = "ct-admin-token";

interface Log {
  at: number;
  text: string;
  tx?: string | null;
  bad?: boolean;
}

export default function Demo() {
  const [token, setToken] = useState(() => sessionStorage.getItem(KEY) ?? "");
  const markets = useMarkets();
  const status = useHealth();
  const board = useLeaderboard(0);
  const qc = useQueryClient();
  const toast = useToast();
  const [log, setLog] = useState<Log[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const m = markets.data?.[0];
  const yen = markets.data?.find((x) => x.debt.currency === "JPY");
  const tryNow = m ? unitsPerUsd(m.priceCollateral.fx) : 48;
  const jpyNow = yen ? unitsPerUsd(yen.priceDebt.fx) : 156;
  const [tryFx, setTryFx] = useState<number | null>(null);
  const [jpyFx, setJpyFx] = useState<number | null>(null);
  const [yieldPct, setYieldPct] = useState("37");
  const offHours = !!m?.priceCollateral.offHours;

  useEffect(() => {
    sessionStorage.setItem(KEY, token);
  }, [token]);

  const add = (l: Omit<Log, "at">) => setLog((all) => [{ ...l, at: Date.now() }, ...all].slice(0, 30));

  const run = async (label: string, fn: () => Promise<{ txHash?: string | null } | unknown>) => {
    if (!token) {
      toast({ title: "Enter the admin token first", tone: "neg" });
      return;
    }
    setBusy(label);
    try {
      const res = (await fn()) as { txHash?: string | null; liquidations?: unknown[] };
      add({ text: res.liquidations ? `${label}: ${res.liquidations.length} liquidation(s)` : label, tx: res.txHash ?? null });
      qc.invalidateQueries();
    } catch (e) {
      add({ text: `${label} failed: ${explain(e)}`, bad: true });
    } finally {
      setBusy(null);
    }
  };

  const positions = (board.data ?? []).flatMap((r) => r.positions.map((p) => ({ ...p, account: r.account })));

  return (
    <div>
      <PageHeader title="Demo panel">Move a rate, watch the risk. Large moves go in steps.</PageHeader>

      <div className="mb-6 flex flex-wrap items-center gap-3">
        <input
          type="password"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="Admin token"
          className="h-11 w-full max-w-xs rounded-xl border border-line-2 bg-surface px-4 text-[14px] outline-none focus:border-accent-line"
        />
        <span className="flex items-center gap-2 text-[13px] text-muted">
          Server in {status.data?.mode ?? "…"} mode
        </span>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_1fr]">
        <div className="space-y-4">
          <FxCard
            code="TRY"
            label="Lira per dollar"
            now={tryNow}
            value={tryFx ?? tryNow}
            min={30}
            max={90}
            onChange={setTryFx}
            busy={busy === "TRY"}
            onApply={() => run("TRY", () => api.admin.fx(token, { currency: "TRY", unitsPerUsd: String((tryFx ?? tryNow).toFixed(4)) }))}
          />
          <FxCard
            code="JPY"
            label="Yen per dollar"
            now={jpyNow}
            value={jpyFx ?? jpyNow}
            min={100}
            max={200}
            onChange={setJpyFx}
            busy={busy === "JPY"}
            onApply={() => run("JPY", () => api.admin.fx(token, { currency: "JPY", unitsPerUsd: String((jpyFx ?? jpyNow).toFixed(4)) }))}
          />
          <div className="card-flat p-5">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-[14.5px]">FX source</span>
              <Segmented
                id="fx-source"
                size="sm"
                value={offHours ? "offHours" : "market"}
                onChange={(v) =>
                  run(v === "offHours" ? "Weekend mode on" : "Weekend mode off", async () => {
                    const a = await api.admin.fx(token, { currency: "TRY", source: v });
                    await api.admin.fx(token, { currency: "JPY", source: v });
                    return a;
                  })
                }
                options={[
                  { value: "market", label: "Market hours" },
                  { value: "offHours", label: "Off-hours" },
                ]}
              />
            </div>
            <p className="text-[12.5px] text-muted">Off-hours lowers the LTV for new borrowing by 10 points and raises the pool fee. Existing positions are not touched.</p>
          </div>
          <div className="card-flat p-5">
            <div className="mb-3 text-[14.5px]">Lira token yield</div>
            <div className="flex gap-2">
              <div className="flex h-11 flex-1 items-center rounded-xl border border-line-2 bg-surface px-4">
                <input value={yieldPct} onChange={(e) => setYieldPct(e.target.value.replace(/[^0-9.]/g, ""))} className="amount num text-[15px]" />
                <span className="text-muted">% a year</span>
              </div>
              <Button variant="outline" disabled={busy === "nav"} onClick={() => run("Set yield", () => api.admin.nav(token, { token: "mTRY", annualYield: String(Number(yieldPct) / 100) }))}>
                Set
              </Button>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="danger" disabled={!!busy} onClick={() => run("Run liquidator", () => api.admin.liquidate(token))}>
              <Lightning size={16} weight="fill" /> Run liquidator
            </Button>
            <Button variant="outline" disabled={!!busy} onClick={() => run("Push prices", () => api.admin.push(token))}>
              <Pulse size={16} /> Push prices
            </Button>
          </div>
        </div>

        <div className="space-y-4">
          <div className="card-flat p-5">
            <div className="mb-4 flex items-center justify-between">
              <span className="text-[14.5px]">Open positions</span>
              <span className="text-[12px] text-faint">refreshes every few seconds</span>
            </div>
            {positions.length === 0 && <div className="py-8 text-center text-[13.5px] text-muted">No open positions.</div>}
            <div className="divide-y divide-line">
              {positions.map((p) => {
                const hf = health(p.healthFactor);
                const tone = healthTone(hf);
                return (
                  <div key={p.account + p.marketId} className="py-3.5">
                    <div className="mb-2 flex items-center gap-3">
                      <span className="flex -space-x-1.5">
                        <Flag code={p.earns} size={20} />
                        {p.borrows && <Flag code={p.borrows} size={20} />}
                      </span>
                      <span className="num flex-1 text-[13px]">{short(p.account)}</span>
                      <span className="num text-[12.5px] text-muted">{usd(n(p.collateralValue) - n(p.debtValue))}</span>
                      <span className={cx("num w-14 text-right text-[16px]", tone === "neg" ? "text-neg" : tone === "warn" ? "text-warn" : "")}>
                        {Number.isFinite(hf) ? <Num value={hf} format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }} /> : "∞"}
                      </span>
                    </div>
                    <HealthMeter value={hf} />
                  </div>
                );
              })}
            </div>
          </div>
          <div className="card-flat p-5">
            <div className="mb-3 text-[14.5px]">Log</div>
            {log.length === 0 && <div className="text-[13px] text-faint">Actions show up here.</div>}
            <ul className="space-y-2">
              {log.map((l) => (
                <li key={l.at} className="flex items-center gap-3 text-[13px]">
                  <span className={cx("flex-1", l.bad ? "text-neg" : "text-muted")}>{l.text}</span>
                  {l.tx && (
                    <a href={txUrl(l.tx)} target="_blank" rel="noreferrer" className="num inline-flex items-center gap-1 text-[12px] text-faint hover:text-fg">
                      {short(l.tx)} <ArrowUpRight size={11} />
                    </a>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}

function FxCard({
  code,
  label,
  now,
  value,
  min,
  max,
  onChange,
  onApply,
  busy,
}: {
  code: string;
  label: string;
  now: number;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  onApply: () => void;
  busy: boolean;
}) {
  const move = now > 0 ? value / now - 1 : 0;
  const fill = ((value - min) / (max - min)) * 100;
  return (
    <div className="card-flat p-5">
      <div className="mb-3 flex items-center gap-3">
        <Flag code={code} size={24} />
        <span className="flex-1 text-[14.5px]">{label}</span>
        <span className="num text-[12.5px] text-faint">now {now.toFixed(2)}</span>
      </div>
      <div className="mb-1 flex items-baseline gap-3">
        <span className="text-[34px] leading-none tracking-[-0.03em]">
          <Num value={value} format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }} />
        </span>
        <span className={cx("num text-[13px]", Math.abs(move) > 0.45 ? "text-neg" : "text-muted")}>
          {move >= 0 ? "+" : ""}
          {(move * 100).toFixed(1)}%{Math.abs(move) > 0.45 ? ", too far for one step" : ""}
        </span>
      </div>
      <input type="range" className="slider" min={min} max={max} step={0.1} value={value} style={{ ["--fill" as string]: `${fill}%` }} onChange={(e) => onChange(Number(e.target.value))} />
      <div className="mt-2 flex justify-end">
        <Button size="sm" disabled={busy || Math.abs(move) < 0.0005} onClick={onApply}>
          {busy ? "Signing…" : "Apply"}
        </Button>
      </div>
    </div>
  );
}
