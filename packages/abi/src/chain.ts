import type { Address } from "./types.ts";

export interface ChainOptions {
  /** Chain id picked when the L1 was created. */
  id: number;
  /** RPC address given by Builder Console, or http://127.0.0.1:8545 for anvil. */
  rpcUrl: string;
  name?: string;
  /** Our own Multicall3, the chain has no pre-deployed one. */
  multicall3?: Address;
  explorerUrl?: string;
}

/**
 * Chain definition for viem and wagmi. The L1 is not in their built-in list.
 *
 * The native currency is USDC with 18 decimals. On the C-Chain USDC has 6, the bridge
 * scales it. Declaring 18 here is what makes wallets show the balance correctly, and
 * nothing in the interface ever has to deal with 6 decimals.
 */
export function carrywallChain(options: ChainOptions) {
  return {
    id: options.id,
    name: options.name ?? "Carrywall Testnet",
    nativeCurrency: { name: "USD Coin", symbol: "USDC", decimals: 18 },
    rpcUrls: { default: { http: [options.rpcUrl] } },
    ...(options.explorerUrl
      ? { blockExplorers: { default: { name: "Explorer", url: options.explorerUrl } } }
      : {}),
    ...(options.multicall3 ? { contracts: { multicall3: { address: options.multicall3 } } } : {}),
    testnet: true,
  };
}
