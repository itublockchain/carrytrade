// The two blocks of a carry trade: the rate you earn and the currency you borrow.
// They snap together into one position. Used in the landing hero and in the builder.
import { CaretDown, Check } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { CURRENCIES, type CurrencyCode } from "@/lib/currencies";
import { cx } from "@/lib/format";

import { EASE, Flag, Pct } from "./ui";

export interface BlockOption {
  code: CurrencyCode;
  rate: number;
  live: boolean;
  /** Symbol of the token on chain, when the currency is live. */
  token?: string;
}

function Picker({
  options,
  value,
  onChange,
  side,
}: {
  options: BlockOption[];
  value: CurrencyCode;
  onChange: (c: CurrencyCode) => void;
  side: "earn" | "borrow";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-1 rounded-lg px-1.5 py-1 text-[13px] text-muted hover:bg-[var(--line)] hover:text-fg" aria-label={`Change the ${side} currency`}>
        Change <CaretDown size={12} weight="bold" />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.22, ease: EASE }}
            className={cx("absolute z-30 mt-1 w-64 rounded-2xl border border-line-2 bg-surface p-1.5 shadow-2xl", side === "earn" ? "left-0" : "right-0")}
          >
            {options.map((o) => {
              const c = CURRENCIES[o.code];
              return (
                <button
                  key={o.code}
                  disabled={!o.live}
                  onClick={() => {
                    onChange(o.code);
                    setOpen(false);
                  }}
                  className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left hover:bg-[var(--line)] disabled:cursor-not-allowed disabled:hover:bg-transparent"
                >
                  <Flag code={o.code} size={26} />
                  <span className="min-w-0 flex-1">
                    <span className={cx("block text-[14px]", !o.live && "text-muted")}>{c.name}</span>
                    <span className="block text-[12px] text-faint">{o.live ? (o.token ?? c.token) : `${c.token} · planned`}</span>
                  </span>
                  <span className={cx("num text-[13px]", o.live ? "text-fg" : "text-faint")}>{(o.rate * 100).toFixed(1)}%</span>
                  {o.code === value && <Check size={14} className="text-accent" />}
                </button>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function Block({
  side,
  code,
  rate,
  options,
  onChange,
  compact,
  active = true,
  token,
}: {
  side: "earn" | "borrow";
  code: CurrencyCode;
  rate: number;
  options?: BlockOption[];
  onChange?: (c: CurrencyCode) => void;
  compact?: boolean;
  active?: boolean;
  /** On-chain symbol to show instead of the plan's token name. */
  token?: string;
}) {
  const c = CURRENCIES[code];
  return (
    <motion.div
      layout
      className={cx(
        "relative min-w-0 flex-1 rounded-[18px] border bg-surface transition-colors",
        active ? "border-line-2" : "border-line",
        compact ? "p-3.5" : "p-4 sm:p-5",
      )}
      style={{ boxShadow: "var(--shadow)" }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="eyebrow">{side === "earn" ? "Earn" : "Borrow"}</span>
        {options && onChange && <Picker options={options} value={code} onChange={onChange} side={side} />}
      </div>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div key={code} initial={{ opacity: 0, y: 10, filter: "blur(4px)" }} animate={{ opacity: 1, y: 0, filter: "blur(0px)" }} exit={{ opacity: 0, y: -10, filter: "blur(4px)" }} transition={{ duration: 0.45, ease: EASE }}>
          <div className={cx("flex items-center gap-2.5", compact ? "mt-2.5" : "mt-4")}>
            <Flag code={code} size={compact ? 24 : 30} />
            <div className="min-w-0">
              <div className={cx("truncate font-medium tracking-[-0.02em]", compact ? "text-[15px]" : "text-[17px]")}>{c.name}</div>
              <div className="truncate text-[12px] text-faint">
                {token ? `${token} on the L1` : side === "earn" ? `${c.yieldToken ?? c.token} by ${c.yieldIssuer ?? c.issuer}` : c.token}
              </div>
            </div>
          </div>
          <div className={cx("flex items-baseline gap-1.5", compact ? "mt-3" : "mt-5")}>
            <Pct value={rate} digits={rate < 0.1 ? 2 : 1} className={cx(compact ? "text-[26px]" : "text-[34px]", "tracking-[-0.04em]")} />
            <span className="text-[12.5px] text-muted">{side === "earn" ? "yield" : "to borrow"}</span>
          </div>
        </motion.div>
      </AnimatePresence>
    </motion.div>
  );
}

/** The joint between the two blocks. */
export function Joint({ symbol = "+", className }: { symbol?: string; className?: string }) {
  return (
    <div className={cx("relative z-10 grid size-9 shrink-0 place-items-center self-center rounded-full border border-line-2 bg-bg text-[15px] text-muted", className)}>
      {symbol}
    </div>
  );
}
