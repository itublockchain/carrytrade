import { marketEngineAbi, swapPoolAbi } from "@carrywall/abi";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { Address } from "viem";
import { useConnection } from "wagmi";

import { api } from "./api";
import { deployment } from "./config";
import { publicClient } from "./wagmi";

export const qk = {
  health: ["health"] as const,
  markets: ["markets"] as const,
  tokens: ["tokens"] as const,
  positions: (a?: string) => ["positions", a?.toLowerCase()] as const,
  history: (a?: string) => ["history", a?.toLowerCase()] as const,
  leaderboard: (since: number) => ["leaderboard", since] as const,
  rates: (id: string) => ["rates", id] as const,
  priceHistory: (feed: string) => ["priceHistory", feed] as const,
  pools: ["pools"] as const,
  operator: (a?: string) => ["operator", a?.toLowerCase()] as const,
  balance: (a?: string) => ["balance", a?.toLowerCase()] as const,
};

export function useHealth() {
  return useQuery({ queryKey: qk.health, queryFn: api.health, refetchInterval: 15_000 });
}

export function useMarkets() {
  return useQuery({ queryKey: qk.markets, queryFn: api.markets, refetchInterval: 12_000 });
}

export function useMarket(id: string | undefined) {
  const q = useMarkets();
  return { ...q, data: q.data?.find((m) => m.id.toLowerCase() === id?.toLowerCase()) };
}

export function useTokens() {
  return useQuery({ queryKey: qk.tokens, queryFn: api.tokens, refetchInterval: 30_000 });
}

export function usePositions(address?: string) {
  return useQuery({
    queryKey: qk.positions(address),
    queryFn: () => api.positions(address!),
    enabled: !!address,
    refetchInterval: 8_000,
  });
}

export function useHistory(address?: string) {
  return useQuery({
    queryKey: qk.history(address),
    queryFn: () => api.history(address!),
    enabled: !!address,
    refetchInterval: 20_000,
  });
}

export function useBridge() {
  return useQuery({ queryKey: ["bridge"], queryFn: api.bridge, refetchInterval: 30_000, retry: false });
}

export function useLeaderboard(since = 0) {
  return useQuery({ queryKey: qk.leaderboard(since), queryFn: () => api.leaderboard(since), refetchInterval: 30_000 });
}

export function useRates(id: string | undefined) {
  return useQuery({ queryKey: qk.rates(id ?? ""), queryFn: () => api.rates(id!), enabled: !!id, staleTime: 30_000 });
}

export function usePriceHistory(feed: string | undefined) {
  return useQuery({
    queryKey: qk.priceHistory(feed ?? ""),
    queryFn: () => api.priceHistory(feed!, 0, 2000),
    enabled: !!feed,
    staleTime: 30_000,
  });
}

/** Pool fees, read once from SwapPool. The interface prices previews with them. */
export function usePools() {
  const markets = useMarkets();
  const marketIds = (markets.data ?? []).map((m) => m.id);
  return useQuery({
    queryKey: [...qk.pools, marketIds.join(",")],
    staleTime: 30_000,
    refetchInterval: 30_000,
    queryFn: async () => {
      // A rate token's pool shares its id with the token's dollar market, the yen pool has
      // its own. Reading every market id finds the pools of tokens bridged in later too;
      // ids that are not pools come back with an empty base and are skipped.
      const ids = [...new Set([deployment.poolLira, deployment.poolYen, ...marketIds])] as `0x${string}`[];
      const pools = await Promise.all(
        ids.map((id) => publicClient.readContract({ address: deployment.swapPool, abi: swapPoolAbi, functionName: "pools", args: [id] }).catch(() => null)),
      );
      const byBase = new Map<string, { feeBps: bigint; offHoursFeeBps: bigint; reserveBase: bigint; reserveQuote: bigint }>();
      for (const p of pools) {
        if (!p) continue;
        const pool = p as unknown as { base: Address; feeBps: number; offHoursFeeBps: number; reserveBase: bigint; reserveQuote: bigint };
        if (/^0x0+$/.test(pool.base)) continue;
        byBase.set(pool.base.toLowerCase(), {
          feeBps: BigInt(pool.feeBps),
          offHoursFeeBps: BigInt(pool.offHoursFeeBps),
          reserveBase: pool.reserveBase,
          reserveQuote: pool.reserveQuote,
        });
      }
      return byBase;
    },
  });
}

/** Whether the router may act for the account in MarketEngine. */
export function useOperator(address?: Address) {
  return useQuery({
    queryKey: qk.operator(address),
    enabled: !!address,
    queryFn: () =>
      publicClient.readContract({
        address: deployment.marketEngine,
        abi: marketEngineAbi,
        functionName: "isOperator",
        args: [address!, deployment.carryRouter],
      }),
  });
}

/** Native USDC balance on the L1. */
export function useUsdcBalance(address?: Address) {
  return useQuery({
    queryKey: qk.balance(address),
    enabled: !!address,
    refetchInterval: 10_000,
    queryFn: () => publicClient.getBalance({ address: address! }),
  });
}

export function useAccount() {
  const c = useConnection();
  return { address: c.address as Address | undefined, isConnected: c.status === "connected", chainId: c.chainId, status: c.status };
}

/**
 * After a transaction the server's indexer needs a block or two to see it. Refresh now
 * and again a little later, so lists never stay one step behind the chain.
 */
export function refreshAfterWrite(qc: QueryClient, keys: ReadonlyArray<readonly unknown[]>) {
  const run = () => keys.forEach((queryKey) => qc.invalidateQueries({ queryKey }));
  run();
  setTimeout(run, 2500);
  setTimeout(run, 6000);
}
