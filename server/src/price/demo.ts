import { readFileSync } from "node:fs";

import { priceModuleAbi } from "@carrywall/abi";
import { WAD, mulDivDown, parseWad } from "@carrywall/math";
import type { Address, Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";

import { ZERO_FEED, type ChainContext, type TokenInfo } from "../chain.ts";
import type { Config } from "../config.ts";
import type { Store } from "../db.ts";
import { BadRequest } from "../errors.ts";
import { signPayload, updateDigest, type Update } from "./payload.ts";
import { feedsOf, type FeedValue, type PricePacket, type PriceSource } from "./source.ts";

const MINUTES_PER_YEAR = 525_600n;
const STATE_KEY = "demo-prices";

interface NavState {
  value: bigint;
  /** 1e18 scaled. The fund value grows by this much a year. */
  annualYield: bigint;
  /** Unix minute up to which the growth has been applied. */
  minute: number;
}

interface DemoFile {
  fx: Record<string, { usdPerUnit: string }>;
  nav: Record<string, { value: string; annualYield: string }>;
}

/**
 * Demo price source. Keeps one FX rate per currency and one fund value per rate token
 * in memory and signs them on request.
 *  - The FX rate is set from the demo panel.
 *  - The fund value grows every minute by the small step that adds up to its annual yield.
 * The state is saved, so a restart does not reset the prices.
 */
export class DemoPriceSource implements PriceSource {
  private readonly fx = new Map<Hex, FeedValue & { currency: string }>();
  private readonly nav = new Map<Hex, NavState & { token: TokenInfo }>();
  private readonly maxJump = new Map<Hex, bigint>();
  /** Highest timestamp signed so far. */
  private lastIssued = 0;
  /** A value changed after `lastIssued` was signed. */
  private dirty = true;

  private readonly ctx: ChainContext;
  private readonly config: Config;
  private readonly store: Store;
  private readonly signer: PrivateKeyAccount;

  constructor(ctx: ChainContext, config: Config, store: Store, signer: PrivateKeyAccount) {
    this.ctx = ctx;
    this.config = config;
    this.store = store;
    this.signer = signer;
  }

  /** Reads the saved state or the defaults of demo.json, and checks the setup on chain. */
  async init(): Promise<void> {
    const defaults = JSON.parse(readFileSync(this.config.demoConfigPath, "utf8")) as DemoFile;
    const saved = JSON.parse(this.store.get(STATE_KEY) ?? "{}") as Record<string, Record<string, string>>;
    const minute = Math.floor(Date.now() / 60_000);

    for (const token of this.ctx.tokens.values()) {
      if (token.fxFeedId !== ZERO_FEED && !this.fx.has(token.fxFeedId)) {
        const fallback = defaults.fx[token.currency];
        const stored = saved[token.fxFeedId];
        if (!stored && !fallback) throw new Error(`demo.json has no FX rate for ${token.currency}`);
        this.fx.set(token.fxFeedId, {
          currency: token.currency,
          value: stored ? BigInt(stored.value!) : parseWad(fallback!.usdPerUnit),
          source: stored?.source === "1" ? 1 : 0,
        });
      }
      if (token.navFeedId !== ZERO_FEED) {
        const fallback = defaults.nav[token.symbol];
        const stored = saved[token.navFeedId];
        if (!stored && !fallback) throw new Error(`demo.json has no fund value for ${token.symbol}`);
        this.nav.set(token.navFeedId, {
          token,
          value: stored ? BigInt(stored.value!) : parseWad(fallback!.value),
          annualYield: stored ? BigInt(stored.annualYield!) : parseWad(fallback!.annualYield),
          minute: stored ? Number(stored.minute) : minute,
        });
      }
    }

    const feedIds = [...this.fx.keys(), ...this.nav.keys()];
    const limits = await Promise.all(
      feedIds.map((feedId) =>
        this.ctx.publicClient.readContract({
          address: this.ctx.deployment.priceModule,
          abi: priceModuleAbi,
          functionName: "maxJumpOf",
          args: [feedId],
        }),
      ),
    );
    feedIds.forEach((feedId, i) => this.maxJump.set(feedId, limits[i]!));

    // Fail at start, not at the first transaction, if this key cannot sign for the chain.
    const probe: Update = { feedId: feedIds[0] ?? ZERO_FEED, value: 1n, timestamp: 1, source: 0 };
    const [onChainDigest, isSigner] = await Promise.all([
      this.ctx.publicClient.readContract({
        address: this.ctx.deployment.priceModule,
        abi: priceModuleAbi,
        functionName: "digest",
        args: [probe],
      }),
      this.ctx.publicClient.readContract({
        address: this.ctx.deployment.priceModule,
        abi: priceModuleAbi,
        functionName: "isSigner",
        args: [this.signer.address],
      }),
    ]);
    if (onChainDigest !== updateDigest(this.config.chainId, this.ctx.deployment.priceModule, probe)) {
      throw new Error("The digest computed here differs from PriceModule.digest. The ABI package is out of date.");
    }
    if (!isSigner) {
      throw new Error(
        `PRICE_SIGNER_KEY is ${this.signer.address}, which PriceModule does not accept. Deploy with PRICE_SIGNER=${this.signer.address} or call setSigner.`,
      );
    }
    this.advance();
    this.save();
  }

  get signerAddress(): Address {
    return this.signer.address;
  }

  // ---- PriceSource

  async packet(tokens: Address[]): Promise<PricePacket> {
    this.advance();
    const feedIds = feedsOf(tokens.map((t) => this.ctx.token(t)));
    const timestamp = await this.timestamp();
    const updates: Update[] = feedIds.map((feedId) => {
      const value = this.feed(feedId)!;
      return { feedId, value: value.value, timestamp, source: value.source };
    });
    if (updates.length === 0) return { payload: "0x", timestamp, updates };
    const payload = await signPayload(this.signer, this.config.chainId, this.ctx.deployment.priceModule, updates);
    return { payload, timestamp, updates };
  }

  feed(feedId: Hex): FeedValue | null {
    const fx = this.fx.get(feedId);
    if (fx) return { value: fx.value, source: fx.source };
    const nav = this.nav.get(feedId);
    if (nav) return { value: nav.value, source: 0 };
    return null;
  }

  annualYield(token: Address): bigint | null {
    const info = this.ctx.token(token);
    return this.nav.get(info.navFeedId)?.annualYield ?? null;
  }

  // ---- demo panel

  /** Sets what one unit of a currency is worth in dollars, and optionally the source. */
  setFx(currency: string, usdPerUnit: bigint | null, source: 0 | 1 | null): void {
    const entry = [...this.fx.entries()].find(([, v]) => v.currency === currency.toUpperCase());
    if (!entry) throw new BadRequest(`No FX feed for currency "${currency}". Known: ${this.currencies().join(", ")}`);
    const [feedId, state] = entry;
    if (usdPerUnit !== null) {
      if (usdPerUnit <= 0n) throw new BadRequest("The rate has to be positive");
      this.checkJump(feedId, state.value, usdPerUnit);
      state.value = usdPerUnit;
    }
    if (source !== null) state.source = source;
    this.dirty = true;
    this.save();
  }

  /** Sets the fund value or the annual yield of a rate token, by symbol or address. */
  setNav(token: string, value: bigint | null, annualYield: bigint | null): void {
    const entry = [...this.nav.entries()].find(
      ([, v]) => v.token.symbol.toLowerCase() === token.toLowerCase() || v.token.address.toLowerCase() === token.toLowerCase(),
    );
    if (!entry) throw new BadRequest(`No fund value feed for token "${token}"`);
    const [feedId, state] = entry;
    this.advance();
    if (value !== null) {
      if (value <= 0n) throw new BadRequest("The fund value has to be positive");
      this.checkJump(feedId, state.value, value);
      state.value = value;
    }
    if (annualYield !== null) {
      if (annualYield < 0n || annualYield > 10n * WAD) throw new BadRequest("The annual yield has to be between 0 and 1000%");
      state.annualYield = annualYield;
    }
    this.dirty = true;
    this.save();
  }

  currencies(): string[] {
    return [...this.fx.values()].map((v) => v.currency);
  }

  // ---- internals

  /**
   * PriceModule refuses an update that moves a feed by more than its limit. A larger
   * move has to be made in steps, each one pushed before the next.
   */
  private checkJump(feedId: Hex, from: bigint, to: bigint): void {
    const limit = this.maxJump.get(feedId) ?? 0n;
    if (limit === 0n) return;
    const diff = to > from ? to - from : from - to;
    // a tenth of headroom: the value on chain can lag the one here by a small step
    if (diff * WAD > from * ((limit * 9n) / 10n)) {
      const percent = Number((limit * 90n) / WAD);
      throw new BadRequest(`One update can move this feed by at most ${percent}%. Move it in steps.`);
    }
  }

  /** Applies the per minute growth of every fund value up to the current minute. */
  private advance(): void {
    const minute = Math.floor(Date.now() / 60_000);
    for (const state of this.nav.values()) {
      const elapsed = minute - state.minute;
      if (elapsed <= 0) continue;
      const step = WAD + state.annualYield / MINUTES_PER_YEAR;
      state.value = mulDivDown(state.value, pow(step, BigInt(elapsed)), WAD);
      state.minute = minute;
      this.dirty = true;
    }
  }

  /**
   * Timestamp for the next packet.
   *
   * Baseline: wall clock minus a small margin, but never behind the chain. On a live
   * network the next block is stamped with about the wall clock, so the price is
   * neither in its future nor stale. On a local chain whose time was moved forward the
   * block time wins.
   *
   * PriceModule keeps an observation only if it is strictly newer than the stored one,
   * and timestamps are whole seconds. So a changed value must get a later second than
   * anything signed before, or the chain would silently keep the old value. If that
   * second has not started yet, wait for it: at most two changes fit into one second.
   */
  private async timestamp(): Promise<number> {
    for (;;) {
      const wall = Math.floor(Date.now() / 1000);
      const chain = Number(await this.ctx.chainTime());
      let stamp = Math.max(wall - this.config.timestampSkewSeconds, chain, this.lastIssued);
      if (this.dirty && stamp <= this.lastIssued) stamp = this.lastIssued + 1;

      const latestSafe = Math.max(wall - 1, chain);
      if (stamp > latestSafe && stamp > this.lastIssued && this.lastIssued !== 0) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        continue;
      }
      this.lastIssued = stamp;
      this.dirty = false;
      return stamp;
    }
  }

  private save(): void {
    const state: Record<string, Record<string, string>> = {};
    for (const [feedId, v] of this.fx) state[feedId] = { value: v.value.toString(), source: String(v.source) };
    for (const [feedId, v] of this.nav) {
      state[feedId] = { value: v.value.toString(), annualYield: v.annualYield.toString(), minute: String(v.minute) };
    }
    this.store.set(STATE_KEY, JSON.stringify(state));
  }
}

/** base^exponent for 1e18 scaled numbers, by squaring. */
function pow(base: bigint, exponent: bigint): bigint {
  let result = WAD;
  let b = base;
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = mulDivDown(result, b, WAD);
    b = mulDivDown(b, b, WAD);
    e >>= 1n;
  }
  return result;
}
