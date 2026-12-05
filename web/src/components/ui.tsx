import NumberFlow, { type Format } from "@number-flow/react";
import { Moon, Sun } from "@phosphor-icons/react";
import { motion, useInView, useReducedMotion } from "motion/react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type CSSProperties,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { Link } from "react-router-dom";

import { cx } from "@/lib/format";

export const EASE = [0.16, 1, 0.3, 1] as const;

/* ---------------------------------------------------------------- logo */

export function Logo({ className, mark = false }: { className?: string; mark?: boolean }) {
  return (
    <span className={cx("inline-flex items-center gap-2.5", className)}>
      <svg viewBox="0 0 32 32" className="size-7 shrink-0" aria-hidden>
        <rect width="32" height="32" rx="9" fill="var(--accent)" />
        <path d="M6.5 19.5c3.2-7.2 6.3-7.2 9.5 0s6.3 7.2 9.5 0" fill="none" stroke="white" strokeWidth="2.4" strokeLinecap="round" />
        <circle cx="16" cy="10.5" r="2.1" fill="white" />
      </svg>
      {!mark && (
        <span className="text-[17px] leading-none font-medium tracking-[-0.03em]">
          carrytrade
        </span>
      )}
    </span>
  );
}

/* ---------------------------------------------------------------- buttons */

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "ghost" | "outline" | "danger";
  size?: "sm" | "md" | "lg";
  to?: string;
  href?: string;
};

export function Button({ variant = "primary", size = "md", className, to, href, children, ...rest }: BtnProps) {
  const cls = cx(
    "relative inline-flex items-center justify-center gap-2 font-medium whitespace-nowrap select-none",
    "transition-[transform,background-color,border-color,color,opacity] duration-200 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45",
    size === "sm" && "h-9 rounded-[10px] px-3.5 text-[13.5px]",
    size === "md" && "h-11 rounded-xl px-5 text-[14.5px]",
    size === "lg" && "h-[52px] rounded-[14px] px-6 text-[15.5px]",
    variant === "primary" &&
      "bg-accent text-white shadow-[inset_0_1px_0_rgba(255,255,255,.28),0_10px_30px_-12px_var(--accent)] hover:brightness-110",
    variant === "ghost" && "text-muted hover:text-fg hover:bg-[var(--line)]",
    variant === "outline" && "border border-line-2 text-fg hover:border-[var(--faint)] bg-surface/40",
    variant === "danger" && "border border-[color-mix(in_srgb,var(--neg)_40%,transparent)] text-neg hover:bg-[color-mix(in_srgb,var(--neg)_10%,transparent)]",
    className,
  );
  if (to) return <Link to={to} className={cls}>{children}</Link>;
  if (href) return <a href={href} target="_blank" rel="noreferrer" className={cls}>{children}</a>;
  return (
    <button className={cls} {...rest}>
      {children}
    </button>
  );
}

/* ---------------------------------------------------------------- numbers */

export function Num({
  value,
  format,
  suffix,
  prefix,
  className,
  style,
}: {
  value: number;
  format?: Format;
  suffix?: string;
  prefix?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const reduce = useReducedMotion();
  const safe = Number.isFinite(value) ? value : 0;
  return (
    <NumberFlow
      locales="en-US"
      value={safe}
      format={format ?? { maximumFractionDigits: 2 }}
      suffix={suffix}
      prefix={prefix}
      animated={!reduce}
      willChange
      className={cx("num", className)}
      style={style}
      transformTiming={{ duration: 650, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }}
      spinTiming={{ duration: 650, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }}
    />
  );
}

/** A percentage given as a fraction, unit dimmed. */
export function Pct({ value, digits = 2, className, signed }: { value: number; digits?: number; className?: string; signed?: boolean }) {
  return (
    <span className={cx("inline-flex items-baseline", className)}>
      <Num value={value * 100} format={{ minimumFractionDigits: digits, maximumFractionDigits: digits, signDisplay: signed ? "exceptZero" : "auto" }} />
      <span className="unit ml-[0.04em]">%</span>
    </span>
  );
}

/* ---------------------------------------------------------------- reveal */

export function Reveal({
  children,
  delay = 0,
  y = 18,
  className,
  as = "div",
}: {
  children: ReactNode;
  delay?: number;
  y?: number;
  className?: string;
  as?: "div" | "section" | "li" | "span";
}) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: "-8% 0px -8% 0px" });
  const reduce = useReducedMotion();
  const M = motion[as] as typeof motion.div;
  return (
    <M
      ref={ref}
      className={className}
      initial={reduce ? false : { opacity: 0, y, filter: "blur(6px)" }}
      animate={inView ? { opacity: 1, y: 0, filter: "blur(0px)" } : undefined}
      transition={{ duration: 0.9, ease: EASE, delay }}
    >
      {children}
    </M>
  );
}

/** Headline that rises line by line out of a mask. */
export function Lines({ lines, className, delay = 0, lineClassName }: { lines: ReactNode[]; className?: string; delay?: number; lineClassName?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: "-5% 0px" });
  const reduce = useReducedMotion();
  return (
    <div ref={ref} className={className}>
      {lines.map((line, i) => (
        <span key={i} className="block overflow-hidden pb-[0.08em] -mb-[0.08em]">
          <motion.span
            className={cx("block", lineClassName)}
            initial={reduce ? false : { y: "108%" }}
            animate={inView ? { y: "0%" } : undefined}
            transition={{ duration: 1.05, ease: EASE, delay: delay + i * 0.08 }}
          >
            {line}
          </motion.span>
        </span>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- spotlight */

export function useSpotlight<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const onMouseMove = useCallback((e: React.MouseEvent) => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    el.style.setProperty("--mx", `${e.clientX - r.left}px`);
    el.style.setProperty("--my", `${e.clientY - r.top}px`);
  }, []);
  return { ref, onMouseMove };
}

/* ---------------------------------------------------------------- theme */

const ThemeCtx = createContext<{ dark: boolean; toggle: () => void }>({ dark: true, toggle: () => {} });
export const useTheme = () => useContext(ThemeCtx);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#05070d" : "#ffffff");
    try {
      localStorage.setItem("ct-theme", dark ? "dark" : "light");
    } catch {
      /* private mode */
    }
  }, [dark]);
  // The whole page cross-fades between themes. View Transitions where available,
  // otherwise a short color transition on every element.
  const toggle = useCallback(() => {
    const root = document.documentElement;
    const next = !root.classList.contains("dark");
    const apply = () => {
      flushSync(() => setDark(next));
      root.classList.toggle("dark", next);
    };
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return apply();
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    if (doc.startViewTransition) {
      doc.startViewTransition(apply);
      return;
    }
    root.classList.add("theme-fade");
    apply();
    window.setTimeout(() => root.classList.remove("theme-fade"), 650);
  }, []);
  return <ThemeCtx.Provider value={{ dark, toggle }}>{children}</ThemeCtx.Provider>;
}

export function ThemeToggle({ className }: { className?: string }) {
  const { dark, toggle } = useTheme();
  return (
    <button
      onClick={toggle}
      aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
      className={cx("relative grid size-9 place-items-center rounded-[10px] text-muted transition-colors hover:bg-[var(--line)] hover:text-fg", className)}
      style={{ viewTransitionName: "theme-toggle" }}
    >
      <motion.span key={dark ? "d" : "l"} initial={{ rotate: -120, opacity: 0, scale: 0.5 }} animate={{ rotate: 0, opacity: 1, scale: 1 }} transition={{ type: "spring", stiffness: 260, damping: 14 }}>
        {dark ? <Moon size={17} /> : <Sun size={17} />}
      </motion.span>
    </button>
  );
}

/* ---------------------------------------------------------------- segmented */

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  id,
  className,
  size = "md",
}: {
  value: T;
  options: Array<{ value: T; label: ReactNode; disabled?: boolean }>;
  onChange: (v: T) => void;
  id: string;
  className?: string;
  size?: "sm" | "md";
}) {
  return (
    <div className={cx("inline-flex rounded-xl border border-line bg-bg-2 p-1", className)} role="tablist">
      {options.map((o) => (
        <button
          key={o.value}
          role="tab"
          aria-selected={o.value === value}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
          className={cx(
            "relative rounded-[9px] font-medium transition-colors disabled:opacity-40",
            size === "md" ? "h-9 px-3.5 text-[13.5px]" : "h-7 px-2.5 text-[12.5px]",
            o.value === value ? "text-fg" : "text-muted hover:text-fg",
          )}
        >
          {o.value === value && (
            <motion.span layoutId={`seg-${id}`} className="absolute inset-0 rounded-[9px] border border-line-2 bg-surface shadow-sm" transition={{ type: "spring", bounce: 0, duration: 0.45 }} />
          )}
          <span className="relative">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

/* ---------------------------------------------------------------- stat */

export function Stat({ label, children, sub, className }: { label: ReactNode; children: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <div className={cx("min-w-0", className)}>
      <div className="mb-1.5 text-[12.5px] text-muted">{label}</div>
      <div className="text-[22px] leading-none tracking-[-0.02em] text-fg">{children}</div>
      {sub && <div className="mt-1.5 text-[12.5px] text-faint">{sub}</div>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <span className={cx("skeleton inline-block h-4 w-16 align-middle", className)} />;
}

/* ---------------------------------------------------------------- health */

export function HealthMeter({ value, className }: { value: number; className?: string }) {
  // 1.0 → liquidation, 2.0 and above → comfortable
  const clamped = Number.isFinite(value) ? Math.max(0, Math.min(1, (value - 0.9) / 1.1)) : 1;
  const tone = !Number.isFinite(value) || value >= 1.2 ? "var(--pos)" : value >= 1.05 ? "var(--warn)" : "var(--neg)";
  return (
    <div className={cx("relative h-1.5 w-full overflow-hidden rounded-full bg-[var(--line)]", className)}>
      <motion.div
        className="absolute inset-y-0 left-0 rounded-full"
        style={{ background: tone }}
        initial={false}
        animate={{ width: `${clamped * 100}%` }}
        transition={{ duration: 0.8, ease: EASE }}
      />
      <span className="absolute inset-y-0 w-px bg-[var(--fg)] opacity-40" style={{ left: `${(0.1 / 1.1) * 100}%` }} />
    </div>
  );
}

/* ---------------------------------------------------------------- toasts */

export interface Toast {
  id: number;
  title: string;
  body?: ReactNode;
  tone?: "default" | "pos" | "neg";
}
const ToastCtx = createContext<(t: Omit<Toast, "id">) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((t: Omit<Toast, "id">) => {
    const id = Date.now() + Math.random();
    setToasts((all) => [...all.slice(-3), { ...t, id }]);
    setTimeout(() => setToasts((all) => all.filter((x) => x.id !== id)), 6500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[80] flex flex-col items-center gap-2 px-4 sm:inset-x-auto sm:right-5 sm:bottom-5 sm:items-end">
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout
            initial={{ opacity: 0, y: 16, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.5, ease: EASE }}
            className="pointer-events-auto w-full max-w-[360px] rounded-2xl border border-line-2 bg-surface/95 px-4 py-3 shadow-2xl backdrop-blur-md"
          >
            <div className="flex items-center gap-2 text-[14px] font-medium">
              {t.title}
            </div>
            {t.body && <div className="mt-1 text-[13px] text-muted">{t.body}</div>}
          </motion.div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/* ---------------------------------------------------------------- misc */

export function Dot(_: { tone?: "accent" | "pos" | "warn" | "neg" | "faint" }) {
  return null;
}

export function Flag({ code, size = 22 }: { code: string; size?: number }) {
  // simple circular currency marks, drawn, not emoji
  const palettes: Record<string, [string, string]> = {
    TRY: ["#e30a17", "#ffffff"],
    BRL: ["#009b3a", "#ffdf00"],
    MXN: ["#006847", "#ce1126"],
    USD: ["#2f74ea", "#ffffff"],
    JPY: ["#ffffff", "#bc002d"],
    EUR: ["#003399", "#ffcc00"],
  };
  const [bg, fg] = palettes[code] ?? ["var(--surface-2)", "var(--fg)"];
  const glyph: Record<string, string> = { TRY: "₺", BRL: "R$", MXN: "$", USD: "$", JPY: "¥", EUR: "€" };
  return (
    <span
      className="inline-grid shrink-0 place-items-center rounded-full font-medium ring-1 ring-[var(--line-2)]"
      style={{ width: size, height: size, background: bg, color: fg, fontSize: size * (glyph[code]?.length === 2 ? 0.36 : 0.5) }}
      aria-hidden
    >
      {glyph[code] ?? code[0]}
    </span>
  );
}
