// Our own connect window on top of wagmi. Browser wallets announce themselves over
// EIP-6963 (MetaMask, Rabby, Core, Phantom, ...), phone wallets come in over
// WalletConnect with a QR code we draw ourselves. No third-party modal, no badges.
import { ArrowLeft, ArrowRight, Copy, DeviceMobile, Globe as GlobeIcon, X } from "@phosphor-icons/react";
import { AnimatePresence, motion } from "motion/react";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useConnect, useConnectors, type Connector } from "wagmi";

import { chain } from "@/lib/config";
import { explain } from "@/lib/tx";

import { EASE, useToast } from "./ui";

function Row({ icon, name, hint, onClick, busy }: { icon: React.ReactNode; name: string; hint?: string; onClick: () => void; busy?: boolean }) {
  return (
    <button onClick={onClick} disabled={busy} className="group flex w-full items-center gap-3.5 rounded-2xl px-3 py-3 text-left transition-colors hover:bg-[var(--line)] disabled:opacity-60">
      <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-xl bg-bg-2">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px]">{name}</span>
        {hint && <span className="block text-[12.5px] text-faint">{hint}</span>}
      </span>
      <ArrowRight size={16} className="text-faint opacity-0 transition-all duration-300 group-hover:translate-x-0.5 group-hover:opacity-100" />
    </button>
  );
}

export function ConnectModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const connectors = useConnectors();
  const connect = useConnect();
  const toast = useToast();
  const [pending, setPending] = useState<string | null>(null);
  const [qr, setQr] = useState<{ uri: string; img: string } | null>(null);

  useEffect(() => {
    if (!open) {
      setQr(null);
      setPending(null);
    }
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const browser = connectors.filter((c) => c.type === "injected" && c.id !== "injected");
  const generic = connectors.find((c) => c.id === "injected");
  const wc = connectors.find((c) => c.type === "walletConnect");
  const hasEthereum = typeof window !== "undefined" && "ethereum" in window;

  const go = async (c: Connector) => {
    setPending(c.uid);
    let off: (() => void) | undefined;
    if (c.type === "walletConnect") {
      const onMessage = async ({ type, data }: { type: string; data?: unknown }) => {
        if (type !== "display_uri" || typeof data !== "string") return;
        const img = await QRCode.toDataURL(data, { margin: 1, width: 480, color: { dark: "#05070d", light: "#ffffff" } });
        setQr({ uri: data, img });
      };
      c.emitter.on("message", onMessage);
      off = () => c.emitter.off("message", onMessage);
    }
    try {
      await connect.mutateAsync({ connector: c, chainId: chain.id });
      onClose();
    } catch (e) {
      toast({ title: "Not connected", body: explain(e), tone: "neg" });
      setQr(null);
    } finally {
      off?.();
      setPending(null);
    }
  };

  if (typeof document === "undefined") return null;
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-[90] grid place-items-end sm:place-items-center" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }}>
          <div className="absolute inset-0 bg-[color-mix(in_srgb,var(--bg)_60%,transparent)] backdrop-blur-md" onClick={onClose} />
          <motion.div
            role="dialog"
            aria-label="Connect a wallet"
            initial={{ y: 40, opacity: 0, scale: 0.97 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 30, opacity: 0, scale: 0.98 }}
            transition={{ duration: 0.45, ease: EASE }}
            className="relative w-full max-w-[420px] rounded-t-[28px] border border-line-2 bg-surface p-3 shadow-2xl sm:rounded-[28px]"
            style={{ paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}
          >
            <div className="flex items-center justify-between px-3 pt-2 pb-3">
              {qr ? (
                <button onClick={() => setQr(null)} className="grid size-9 place-items-center rounded-xl text-muted hover:bg-[var(--line)] hover:text-fg" aria-label="Back">
                  <ArrowLeft size={18} />
                </button>
              ) : (
                <span className="size-9" />
              )}
              <div className="text-[16px] font-medium">{qr ? "Scan with your phone" : "Connect a wallet"}</div>
              <button onClick={onClose} className="grid size-9 place-items-center rounded-xl text-muted hover:bg-[var(--line)] hover:text-fg" aria-label="Close">
                <X size={18} />
              </button>
            </div>

            <AnimatePresence mode="wait" initial={false}>
              {qr ? (
                <motion.div key="qr" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} transition={{ duration: 0.35, ease: EASE }} className="px-3 pb-3">
                  <div className="mx-auto aspect-square w-full max-w-[300px] overflow-hidden rounded-3xl bg-white p-4">
                    <img src={qr.img} alt="WalletConnect QR code" className="size-full" />
                  </div>
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(qr.uri);
                      toast({ title: "Link copied" });
                    }}
                    className="mx-auto mt-4 flex items-center gap-2 text-[13.5px] text-muted hover:text-fg"
                  >
                    <Copy size={15} /> Copy link
                  </button>
                </motion.div>
              ) : (
                <motion.div key="list" initial={{ opacity: 0, x: -20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 20 }} transition={{ duration: 0.35, ease: EASE }}>
                  {browser.length > 0 && <div className="px-3 pt-1 pb-1 text-[12.5px] text-muted">In this browser</div>}
                  {browser.map((c) => (
                    <Row key={c.uid} name={c.name} hint={pending === c.uid ? "Check your wallet" : undefined} busy={pending === c.uid} onClick={() => go(c)} icon={c.icon ? <img src={c.icon} alt="" className="size-7" /> : <GlobeIcon size={20} />} />
                  ))}
                  {browser.length === 0 && generic && hasEthereum && (
                    <Row name="Browser wallet" hint={pending === generic.uid ? "Check your wallet" : undefined} busy={pending === generic.uid} onClick={() => go(generic)} icon={<GlobeIcon size={20} />} />
                  )}
                  {wc && (
                    <>
                      <div className="px-3 pt-3 pb-1 text-[12.5px] text-muted">On your phone</div>
                      <Row name="WalletConnect" hint={pending === wc.uid ? "Preparing the code" : "Scan a QR code"} busy={pending === wc.uid} onClick={() => go(wc)} icon={<DeviceMobile size={20} className="text-accent-ink" />} />
                    </>
                  )}
                  {browser.length === 0 && !hasEthereum && !wc && <div className="px-3 py-6 text-center text-[14px] text-muted">No wallet found in this browser.</div>}
                  <div className="mt-2 border-t border-line px-3 pt-3 pb-1 text-[12.5px] text-faint">
                    New to wallets?{" "}
                    <a href="https://core.app" target="_blank" rel="noreferrer" className="link-u text-muted">
                      Get Core, the Avalanche wallet
                    </a>
                    . The Carrywall network is added for you when you connect.
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}
