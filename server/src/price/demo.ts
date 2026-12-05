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
import { feedsOf, type FeedValue, type PacketOptions, type PricePacket, type PriceSource } from "./source.ts";

const MINUTES_PER_YEAR = 525_600n;
const STATE_KEY = "demo-prices";
const CLOCK_KEY = "demo-clock";
/** How long a packet for a wallet waits for the block that carries its values. */
const CHAIN_WAIT_MS = 400;
const CHAIN_WAIT_STEPS = 15;

interface NavState {
  value: bigint;
  /** 1e18 scaled. The fund value grows by this much a year. */
  annualYield: bigint;
  /** Unix minute up to which the growth has been applied. */
  minute: number;
}

/** Starting values that do not come from demo.json: prices read from another chain. */
export interface Seeds {
  fx: Record<string, bigint>;
  nav: Record<string, { value: bigint; annualYield: bigint }>;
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
  /** First timestamp that carried the current values. */
  private changedAt = 0;
  /** A value changed and no packet has carried it yet. */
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
  async init(seeds: Seeds = { fx: {}, nav: {} }): Promise<void> {
    const defaults = JSON.parse(readFileSync(this.config.demoConfigPath, "utf8")) as DemoFile;
    const saved = JSON.parse(this.store.get(STATE_KEY) ?? "{}") as Record<string, Record<string, string>>;
    const minute = Math.floor(Date.now() / 60_000);

    for (const token of this.ctx.tokens.values()) {
      if (token.fxFeedId !== ZERO_FEED && !this.fx.has(token.fxFeedId)) {
        const fallback = defaults.fx[token.currency];
        const seed = seeds.fx[token.currency];
        const stored = saved[token.fxFeedId];
        // A token can be listed before anything knows its price. It stays without one
        // and the rest of the system goes on, instead of the server refusing to start.
        if (!stored && !fallback && seed === undefined) continue;
        this.fx.set(token.fxFeedId, {
          currency: token.currency,
          value: stored ? BigInt(stored.value!) : (seed ?? parseWad(fallback!.usdPerUnit)),
          source: stored?.source === "1" ? 1 : 0,
        });
      }
      if (token.navFeedId !== ZERO_FEED) {
        const fallback = defaults.nav[token.symbol];
        const seed = seeds.nav[token.symbol];
        const stored = saved[token.navFeedId];
        if (!stored && !fallback && !seed) continue;
        this.nav.set(token.navFeedId, {
          token,
          value: stored ? BigInt(stored.value!) : (seed?.value ?? parseWad(fallback!.value)),
          annualYield: stored ? BigInt(stored.annualYield!) : (seed?.annualYield ?? parseWad(fallback!.annualYield)),
          minute: stored ? Number(stored.minute) : minute,
        });
      }
    }

    const feedIds = [...this.fx.keys(), ...this.nav.keys()];

    // A restart must not hand out a timestamp it has used before: the chain would keep
    // the old value and this server would quote the new one. Start after everything
    // that was signed before the restart and everything the chain has accepted.
    this.lastIssued = Number(this.store.get(CLOCK_KEY) ?? 0);
    const accepted = await Promise.all(
      feedIds.map((feedId) =>
        this.ctx.publicClient.readContract({
          address: this.ctx.deployment.priceModule,
          abi: priceModuleAbi,
          functionName: "latest",
          args: [feedId],
        }),
      ),
    );
    for (const observation of accepted) this.lastIssued = Math.max(this.lastIssued, observation.timestamp);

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

  async packet(tokens: Address[], options: PacketOptions = {}): Promise<PricePacket> {
    // Fund values grow only in the server's own pushes. A packet handed to a wallet
    // repeats what the last push carried. Growing the value here would give this packet
    // a later second than the latest block, and a wallet's simulation would refuse it
    // as coming from the future until the next push.
    if (options.ahead === true) this.advance();
    // feeds nobody has given a value yet are left out, there is nothing to sign
    const feedIds = feedsOf(tokens.map((t) => this.ctx.token(t))).filter((feedId) => this.feed(feedId) !== null);
    const timestamp = await this.timestamp(options.ahead === true);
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
   * Two things pull in opposite directions.
   *
   * A wallet, and eth_call in general, runs a transaction at the time of the latest
   * block. An L1 like ours only makes a block when there is a transaction, so that time
   * can be well behind the wall clock, and a packet stamped with the wall clock is
   * refused there as coming from the future. Packets handed to others are therefore
   * never stamped ahead of the latest block.
   *
   * The server's own pushes are sent without simulation and land in a new block, so
   * they may use the wall clock (`ahead`). They are also what keeps the latest block,
   * and with it every other packet, recent.
   *
   * PriceModule keeps an observation only if it is strictly newer than the stored one.
   * So a changed value always gets a later second than anything signed before, and
   * unchanged values are never stamped earlier than the packet that introduced them.
   *
   * Between a push being signed and its block arriving, the newest values are ahead of
   * the chain for a moment. A packet for a wallet waits that moment out.
   */
  private async timestamp(ahead: boolean): Promise<number> {
    const wall = Math.floor(Date.now() / 1000) - this.config.timestampSkewSeconds;
    let chain = ahead ? 0 : Number(await this.ctx.chainTime());
    let stamp = ahead ? wall : Math.min(wall, chain);

    const earliest = this.dirty ? this.lastIssued + 1 : this.changedAt;
    if (stamp < earliest) stamp = earliest;

    // The values were introduced at a later second than the latest block: the push that
    // carries them is on its way. Wait for its block instead of handing out a packet
    // that a simulation refuses. If no block comes, hand it out anyway: sent as a real
    // transaction it is still good.
    for (let i = 0; !ahead && stamp > chain && i < CHAIN_WAIT_STEPS; i++) {
      await new Promise((resolve) => setTimeout(resolve, CHAIN_WAIT_MS));
      chain = Number((await this.ctx.latestBlock(0)).timestamp);
    }
    if (this.dirty) {
      this.changedAt = stamp;
      this.dirty = false;
    }
    if (stamp > this.lastIssued) {
      this.lastIssued = stamp;
      this.store.set(CLOCK_KEY, String(stamp));
    }

    // Several changes inside one second can push the stamp past the clock. Let it catch up.
    while (stamp > Math.floor(Date.now() / 1000)) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    return stamp;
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
