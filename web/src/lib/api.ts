// The server's API. Amounts arrive as decimal strings and become bigint here, so
// everything past this file works with the same 1e18 numbers as the contracts.
import type { Hex } from "viem";

import { API_URL } from "./config";

export interface TokenRef {
  address: `0x${string}`;
  symbol: string;
  name: string;
  currency: string;
  isFunding: boolean;
}

export interface TokenPrice {
  token: `0x${string}`;
  price: bigint;
  nav: bigint;
  fx: bigint;
  offHours: boolean;
}

export interface Curve {
  base: bigint;
  slope1: bigint;
  kink: bigint;
  slope2: bigint;
}

export interface Market {
  id: Hex;
  collateral: TokenRef;
  debt: TokenRef;
  rateModel: string;
  ltv: bigint;
  lltv: bigint;
  liqBonus: bigint;
  closeFactor: bigint;
  weekendHaircut: bigint;
  protocolFeeBps: bigint;
  borrowCap: bigint;
  permissioned: boolean;
  paused: boolean;
  totalSupplyAssets: bigint;
  totalSupplyShares: bigint;
  totalBorrowAssets: bigint;
  totalBorrowShares: bigint;
  totalCollateral: bigint;
  lastAccrual: number;
  utilization: bigint;
  borrowRate: bigint;
  supplyRate: bigint;
  curve: Curve;
  priceCollateral: TokenPrice;
  priceDebt: TokenPrice;
  collateralYield: bigint | null;
}

export interface TokenCard extends TokenRef, Omit<TokenPrice, "token"> {
  issuer: string;
  permissioned: boolean;
  paused: boolean;
  mintCap: bigint;
  minted: bigint;
  dailyInflowCap: bigint;
  annualYield: bigint | null;
}

export interface Position {
  marketId: Hex;
  account: string;
  supplyShares: bigint;
  borrowShares: bigint;
  collateral: bigint;
  supplyAssets: bigint;
  debt: bigint;
  collateralValue: bigint;
  debtValue: bigint;
  healthFactor: bigint;
  liqPrice: bigint;
  liquidatable: boolean;
  market: Market;
}

export interface ChainEvent {
  block: number;
  logIndex: number;
  txHash: Hex;
  address: string;
  name: string;
  marketId: string | null;
  account: string | null;
  args: Record<string, string>;
  timestamp: number;
}

export interface LeaderRow {
  rank: number;
  account: string;
  deposited: bigint;
  withdrawn: bigint;
  opens: number;
  closes: number;
  openEquity: bigint;
  profit: bigint;
  return: bigint;
  positions: Array<{
    marketId: string;
    earns: string;
    borrows: string | null;
    collateralValue: bigint;
    debtValue: bigint;
    healthFactor: bigint;
  }>;
}

export interface Health {
  ok: boolean;
  mode: "demo" | "live";
  chainId: number;
  head: string;
  lastIndexedBlock: string;
  lastPriceTimestamp: number;
  events: number;
  priceSigner: string | null;
  liquidator: string | null;
}

export interface PricePacket {
  payload: Hex;
  prices: Record<string, TokenPrice>;
}

export interface RatePoint {
  block: number;
  timestamp: number;
  rate: bigint;
  interest: bigint;
}

export interface PricePoint {
  feedId: string;
  timestamp: number;
  value: bigint;
  source: number;
}

export interface BridgeInfo {
  assets: Array<{
    symbol: string;
    name: string;
    currency: string;
    token: `0x${string}`;
    l1Portal: `0x${string}`;
    hub: { chainId: number; address: `0x${string}` };
    source: { chainId: number; portal: `0x${string}`; wrapper: `0x${string}`; asset: `0x${string}` };
    markets: { usdc: Hex; yen: Hex };
    pool: Hex;
  }>;
  deliveries: Array<{ symbol: string; messageId: Hex; hubTx: Hex; l1Tx: Hex | null; at: number }>;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function get<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((body as { error?: string }).error ?? `Request failed (${res.status})`, res.status);
  return body as T;
}

const BIG_KEYS = new Set([
  "ltv", "lltv", "liqBonus", "closeFactor", "weekendHaircut", "protocolFeeBps", "borrowCap",
  "totalSupplyAssets", "totalSupplyShares", "totalBorrowAssets", "totalBorrowShares", "totalCollateral",
  "utilization", "borrowRate", "supplyRate", "base", "slope1", "kink", "slope2",
  "price", "nav", "fx", "collateralYield", "annualYield", "mintCap", "minted", "dailyInflowCap",
  "supplyShares", "borrowShares", "collateral", "supplyAssets", "debt", "collateralValue", "debtValue",
  "healthFactor", "liqPrice", "deposited", "withdrawn", "openEquity", "profit", "return", "rate", "interest", "value",
]);

/** Turns the decimal strings of known amount fields into bigint, deeply. */
function revive<T>(value: unknown): T {
  if (Array.isArray(value)) return value.map((v) => revive(v)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (BIG_KEYS.has(k) && typeof v === "string" && /^-?\d+$/.test(v)) out[k] = BigInt(v);
      else if (k === "args") out[k] = v;
      else out[k] = revive(v);
    }
    return out as T;
  }
  return value as T;
}

export const api = {
  health: () => get<Health>("/health"),
  markets: async () => revive<Market[]>(await get("/markets")),
  tokens: async () => revive<TokenCard[]>(await get("/tokens")),
  positions: async (address: string) => revive<Position[]>(await get(`/positions/${address}`)),
  history: (address: string, limit = 100) => get<ChainEvent[]>(`/history/${address}?limit=${limit}`),
  /** Bridged rate tokens and the locks carried to the L1. 404 on servers without the bridge. */
  bridge: () => get<BridgeInfo>("/bridge"),
  leaderboard: async (since = 0) => revive<LeaderRow[]>(await get(`/leaderboard?since=${since}`)),
  rates: async (marketId: string, limit = 300) => revive<RatePoint[]>(await get(`/markets/${marketId}/rates?limit=${limit}`)),
  priceHistory: async (feed: string, since = 0, limit = 500) =>
    revive<PricePoint[]>(await get(`/prices/history?feed=${feed}&since=${since}&limit=${limit}`)),
  /** Fetch right before a transaction, never cache it. */
  price: async (tokens: string[]) => revive<PricePacket>(await get(`/price?tokens=${tokens.join(",")}`)),

  admin: {
    fx: (token: string, body: { currency: string; unitsPerUsd?: string; source?: "market" | "offHours" }) =>
      get<{ ok: boolean; txHash: Hex | null }>("/admin/fx", {
        method: "POST",
        headers: { "content-type": "application/json", "x-admin-token": token },
        body: JSON.stringify(body),
      }),
    nav: (token: string, body: { token: string; annualYield?: string; value?: string }) =>
      get<{ ok: boolean; txHash: Hex | null }>("/admin/nav", {
        method: "POST",
        headers: { "content-type": "application/json", "x-admin-token": token },
        body: JSON.stringify(body),
      }),
    liquidate: (token: string) =>
      get<{ ok: boolean; liquidations: unknown[] }>("/admin/liquidate", {
        method: "POST",
        headers: { "x-admin-token": token },
      }),
    push: (token: string) =>
      get<{ ok: boolean; txHash: Hex | null }>("/admin/push", { method: "POST", headers: { "x-admin-token": token } }),
  },
};
