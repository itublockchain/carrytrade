import { ArrowUpRight, Copy, PlusCircle } from "@phosphor-icons/react";
import { motion, useReducedMotion } from "motion/react";
import { useSwitchChain } from "wagmi";

import { PageHeader } from "@/components/Shell";
import { Button, EASE, Reveal, useToast } from "@/components/ui";
import { chain, CHAIN_ID, EXPLORER_URL, RPC_URL } from "@/lib/config";
import { useAccount, useBridge } from "@/lib/queries";
import { explain } from "@/lib/tx";

interface Hop {
  name: string;
  where: string;
  does: string;
}

const RATE_PATH: Hop[] = [
  { name: "aToken", where: "Source chain", does: "An Aave deposit that earns the currency's rate" },
  { name: "AaveWrapper", where: "Source chain", does: "Turns the growing balance into shares whose number never changes" },
  { name: "SourcePortal", where: "Source chain", does: "Locks the shares and sends a CCIP message" },
  { name: "HubRelay", where: "Avalanche C-Chain", does: "Passes the message on over ICM (Teleporter)" },
  { name: "L1Portal", where: "Carrywall L1", does: "Checks the mint limit and mints" },
  { name: "Rate token", where: "Carrywall L1", does: "Collateral in the carry markets" },
];

const USDC_PATH: Hop[] = [
  { name: "USDC", where: "Avalanche C-Chain", does: "Circle's USDC, 6 decimals" },
  { name: "ICTT home", where: "Avalanche C-Chain", does: "Locks USDC" },
  { name: "ICTT remote", where: "Carrywall L1", does: "Mints native USDC with the Native Minter, 18 decimals" },
  { name: "Gas and funding", where: "Carrywall L1", does: "One asset for gas, positions and lending" },
];

function Path({ hops, duration }: { hops: Hop[]; duration: number }) {
  const reduce = useReducedMotion();
  return (
    <div className="relative">
      {/* desktop: horizontal */}
      <div className="relative hidden md:block">
        <div className="absolute top-[22px] right-[8%] left-[8%] h-px bg-line-2" />
        {!reduce && (
          <motion.span
            className="absolute top-[18px] size-2.5 rounded-full bg-accent shadow-[0_0_16px_var(--accent)]"
            initial={{ left: "8%", opacity: 0 }}
            animate={{ left: ["8%", "92%"], opacity: [0, 1, 1, 0] }}
            transition={{ duration, ease: "linear", repeat: Infinity, times: [0, 0.05, 0.95, 1] }}
          />
        )}
        <div className="relative grid" style={{ gridTemplateColumns: `repeat(${hops.length}, minmax(0, 1fr))` }}>
          {hops.map((h, i) => (
            <motion.div key={h.name} initial={{ opacity: 0, y: 8 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ duration: 0.6, ease: EASE, delay: i * 0.07 }} className="px-2 text-center">
              <div className="mx-auto mb-4 grid size-11 place-items-center rounded-full border border-line-2 bg-surface">
                <span className="num text-[12px] text-muted">{i + 1}</span>
              </div>
              <div className="text-[14px]">{h.name}</div>
              <div className="mb-1.5 text-[11.5px] text-accent-ink">{h.where}</div>
            </motion.div>
          ))}
        </div>
      </div>
      {/* mobile: vertical */}
      <ol className="relative space-y-5 border-l border-line-2 pl-6 md:hidden">
        {!reduce && (
          <motion.span
            className="absolute -left-[5px] size-2.5 rounded-full bg-accent shadow-[0_0_16px_var(--accent)]"
            animate={{ top: ["0%", "96%"], opacity: [0, 1, 1, 0] }}
            transition={{ duration, ease: "linear", repeat: Infinity, times: [0, 0.05, 0.95, 1] }}
          />
        )}
        {hops.map((h, i) => (
          <li key={h.name}>
            <div className="text-[14px]">
              <span className="num mr-2 text-faint">{i + 1}</span>
              {h.name} <span className="text-[12px] text-accent-ink">· {h.where}</span>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

const EXPLORERS: Record<number, string> = {
  11155111: "https://sepolia.etherscan.io",
  43113: "https://testnet.snowtrace.io",
};
const chainExplorer = (id: number) => EXPLORERS[id] ?? EXPLORER_URL;

export default function Bridge() {
  const bridge = useBridge();
  const live = bridge.data?.assets ?? [];
  const deliveries = bridge.data?.deliveries ?? [];
  const { isConnected, chainId } = useAccount();
  const { mutateAsync: switchChain, isPending } = useSwitchChain();
  const toast = useToast();

  const addNetwork = async () => {
    try {
      if (isConnected) {
        await switchChain({ chainId: chain.id });
      } else {
        const eth = (window as unknown as { ethereum?: { request: (a: unknown) => Promise<unknown> } }).ethereum;
        if (!eth) throw new Error("No browser wallet found.");
        await eth.request({
          method: "wallet_addEthereumChain",
          params: [
            {
              chainId: `0x${CHAIN_ID.toString(16)}`,
              chainName: chain.name,
              nativeCurrency: chain.nativeCurrency,
              rpcUrls: [RPC_URL],
              blockExplorerUrls: [EXPLORER_URL],
            },
          ],
        });
      }
      toast({ title: "Carrywall is in your wallet", tone: "pos" });
    } catch (e) {
      toast({ title: "Could not add the network", body: explain(e), tone: "neg" });
    }
  };

  const copy = (v: string) => {
    navigator.clipboard.writeText(v);
    toast({ title: "Copied" });
  };

  return (
    <div>
      <PageHeader title="Bridge">How tokens reach the L1.</PageHeader>

      <p className="mb-8 text-[13.5px] text-muted">
        {live.length > 0
          ? `Live: ${live.map((a) => a.symbol).join(", ")}, an Aave deposit on Sepolia carried in through Avalanche C-Chain. USDC on the L1 is still its genesis supply.`
          : "Written and fork tested. Not live on this server yet."}
      </p>

      <Reveal>
        <section className="card mb-6 p-5 sm:p-8">
          <div className="mb-8 flex flex-wrap items-baseline justify-between gap-3">
            <h2 className="title text-[22px]">Rate tokens</h2>
          </div>
          <Path hops={RATE_PATH} duration={6} />
          {live.map((a) => (
            <div key={a.symbol} className="mt-8 border-t border-line pt-6">
              <div className="flex flex-wrap items-baseline justify-between gap-3">
                <div className="text-[15px]">
                  {a.symbol} <span className="text-muted">{a.name}</span>
                </div>
                <div className="flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
                  <a className="link-u inline-flex items-center gap-1 text-muted hover:text-fg" href={`${chainExplorer(a.source.chainId)}/address/${a.source.portal}`} target="_blank" rel="noreferrer">
                    Lock on Sepolia <ArrowUpRight size={12} />
                  </a>
                  <a className="link-u inline-flex items-center gap-1 text-muted hover:text-fg" href={`${chainExplorer(a.hub.chainId)}/address/${a.hub.address}`} target="_blank" rel="noreferrer">
                    Relay on C-Chain <ArrowUpRight size={12} />
                  </a>
                  <a className="link-u inline-flex items-center gap-1 text-muted hover:text-fg" href={`${EXPLORER_URL}/address/${a.token}`} target="_blank" rel="noreferrer">
                    Token on the L1 <ArrowUpRight size={12} />
                  </a>
                </div>
              </div>
              <div className="mt-4 text-[13px]">
                {deliveries.filter((d) => d.symbol === a.symbol).length === 0 ? (
                  <span className="text-muted">No lock has reached the L1 yet. A message takes about twenty minutes from Sepolia.</span>
                ) : (
                  <ul className="divide-y divide-line">
                    {deliveries
                      .filter((d) => d.symbol === a.symbol)
                      .slice(0, 5)
                      .map((d) => (
                        <li key={d.messageId} className="flex items-center justify-between gap-3 py-2">
                          <span className="text-muted">Lock carried to the L1</span>
                          <span className="flex gap-4">
                            <a className="link-u text-muted hover:text-fg" href={`${chainExplorer(a.hub.chainId)}/tx/${d.hubTx}`} target="_blank" rel="noreferrer">
                              C-Chain
                            </a>
                            {d.l1Tx && (
                              <a className="link-u text-muted hover:text-fg" href={`${EXPLORER_URL}/tx/${d.l1Tx}`} target="_blank" rel="noreferrer">
                                L1
                              </a>
                            )}
                          </span>
                        </li>
                      ))}
                  </ul>
                )}
              </div>
            </div>
          ))}
        </section>
      </Reveal>

      <Reveal delay={0.05}>
        <section className="card mb-10 p-5 sm:p-8">
          <div className="mb-8 flex flex-wrap items-baseline justify-between gap-3">
            <h2 className="title text-[22px]">USDC</h2>
          </div>
          <Path hops={USDC_PATH} duration={4.5} />
        </section>
      </Reveal>

      <Reveal delay={0.1}>
        <section className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_1fr]">
          <div className="card-flat min-w-0 p-5 sm:p-6">
            <h2 className="title mb-4 text-[20px]">Network</h2>
            <div className="divide-y divide-line text-[13.5px]">
              {[
                ["Name", chain.name],
                ["Chain id", String(CHAIN_ID)],
                ["RPC", RPC_URL],
                ["Currency", "USDC, 18 decimals"],
                ["Explorer", EXPLORER_URL],
              ].map(([k, v]) => (
                <div key={k} className="flex items-center justify-between gap-4 py-2.5">
                  <span className="shrink-0 text-muted">{k}</span>
                  <button onClick={() => copy(v!)} className="num group flex min-w-0 items-center gap-2 truncate text-right hover:text-accent-ink">
                    <span className="truncate">{v}</span>
                    <Copy size={13} className="shrink-0 text-faint group-hover:text-accent-ink" />
                  </button>
                </div>
              ))}
            </div>
          </div>
          <div className="card-flat flex flex-col justify-between gap-6 p-5 sm:p-6">
            <h2 className="title text-[20px]">Add Carrywall to your wallet</h2>
            <div className="flex flex-wrap gap-2">
              <Button onClick={addNetwork} disabled={isPending || (isConnected && chainId === chain.id)}>
                <PlusCircle size={17} />
                {isConnected && chainId === chain.id ? "Already on Carrywall" : isPending ? "Waiting for wallet…" : "Add network"}
              </Button>
              <Button variant="outline" href={EXPLORER_URL}>
                Explorer <ArrowUpRight size={14} />
              </Button>
            </div>
          </div>
        </section>
      </Reveal>
    </div>
  );
}
