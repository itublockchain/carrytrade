import { carrywallChain, getDeployment } from "@carrywall/abi";

export const API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? "https://api.carrytrade.fi";
export const CHAIN_ID = Number(import.meta.env.VITE_CHAIN_ID ?? 818718);
export const RPC_URL = (import.meta.env.VITE_RPC_URL as string | undefined) ?? `${API_URL}/rpc`;
export const EXPLORER_URL = `${API_URL}/explorer`;

export const deployment = getDeployment(CHAIN_ID);

export const chain = carrywallChain({
  id: CHAIN_ID,
  rpcUrl: RPC_URL,
  name: CHAIN_ID === 818718 ? "Carrywall L1" : "Carrywall Local",
  multicall3: deployment.multicall3,
  explorerUrl: EXPLORER_URL,
});

/** Slippage the interface allows on open and close, out of 1000. */
export const SLIPPAGE_PER_MILLE = 5n;

export const txUrl = (hash: string) => `${EXPLORER_URL}/tx/${hash}`;
export const addressUrl = (address: string) => `${EXPLORER_URL}/address/${address}`;
