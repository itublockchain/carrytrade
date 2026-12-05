import { ArrowSquareOut, Copy, SignOut, Wallet as WalletIcon, Warning } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { useConnect, useConnectors, useDisconnect, useSwitchChain } from "wagmi";

import { addressUrl, chain } from "@/lib/config";
import { amount, cx, n, short } from "@/lib/format";
import { useAccount, useUsdcBalance } from "@/lib/queries";
import { explain } from "@/lib/tx";

import { ConnectModal } from "./ConnectModal";
import { Button, EASE, useToast } from "./ui";

function Avatar({ address, size = 20 }: { address: string; size?: number }) {
  const h = parseInt(address.slice(2, 8), 16) % 360;
  return (
    <span
      className="inline-block shrink-0 rounded-full"
      style={{ width: size, height: size, background: `conic-gradient(from ${h}deg, #3c82f0, #9cc5f5, #0b1a3a, #3c82f0)` }}
    />
  );
}

export function ConnectButton({ size = "sm", className, label = "Connect wallet" }: { size?: "sm" | "md" | "lg"; className?: string; label?: string }) {
  const { address, isConnected, chainId } = useAccount();
  const connectors = useConnectors();
  const connect = useConnect();
  const { mutateAsync: switchChain, isPending: switching } = useSwitchChain();
  const { mutate: disconnect } = useDisconnect();
  const balance = useUsdcBalance(address);
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [modal, setModal] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);


  if (!isConnected || !address) {
    return (
      <div className={cx("relative", className)}>
        <Button size={size} onClick={() => setModal(true)} disabled={connect.isPending} className="w-full">
          <WalletIcon size={16} weight="bold" />
          {connect.isPending ? (
            "Connecting…"
          ) : label === "Connect wallet" ? (
            <>
              <span className="sm:hidden">Connect</span>
              <span className="hidden sm:inline">{label}</span>
            </>
          ) : (
            label
          )}
        </Button>
        <ConnectModal open={modal} onClose={() => setModal(false)} />
      </div>
    );
  }

  if (chainId !== chain.id) {
    return (
      <Button
        size={size}
        variant="outline"
        className={cx("text-warn", className)}
        disabled={switching}
        onClick={async () => {
          try {
            await switchChain({ chainId: chain.id });
          } catch (e) {
            toast({ title: "Could not switch network", body: explain(e), tone: "neg" });
          }
        }}
      >
        <Warning size={16} weight="bold" /> {switching ? "Switching…" : "Switch to Carrywall"}
      </Button>
    );
  }

  return (
    <div ref={ref} className={cx("relative", className)}>
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex h-9 items-center gap-2.5 rounded-[10px] border border-line-2 bg-surface/60 pr-3 pl-2 text-[13.5px] transition-colors hover:border-[var(--faint)]"
      >
        <Avatar address={address} />
        <span className="num hidden text-muted sm:inline">{balance.data !== undefined ? `${amount(n(balance.data))} USDC` : "…"}</span>
        <span className="num">{short(address)}</span>
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.25, ease: EASE }}
            className="absolute right-0 z-50 mt-2 w-72 rounded-2xl border border-line-2 bg-surface p-2 shadow-2xl"
          >
            <div className="flex items-center gap-3 px-2.5 pt-2 pb-3">
              <Avatar address={address} size={34} />
              <div className="min-w-0">
                <div className="num text-[14px]">{short(address)}</div>
                <div className="text-[12.5px] text-muted">{chain.name}</div>
              </div>
            </div>
            <div className="mx-2.5 mb-2 rounded-xl bg-bg-2 px-3 py-2.5">
              <div className="text-[12px] text-muted">Balance</div>
              <div className="num text-[20px]">
                {amount(n(balance.data ?? 0n), 4)} <span className="unit text-[14px]">USDC</span>
              </div>
            </div>
            <button
              onClick={() => {
                navigator.clipboard.writeText(address);
                toast({ title: "Address copied" });
              }}
              className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-[13.5px] text-muted hover:bg-[var(--line)] hover:text-fg"
            >
              <Copy size={16} /> Copy address
            </button>
            <a href={addressUrl(address)} target="_blank" rel="noreferrer" className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-[13.5px] text-muted hover:bg-[var(--line)] hover:text-fg">
              <ArrowSquareOut size={16} /> View in explorer
            </a>
            <button onClick={() => disconnect()} className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-[13.5px] text-muted hover:bg-[var(--line)] hover:text-fg">
              <SignOut size={16} /> Disconnect
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
