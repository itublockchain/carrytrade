import { basketYield } from "@carrywall/math";
import { motion } from "motion/react";
import { useState } from "react";

import { PageHeader } from "@/components/Shell";
import { Details } from "@/components/charts/Details";
import { Button, EASE, Flag, Reveal } from "@/components/ui";
import { CURRENCIES, type CurrencyCode } from "@/lib/currencies";
import { n, pct, toWad } from "@/lib/format";

const BASKET: Array<{ code: CurrencyCode; weight: number; color: string }> = [
  { code: "TRY", weight: 40, color: "#3c82f0" },
  { code: "BRL", weight: 35, color: "#8db8f5" },
  { code: "MXN", weight: 25, color: "#c9d8ff" },
];


export default function IndexPage() {
  const [hover, setHover] = useState<CurrencyCode | null>(null);
  const components = BASKET.map((b) => ({ ...b, rate: CURRENCIES[b.code].refRate }));
  const total = n(basketYield(components.map((c) => ({ weightBps: BigInt(c.weight * 100), yieldRate: toWad(c.rate) }))));

  return (
    <div>
      <PageHeader title="Carry Index">One token holding a basket of high-rate currencies.</PageHeader>

      <div className="mb-6 text-[13.5px] text-warn">Not live yet. Reference rates.</div>

      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <div className="space-y-6">
          <Reveal>
            <div className="card p-5 sm:p-6">
              <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <div className="text-[13px] text-muted">Basket yield</div>
                  <div className="text-[48px] leading-none tracking-[-0.04em]">
                    <span className="num">{(total * 100).toFixed(1)}</span>
                    <span className="unit">%</span>
                  </div>
                </div>
              </div>

              <div className="flex h-3 gap-1 overflow-hidden rounded-full">
                {components.map((c, i) => (
                  <motion.div
                    key={c.code}
                    onMouseEnter={() => setHover(c.code)}
                    onMouseLeave={() => setHover(null)}
                    className="h-full rounded-full"
                    style={{ background: c.color, opacity: hover && hover !== c.code ? 0.35 : 1 }}
                    initial={{ width: 0 }}
                    whileInView={{ width: `${c.weight}%` }}
                    viewport={{ once: true }}
                    transition={{ duration: 1, ease: EASE, delay: i * 0.08 }}
                  />
                ))}
              </div>

              <div className="mt-6 divide-y divide-line">
                <div className="grid grid-cols-[1.6fr_1fr_1fr] gap-3 pb-2 text-[12.5px] text-faint">
                  <span>Currency</span>
                  <span className="text-right">Weight</span>
                  <span className="text-right">Rate</span>
                </div>
                {components.map((c) => (
                  <div
                    key={c.code}
                    onMouseEnter={() => setHover(c.code)}
                    onMouseLeave={() => setHover(null)}
                    className="grid grid-cols-[1.6fr_1fr_1fr] items-center gap-3 py-4 transition-opacity"
                    style={{ opacity: hover && hover !== c.code ? 0.45 : 1 }}
                  >
                    <span className="flex items-center gap-3">
                      <span className="h-[3px] w-3 rounded-sm" style={{ background: c.color }} />
                      <Flag code={c.code} size={24} />
                      <span className="text-[14.5px]">{CURRENCIES[c.code].name}</span>
                    </span>
                    <span className="num text-right text-[14px]">{c.weight}%</span>
                    <span className="num text-right text-[14px]">{pct(c.rate, 1)}</span>
                  </div>
                ))}
              </div>
            </div>
          </Reveal>

        </div>

        <div className="space-y-4 lg:sticky lg:top-24 lg:self-start">
          <div className="card p-5 sm:p-6">
            <div className="mb-4 text-[15px]">Invest</div>
            <div className="rounded-2xl border border-line bg-bg-2 p-4 opacity-60">
              <div className="mb-2 text-[12.5px] text-muted">You deposit</div>
              <div className="flex items-center gap-3">
                <input disabled className="amount num text-[28px]" placeholder="0.00" />
                <span className="text-muted">USDC</span>
              </div>
            </div>
            <Button size="lg" className="mt-5 w-full" disabled>
              Not live yet
            </Button>
          </div>
          <Details>
            <div className="divide-y divide-line text-[13.5px]">
              {[
                ["Rebalance", "Monthly, or on 5 points of drift"],
                ["Single currency cap", "40%"],
                ["Weight changes", "48 hour timelock"],
                ["Management fee", "0.5% a year"],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4 py-2.5">
                  <span className="text-muted">{k}</span>
                  <span>{v}</span>
                </div>
              ))}
            </div>
          </Details>
        </div>
      </div>
    </div>
  );
}
