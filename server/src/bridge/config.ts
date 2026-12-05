// The cross-chain rate tokens this server looks after. deploy.sh of contracts/script/bridge
// writes one file per token next to the deployment addresses, and that file is all the
// server needs: where the lock, the hub and the mint are, and where to read prices from.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { Address, Hex } from "viem";

export interface BridgedAsset {
  symbol: string;
  name: string;
  currency: string;
  l1ChainId: number;
  /** The token on the L1 and the contract that mints it. */
  token: Address;
  l1Portal: Address;
  /** The junction on C-Chain. */
  hub: Address;
  hubRpcUrl: string;
  hubChainId: number;
  hubDeployBlock: number;
  /** The lock and the wrapper on the chain the yield lives on. */
  sourcePortal: Address;
  wrapper: Address;
  sourceAsset: Address;
  sourceRpcUrl: string;
  sourceChainId: number;
  /** Chainlink feed on the source chain for the currency's dollar rate, if it is not a dollar token. */
  fxFeed: Address | null;
  marketUsdc: Hex;
  marketYen: Hex;
  pool: Hex;
}

const REQUIRED = ["symbol", "token", "l1Portal", "hub", "hubRpcUrl", "sourcePortal", "wrapper", "sourceRpcUrl"] as const;

/** Every finished bridge deployment for this L1. A file of a run that stopped half way is left out. */
export function loadBridgedAssets(chainId: number, dir = process.env.BRIDGE_DIR): BridgedAsset[] {
  const folder = dir ?? fileURLToPath(new URL("../../../packages/abi/addresses/", import.meta.url));
  if (!existsSync(folder)) return [];
  const assets: BridgedAsset[] = [];
  for (const file of readdirSync(folder).sort()) {
    if (!/^bridge-.+\.json$/.test(file)) continue;
    const raw = JSON.parse(readFileSync(`${folder}/${file}`, "utf8")) as Record<string, string>;
    if (Number(raw.l1ChainId) !== chainId) continue;
    if (REQUIRED.some((key) => !raw[key])) continue;
    assets.push({
      symbol: raw.symbol!,
      name: raw.name ?? raw.symbol!,
      currency: raw.currency ?? "USD",
      l1ChainId: chainId,
      token: raw.token as Address,
      l1Portal: raw.l1Portal as Address,
      hub: raw.hub as Address,
      hubRpcUrl: raw.hubRpcUrl!,
      hubChainId: Number(raw.hubChainId),
      hubDeployBlock: Number(raw.hubDeployBlock ?? 0),
      sourcePortal: raw.sourcePortal as Address,
      wrapper: raw.wrapper as Address,
      sourceAsset: raw.sourceAsset as Address,
      sourceRpcUrl: raw.sourceRpcUrl!,
      sourceChainId: Number(raw.sourceChainId),
      fxFeed: raw.fxFeed ? (raw.fxFeed as Address) : null,
      marketUsdc: raw.marketUsdc as Hex,
      marketYen: raw.marketYen as Hex,
      pool: raw.pool as Hex,
    });
  }
  return assets;
}
