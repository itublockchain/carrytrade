import { WAD, price as tokenPrice } from "@carrywall/math";
import type { Address, Hex } from "viem";

import { ZERO_FEED, type ChainContext, type TokenInfo } from "../chain.ts";
import type { Update } from "./payload.ts";

export interface FeedValue {
  value: bigint;
  source: 0 | 1;
}

export interface TokenPrice {
  token: Address;
  /** Dollar price of one whole token, 1e18 scaled. */
  price: bigint;
  nav: bigint;
  fx: bigint;
  /** True while the FX feed is on its off-hours source. */
  offHours: boolean;
}

export interface PricePacket {
  /** "0x" when none of the tokens has a feed. The contracts skip an empty payload. */
  payload: Hex;
  timestamp: number;
  updates: Update[];
}

/**
 * Where signed prices come from. The interface and the liquidator call the same
 * methods in demo and in live mode and get a packet of the same shape.
 */
export interface PacketOptions {
  /**
   * Stamp the packet with the wall clock instead of holding it at the latest block.
   * Only for transactions that are sent without simulating them first.
   */
  ahead?: boolean;
}

export interface PriceSource {
  /** Signed payload covering the feeds of these tokens. */
  packet(tokens: Address[], options?: PacketOptions): Promise<PricePacket>;
  /** Latest value of a feed, unsigned. Null if the source has never seen it. */
  feed(feedId: Hex): FeedValue | null;
  /** Annual yield of a rate token, 1e18 scaled. Null if the source cannot tell. */
  annualYield(token: Address): bigint | null;
}

/** Feed ids a set of tokens needs, without duplicates. */
export function feedsOf(tokens: TokenInfo[]): Hex[] {
  const ids = new Set<Hex>();
  for (const t of tokens) {
    if (t.navFeedId !== ZERO_FEED) ids.add(t.navFeedId);
    if (t.fxFeedId !== ZERO_FEED) ids.add(t.fxFeedId);
  }
  return [...ids];
}

/** nav x fx, exactly as PriceModule computes it. A missing feed id counts as 1. */
export function priceOf(source: PriceSource, token: TokenInfo): TokenPrice {
  const nav = token.navFeedId === ZERO_FEED ? { value: WAD, source: 0 as const } : source.feed(token.navFeedId);
  const fx = token.fxFeedId === ZERO_FEED ? { value: WAD, source: 0 as const } : source.feed(token.fxFeedId);
  if (!nav || !fx) throw new Error(`No price for ${token.symbol} yet`);
  return {
    token: token.address,
    price: tokenPrice(nav.value, fx.value),
    nav: nav.value,
    fx: fx.value,
    offHours: token.fxFeedId !== ZERO_FEED && fx.source === 1,
  };
}

/** False for a token that is listed but has not been given a price yet, like one that was just bridged in. */
export function hasPrice(source: PriceSource, token: TokenInfo): boolean {
  return (
    (token.navFeedId === ZERO_FEED || source.feed(token.navFeedId) !== null) &&
    (token.fxFeedId === ZERO_FEED || source.feed(token.fxFeedId) !== null)
  );
}

export function pricesOf(source: PriceSource, ctx: ChainContext): Map<string, TokenPrice> {
  const prices = new Map<string, TokenPrice>();
  for (const token of ctx.tokens.values()) prices.set(token.address.toLowerCase(), priceOf(source, token));
  return prices;
}
