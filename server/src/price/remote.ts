// Prices of bridged rate tokens, read where they are made.
//
// The fund value of a bridged token is what one share of its wrapper is worth on the
// source chain, and that number is on that chain for anyone to read. Its currency's
// dollar rate comes from a Chainlink feed. This reader fetches both and hands them to
// the price source, which signs them like every other price. The values are not chosen
// here, only carried.
import { createPublicClient, http, parseAbi, type PublicClient } from "viem";

import type { BridgedAsset } from "../bridge/config.ts";
import { logger } from "../log.ts";
import { Loop } from "../loop.ts";
import type { DemoPriceSource, Seeds } from "./demo.ts";
import type { PricePusher } from "./pusher.ts";

const wrapperAbi = parseAbi([
  "function rate() view returns (uint256)",
  "function pool() view returns (address)",
  "function underlying() view returns (address)",
]);
const aaveAbi = parseAbi([
  "function getReserveData(address asset) view returns ((uint256 configuration, uint128 liquidityIndex, uint128 currentLiquidityRate, uint128 variableBorrowIndex, uint128 currentVariableBorrowRate, uint128 currentStableBorrowRate, uint40 lastUpdateTimestamp, uint16 id, address aTokenAddress, address stableDebtTokenAddress, address variableDebtTokenAddress, address interestRateStrategyAddress, uint128 accruedToTreasury, uint128 unbacked, uint128 isolationModeTotalDebt))",
]);
const feedAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function decimals() view returns (uint8)",
]);

export interface Reading {
  symbol: string;
  currency: string;
  /** Value of one share in its own currency, 1e18 scaled. */
  nav: bigint;
  /** What Aave pays suppliers right now, a year, 1e18 scaled. */
  annualYield: bigint;
  /** Dollars per unit of the currency, 1e18 scaled. Null for a dollar token. */
  fx: bigint | null;
}

const clients = new Map<string, PublicClient>();
function clientOf(rpcUrl: string): PublicClient {
  let client = clients.get(rpcUrl);
  if (!client) {
    client = createPublicClient({ transport: http(rpcUrl, { batch: { wait: 20 }, retryCount: 5, retryDelay: 500 }) });
    clients.set(rpcUrl, client);
  }
  return client;
}

/** Scales a Chainlink answer with `decimals` decimals to 1e18. */
export function toWad(answer: bigint, decimals: number): bigint {
  return decimals <= 18 ? answer * 10n ** BigInt(18 - decimals) : answer / 10n ** BigInt(decimals - 18);
}

export async function read(asset: BridgedAsset): Promise<Reading> {
  const client = clientOf(asset.sourceRpcUrl);
  const [nav, pool, underlying] = await Promise.all([
    client.readContract({ address: asset.wrapper, abi: wrapperAbi, functionName: "rate" }),
    client.readContract({ address: asset.wrapper, abi: wrapperAbi, functionName: "pool" }),
    client.readContract({ address: asset.wrapper, abi: wrapperAbi, functionName: "underlying" }),
  ]);
  const reserve = await client.readContract({ address: pool, abi: aaveAbi, functionName: "getReserveData", args: [underlying] });

  let fx: bigint | null = null;
  if (asset.fxFeed) {
    const [round, decimals] = await Promise.all([
      client.readContract({ address: asset.fxFeed, abi: feedAbi, functionName: "latestRoundData" }),
      client.readContract({ address: asset.fxFeed, abi: feedAbi, functionName: "decimals" }),
    ]);
    if (round[1] <= 0n) throw new Error(`The ${asset.currency} feed answered ${round[1]}`);
    fx = toWad(round[1], decimals);
  }
  // Aave quotes rates with 27 decimals
  return { symbol: asset.symbol, currency: asset.currency, nav, annualYield: reserve.currentLiquidityRate / 10n ** 9n, fx };
}

/** First readings, as the starting values of the price source. */
export async function readSeeds(assets: BridgedAsset[]): Promise<Seeds> {
  const seeds: Seeds = { fx: {}, nav: {} };
  for (const asset of assets) {
    try {
      const reading = await read(asset);
      seeds.nav[reading.symbol] = { value: reading.nav, annualYield: reading.annualYield };
      if (reading.fx !== null) seeds.fx[reading.currency] = reading.fx;
    } catch (error) {
      // a source chain that does not answer must not keep the server from starting
      logger("remote").error(`no starting prices for ${asset.symbol}`, error);
    }
  }
  return seeds;
}

export class RemoteFeeds {
  private readonly assets: BridgedAsset[];
  private readonly demo: DemoPriceSource;
  private readonly pusher: PricePusher;
  private readonly log;
  private readonly loop: Loop;

  constructor(assets: BridgedAsset[], demo: DemoPriceSource, pusher: PricePusher, quiet = false) {
    this.assets = assets;
    this.demo = demo;
    this.pusher = pusher;
    this.log = logger("remote", quiet);
    this.loop = new Loop(
      () => this.run(),
      (error) => this.log.error("pass failed", error),
    );
  }

  start(intervalMs: number): void {
    if (intervalMs > 0 && this.assets.length > 0) this.loop.start(intervalMs);
  }

  stop(): Promise<void> {
    return this.loop.stop();
  }

  /** Reads every bridged token's prices and writes them to the chain right away. */
  async run(): Promise<Reading[]> {
    const readings: Reading[] = [];
    for (const asset of this.assets) {
      try {
        const reading = await read(asset);
        this.demo.setNav(reading.symbol, reading.nav, reading.annualYield);
        if (reading.fx !== null) this.demo.setFx(reading.currency, reading.fx, null);
        readings.push(reading);
      } catch (error) {
        // one source that is down, or a move past the jump limit, must not stop the others
        this.log.error(`could not carry the prices of ${asset.symbol}`, error);
      }
    }
    // The new values go to the chain now. Until they are there, a packet for a wallet
    // would carry a later second than the latest block.
    if (readings.length > 0) await this.pusher.push();
    return readings;
  }
}
