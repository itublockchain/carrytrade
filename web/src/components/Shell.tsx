import {
  ArrowsLeftRight,
  BookOpen,
  ChartLineUp,
  Coins,
  DotsThree,
  GlobeHemisphereEast,
  Stack,
  Trophy,
  Wallet,
} from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router-dom";

import { EXPLORER_URL } from "@/lib/config";
import { ago, cx } from "@/lib/format";
import { useHealth } from "@/lib/queries";

import { ConnectButton } from "./Wallet";
import { EASE, Logo, ThemeToggle } from "./ui";

/** Bottom tabs on phones: the four things people do most. */
const APP_NAV = [
  { to: "/carry", label: "Carry", icon: ArrowsLeftRight },
  { to: "/markets", label: "Markets", icon: GlobeHemisphereEast },
  { to: "/positions", label: "Positions", icon: Wallet },
  { to: "/lend", label: "Lend", icon: Coins },
];

/** The sidebar on wider screens, grouped by what you came to do. */
const GROUPS = [
  {
    label: "Trade",
    items: [
      { to: "/carry", label: "Carry", icon: ArrowsLeftRight },
      { to: "/positions", label: "Positions", icon: Wallet },
    ],
  },
  {
    label: "Earn",
    items: [
      { to: "/lend", label: "Lend", icon: Coins },
      { to: "/index", label: "Carry Index", icon: Stack },
    ],
  },
  {
    label: "Explore",
    items: [
      { to: "/markets", label: "Markets", icon: GlobeHemisphereEast },
      { to: "/bridge", label: "Bridge", icon: ChartLineUp },
    ],
  },
];

export function NetworkStatus({ className }: { className?: string }) {
  const health = useHealth();
  const ok = health.data?.ok;
  return (
    <a
      href={EXPLORER_URL}
      target="_blank"
      rel="noreferrer"
      className={cx("inline-flex items-center gap-2 text-[12px] text-muted hover:text-fg", className)}
      title="Live state of the Carrywall L1"
    >
      <span className="tabular">
        {health.data ? `Block ${health.data.head}` : "Connecting"}
        {health.data?.lastPriceTimestamp ? ` · price ${ago(health.data.lastPriceTimestamp)}` : ""}
      </span>
    </a>
  );
}

function RailItem({ to, label, icon: Icon }: { to: string; label: string; icon: typeof Wallet }) {
  return (
    <NavLink to={to} className={({ isActive }) => cx("group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-[14.5px] transition-colors", isActive ? "text-fg" : "text-muted hover:text-fg")}>
      {({ isActive }) => (
        <>
          {isActive && (
            <motion.span layoutId="rail" className="absolute inset-0 rounded-xl bg-accent-soft" transition={{ type: "spring", bounce: 0, duration: 0.45 }}>
              <span className="absolute top-2 bottom-2 left-0 w-[3px] rounded-full bg-accent" />
            </motion.span>
          )}
          <Icon size={19} weight={isActive ? "fill" : "regular"} className={cx("relative transition-colors", isActive ? "text-accent-ink" : "")} />
          <span className="relative">{label}</span>
        </>
      )}
    </NavLink>
  );
}

export function AppShell() {
  const [more, setMore] = useState(false);
  const { pathname } = useLocation();
  useEffect(() => setMore(false), [pathname]);
  return (
    <div className="min-h-dvh pb-24 lg:pb-0">
      {/* sidebar */}
      <aside className="fixed inset-y-0 left-0 z-40 hidden w-[248px] flex-col border-r border-line bg-bg-2/60 px-4 py-5 backdrop-blur-xl lg:flex">
        <Link to="/" className="mb-8 px-2">
          <Logo />
        </Link>
        <nav className="flex flex-1 flex-col gap-6">
          {GROUPS.map((g) => (
            <div key={g.label}>
              <div className="mb-1.5 px-3 text-[12.5px] text-faint">{g.label}</div>
              <div className="flex flex-col gap-0.5">
                {g.items.map((it) => (
                  <RailItem key={it.to} {...it} />
                ))}
              </div>
            </div>
          ))}
        </nav>
        <div className="flex flex-col gap-1 border-t border-line pt-4">
          <RailItem to="/docs" label="Docs" icon={BookOpen} />
          <div className="mt-2 flex items-center justify-between px-3">
            <NetworkStatus />
            <ThemeToggle />
          </div>
        </div>
      </aside>

      <div className="lg:pl-[248px]">
      {/* top bar: logo on phones, wallet everywhere */}
      <header className="sticky top-0 z-30 border-b border-line bg-bg/75 backdrop-blur-xl lg:border-b-0 lg:bg-transparent lg:backdrop-blur-none">
        <div className="mx-auto flex h-16 max-w-[1240px] items-center gap-3 px-4 sm:px-6 lg:px-10">
          <Link to="/" className="shrink-0 lg:hidden">
            <Logo />
          </Link>
          <div className="ml-auto flex items-center gap-2">
            <ThemeToggle className="lg:hidden" />
            <ConnectButton />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1240px] px-4 pt-4 sm:px-6 lg:px-10 lg:pt-2">
        <Outlet />
      </main>

      <footer className="mx-auto mt-24 hidden max-w-[1240px] px-10 py-6 text-[12.5px] text-faint lg:block">Testnet. Tokens, prices and liquidity are test values. Not audited.</footer>
      </div>

      {/* mobile tab bar */}
      <nav className="fixed inset-x-3 bottom-3 z-40 flex items-center justify-between rounded-2xl border border-line-2 bg-surface/85 px-1.5 py-1.5 shadow-2xl backdrop-blur-xl lg:hidden" style={{ paddingBottom: "max(6px, env(safe-area-inset-bottom))" }}>
        {APP_NAV.map((n) => (
          <NavLink key={n.to} to={n.to} className={({ isActive }) => cx("relative flex flex-1 flex-col items-center gap-0.5 rounded-xl py-1.5 text-[10.5px]", isActive ? "text-fg" : "text-muted")}>
            {({ isActive }) => (
              <>
                {isActive && <motion.span layoutId="tab-nav" className="absolute inset-0 rounded-xl bg-[var(--line)]" transition={{ type: "spring", bounce: 0, duration: 0.4 }} />}
                <n.icon size={20} weight={isActive ? "fill" : "regular"} className="relative" />
                <span className="relative">{n.label}</span>
              </>
            )}
          </NavLink>
        ))}
        <button onClick={() => setMore((m) => !m)} className={cx("relative flex flex-1 flex-col items-center gap-0.5 rounded-xl py-1.5 text-[10.5px]", more ? "text-fg" : "text-muted")}>
          <DotsThree size={20} weight="bold" />
          <span>More</span>
        </button>
      </nav>
      <AnimatePresence>
        {more && (
          <>
            <motion.div className="fixed inset-0 z-30 bg-[color-mix(in_srgb,var(--bg)_55%,transparent)] backdrop-blur-sm lg:hidden" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setMore(false)} />
            <motion.div
              initial={{ y: 20, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: 16, opacity: 0 }}
              transition={{ duration: 0.35, ease: EASE }}
              className="fixed inset-x-3 bottom-[84px] z-40 rounded-2xl border border-line-2 bg-surface p-2 shadow-2xl lg:hidden"
              onClick={() => setMore(false)}
            >
              {[...GROUPS.flatMap((g) => g.items).filter((i) => !APP_NAV.some((a) => a.to === i.to)), { to: "/docs", label: "Docs", icon: BookOpen }].map((it) => (
                <RailItem key={it.to} {...it} />
              ))}
              <div className="mt-1 flex items-center justify-between border-t border-line px-3 pt-2">
                <NetworkStatus />
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
}

export function PageHeader({ title, children, aside }: { eyebrow?: ReactNode; title: ReactNode; children?: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-4 sm:mb-8 md:flex-row md:items-end md:justify-between">
      <div className="max-w-2xl">
        <h1 className="text-[22px] font-medium tracking-[-0.02em] sm:text-[24px]">{title}</h1>
        {children && <p className="mt-1 text-[14px] text-muted">{children}</p>}
      </div>
      {aside}
    </div>
  );
}
