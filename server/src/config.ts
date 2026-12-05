import type { Hex } from "viem";

export type Mode = "demo" | "live";

export interface Config {
  rpcUrl: string;
  chainId: number;
  /** demo: this server signs prices. live: it relays a provider's signed packets. */
  mode: Mode;
  port: number;
  dbPath: string;
  /** Secret for the /admin endpoints. They are closed without it, and in live mode. */
  adminToken: string | null;
  /** Signs price updates. Never holds a balance on chain. */
  priceSignerKey: Hex | null;
  /** Sends liquidations and price pushes. Kept apart from the signing key. */
  liquidatorKey: Hex | null;
  corsOrigin: string;
  indexerIntervalMs: number;
  liquidatorIntervalMs: number;
  /** How often the stored on-chain prices are refreshed. 0 turns the pushes off. */
  pricePushIntervalMs: number;
  /** Where live mode fetches signed packets from. */
  priceUpstreamUrl: string | null;
  demoConfigPath: string;
  /** Seconds taken off the wall clock when stamping a price, so it is never in the chain's future. */
  timestampSkewSeconds: number;
  /** Native USDC the liquidator keeps unwrapped for gas, in whole USDC. */
  liquidatorGasReserve: bigint;
  /** How long the latest block is reused before the chain is asked again. Saves RPC calls. */
  chainTimeTtlMs: number;
  /** How often locks waiting on the hub chain are carried to the L1. 0 turns it off. */
  relayerIntervalMs: number;
  /** How often prices of bridged tokens are read from their source chain. 0 turns it off. */
  remoteFeedIntervalMs: number;
  /** Service that aggregates validator signatures for Warp messages. */
  aggregatorUrl: string;
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`Missing environment variable ${name}. See server/.env.example.`);
  return value;
}

function integer(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer, got "${raw}"`);
  return value;
}

function key(env: NodeJS.ProcessEnv, name: string): Hex | null {
  const raw = env[name];
  if (!raw) return null;
  const value = raw.startsWith("0x") ? raw : `0x${raw}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) throw new Error(`${name} is not a 32 byte hex private key`);
  return value as Hex;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mode = (env.MODE ?? "demo") as Mode;
  if (mode !== "demo" && mode !== "live") throw new Error(`MODE must be "demo" or "live", got "${env.MODE}"`);

  const config: Config = {
    rpcUrl: required(env, "RPC_URL"),
    chainId: integer(env, "CHAIN_ID", Number.NaN),
    mode,
    port: integer(env, "PORT", 8787),
    dbPath: env.DB_PATH ?? "./data/carrywall.db",
    adminToken: env.ADMIN_TOKEN || null,
    priceSignerKey: key(env, "PRICE_SIGNER_KEY"),
    liquidatorKey: key(env, "LIQUIDATOR_KEY"),
    corsOrigin: env.CORS_ORIGIN ?? "*",
    indexerIntervalMs: integer(env, "INDEXER_INTERVAL_MS", 2_000),
    liquidatorIntervalMs: integer(env, "LIQUIDATOR_INTERVAL_MS", 3_000),
    pricePushIntervalMs: integer(env, "PRICE_PUSH_INTERVAL_MS", 60_000),
    priceUpstreamUrl: env.PRICE_UPSTREAM_URL || null,
    demoConfigPath: env.DEMO_CONFIG ?? new URL("../demo.json", import.meta.url).pathname,
    timestampSkewSeconds: integer(env, "PRICE_TIMESTAMP_SKEW", 2),
    liquidatorGasReserve: BigInt(integer(env, "LIQUIDATOR_GAS_RESERVE", 5)),
    chainTimeTtlMs: integer(env, "CHAIN_TIME_TTL_MS", 2_000),
    relayerIntervalMs: integer(env, "RELAYER_INTERVAL_MS", 15_000),
    remoteFeedIntervalMs: integer(env, "REMOTE_FEED_INTERVAL_MS", 300_000),
    aggregatorUrl: env.AGGREGATOR_URL || "https://glacier-api.avax.network/v1/signatureAggregator/fuji/aggregateSignatures",
  };

  if (Number.isNaN(config.chainId)) throw new Error("Missing environment variable CHAIN_ID. See server/.env.example.");
  if (mode === "demo" && !config.priceSignerKey) {
    throw new Error("MODE=demo needs PRICE_SIGNER_KEY: in the demo this server is the price signer.");
  }
  if (mode === "live" && !config.priceUpstreamUrl) {
    throw new Error("MODE=live needs PRICE_UPSTREAM_URL: the provider this server relays packets from.");
  }
  if (config.priceSignerKey && config.priceSignerKey === config.liquidatorKey) {
    throw new Error("PRICE_SIGNER_KEY and LIQUIDATOR_KEY must be two different keys.");
  }
  return config;
}
