import type { Address, Hex } from "viem";

import type { ChainContext } from "../chain.ts";
import type { Config } from "../config.ts";
import type { Store } from "../db.ts";
import { Unavailable } from "../errors.ts";
import type { Update } from "./payload.ts";
import { feedsOf, type FeedValue, type PacketOptions, type PricePacket, type PriceSource } from "./source.ts";

interface UpstreamPacket {
  payload: Hex;
  updates: Array<{ feedId: Hex; value: string; timestamp: number; source: 0 | 1 }>;
}

/**
 * Live price source. The packet signed by the price provider is passed on as it is,
 * this server signs nothing.
 *
 * Expects PRICE_UPSTREAM_URL to answer GET ?feeds=<id>,<id> with
 *   { "payload": "0x...", "updates": [{ "feedId", "value", "timestamp", "source" }] }
 * where payload is abi.encode(Update[], bytes[]) for PriceModule. No provider is
 * connected yet, so this path has only been exercised against a stub.
 */
export class LivePriceSource implements PriceSource {
  private readonly latest = new Map<Hex, FeedValue>();

  private readonly ctx: ChainContext;
  private readonly config: Config;
  private readonly store: Store;

  constructor(ctx: ChainContext, config: Config, store: Store) {
    this.ctx = ctx;
    this.config = config;
    this.store = store;
  }

  /** The provider stamps its own packets, so the options do not apply. */
  async packet(tokens: Address[], _options?: PacketOptions): Promise<PricePacket> {
    const feedIds = feedsOf(tokens.map((t) => this.ctx.token(t)));
    if (feedIds.length === 0) return { payload: "0x", timestamp: Math.floor(Date.now() / 1000), updates: [] };

    const url = new URL(this.config.priceUpstreamUrl!);
    url.searchParams.set("feeds", feedIds.join(","));
    let body: UpstreamPacket;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
      if (!response.ok) throw new Error(`status ${response.status}`);
      body = (await response.json()) as UpstreamPacket;
    } catch (error) {
      throw new Unavailable(`The price provider did not answer: ${(error as Error).message}`);
    }

    const updates: Update[] = body.updates.map((u) => ({
      feedId: u.feedId,
      value: BigInt(u.value),
      timestamp: u.timestamp,
      source: u.source,
    }));
    for (const u of updates) this.latest.set(u.feedId, { value: u.value, source: u.source });
    const timestamp = updates.reduce((max, u) => Math.max(max, u.timestamp), 0);
    return { payload: body.payload, timestamp, updates };
  }

  /** The last value relayed, or the last one seen on chain by the indexer. */
  feed(feedId: Hex): FeedValue | null {
    const relayed = this.latest.get(feedId);
    if (relayed) return relayed;
    const indexed = this.store.latestPrice(feedId);
    return indexed ? { value: indexed.value, source: indexed.source === 1 ? 1 : 0 } : null;
  }

  /** In live mode the yield is measured from the fund value history, see api/yield.ts. */
  annualYield(): bigint | null {
    return null;
  }
}
