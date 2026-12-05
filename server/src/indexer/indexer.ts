import { eventsAbi, marketEngineAbi } from "@carrywall/abi";
import { parseEventLogs, type Address, type Hex } from "viem";

import type { ChainContext } from "../chain.ts";
import type { Store } from "../db.ts";
import { logger, type Logger } from "../log.ts";
import { Loop } from "../loop.ts";

/** Blocks asked for in one eth_getLogs call. */
const RANGE = 2_000n;

/** Events that change one address's position, and the argument that names the address. */
const POSITION_EVENTS: Record<string, string> = {
  Supply: "onBehalf",
  Withdraw: "onBehalf",
  SupplyCollateral: "onBehalf",
  WithdrawCollateral: "onBehalf",
  Borrow: "onBehalf",
  Repay: "onBehalf",
  Liquidate: "borrower",
  BadDebt: "borrower",
  BadDebtCovered: "borrower",
};

/** Events that are about an address without changing an engine position. */
const ACCOUNT_EVENTS: Record<string, string> = {
  PositionOpened: "user",
  PositionClosed: "user",
  OperatorSet: "owner",
};

const MARKET_EVENTS = new Set(["MarketCreated", "RiskParamsSet", "MarketPausedSet", "Accrue"]);

function plain(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  }
  return value;
}

/**
 * Reads every event of the protocol from the last processed block on and writes it to
 * SQLite. Events are stored as they are. Markets and positions are not rebuilt from
 * event arithmetic: an event only marks them as changed and their current state is
 * read from the engine, so the share math lives in one place, on chain.
 */
export class Indexer {
  private readonly log: Logger;
  private readonly addresses: Address[];
  /** The pass that is running, or the last one that ran. */
  private active: Promise<void> = Promise.resolve();
  /** A pass that is waiting for the active one to finish. */
  private queued: Promise<void> | null = null;
  private readonly loop: Loop;
  private feeRecipient: Address | null = null;
  /** Head of the chain at the last pass. */
  head = 0n;

  private readonly ctx: ChainContext;
  private readonly store: Store;

  constructor(ctx: ChainContext, store: Store, quiet = false) {
    this.ctx = ctx;
    this.store = store;
    this.log = logger("indexer", quiet);
    const d = ctx.deployment;
    this.addresses = [d.marketEngine, d.priceModule, d.registry, d.swapPool, d.carryRouter];
    this.loop = new Loop(
      () => this.sync(),
      (error) => this.log.error("pass failed", error),
    );
  }

  start(intervalMs: number): void {
    this.loop.start(intervalMs);
  }

  stop(): Promise<void> {
    return this.loop.stop();
  }

  /** Block the next pass starts from. */
  nextBlock(): bigint {
    return BigInt(this.store.nextBlock() ?? this.ctx.deployment.startBlock);
  }

  /**
   * Processes everything up to the head of the chain. When this returns, every block
   * that existed at the time of the call is in the database: a call that arrives while
   * a pass is running waits for a pass of its own, and calls that arrive together share one.
   */
  sync(): Promise<void> {
    if (this.queued) return this.queued;
    const run = async () => {
      this.queued = null;
      await this.pass();
    };
    const next = this.active.then(run, run);
    this.queued = next;
    this.active = next.catch(() => undefined);
    return next;
  }

  private async pass(): Promise<void> {
    // One request per idle pass. It also refreshes the copy of the latest block that the
    // API and the liquidator read the chain's time from.
    this.head = (await this.ctx.latestBlock(0)).number;
    let from = this.nextBlock();
    while (from <= this.head) {
      const to = from + RANGE - 1n < this.head ? from + RANGE - 1n : this.head;
      await this.range(from, to);
      from = to + 1n;
    }
  }

  private async range(from: bigint, to: bigint): Promise<void> {
    const raw = await this.ctx.publicClient.getLogs({ address: this.addresses, fromBlock: from, toBlock: to });
    const logs = parseEventLogs({ abi: eventsAbi, logs: raw, strict: false });

    const timestamps = new Map<bigint, number>();
    for (const blockNumber of new Set(logs.map((l) => l.blockNumber))) {
      const block = await this.ctx.publicClient.getBlock({ blockNumber });
      timestamps.set(blockNumber, Number(block.timestamp));
    }

    const dirtyMarkets = new Set<Hex>();
    const dirtyPositions = new Map<string, { id: Hex; account: Address }>();
    const touch = (id: Hex, account: Address) => dirtyPositions.set(`${id}:${account.toLowerCase()}`, { id, account });

    // Fee shares are minted to the fee recipient on every accrual.
    if (logs.some((l) => l.eventName === "Accrue" || l.eventName === "FeeRecipientSet") || !this.feeRecipient) {
      this.feeRecipient = await this.ctx.publicClient.readContract({
        address: this.ctx.deployment.marketEngine,
        abi: marketEngineAbi,
        functionName: "feeRecipient",
      });
    }

    const rows = logs.map((l) => {
      const args = (l.args ?? {}) as Record<string, unknown>;
      const name = l.eventName as string;
      const marketId = (args.id ?? args.marketId ?? args.poolId ?? null) as Hex | null;
      let account: Address | null = null;

      if (name in POSITION_EVENTS && marketId) {
        account = args[POSITION_EVENTS[name]!] as Address;
        touch(marketId, account);
        dirtyMarkets.add(marketId);
      } else if (name in ACCOUNT_EVENTS) {
        account = args[ACCOUNT_EVENTS[name]!] as Address;
      } else if (MARKET_EVENTS.has(name) && marketId) {
        dirtyMarkets.add(marketId);
        if (name === "Accrue" && BigInt(args.feeShares as bigint) > 0n) touch(marketId, this.feeRecipient!);
      }

      return {
        block: Number(l.blockNumber),
        logIndex: l.logIndex,
        txHash: l.transactionHash,
        address: l.address.toLowerCase(),
        name,
        marketId,
        account: account ? account.toLowerCase() : null,
        args: plain(args) as Record<string, unknown>,
        timestamp: timestamps.get(l.blockNumber)!,
      };
    });

    // Current state of everything an event touched, read before the batch is committed.
    const markets = await this.readMarkets([...dirtyMarkets]);
    const positions = await this.readPositions([...dirtyPositions.values()]);

    this.store.transaction(() => {
      for (const row of rows) {
        this.store.insertEvent(row);
        if (row.name === "PriceUpdated") {
          this.store.insertPrice({
            feedId: String(row.args.feedId),
            timestamp: Number(row.args.timestamp),
            value: BigInt(String(row.args.value)),
            source: Number(row.args.source),
          });
        }
      }
      for (const m of markets) this.store.upsertMarket(m);
      for (const p of positions) this.store.upsertPosition(p);
      this.store.setNextBlock(Number(to) + 1);
    });

    if (rows.length > 0) this.log.info(`blocks ${from} to ${to}`, { events: rows.length });
  }

  private async readMarkets(ids: Hex[]) {
    const engine = { address: this.ctx.deployment.marketEngine, abi: marketEngineAbi } as const;
    return Promise.all(
      ids.map(async (id) => {
        const [c, s] = await Promise.all([
          this.ctx.publicClient.readContract({ ...engine, functionName: "config", args: [id] }),
          this.ctx.publicClient.readContract({ ...engine, functionName: "state", args: [id] }),
        ]);
        return {
          id,
          collateral: c.collateral.toLowerCase(),
          debt: c.debt.toLowerCase(),
          rateModel: c.rateModel.toLowerCase(),
          ltv: c.ltv,
          lltv: c.lltv,
          liqBonus: c.liqBonus,
          closeFactor: c.closeFactor,
          weekendHaircut: c.weekendHaircut,
          protocolFeeBps: BigInt(c.protocolFeeBps),
          borrowCap: c.borrowCap,
          permissioned: c.permissioned,
          paused: c.paused,
          totalSupplyAssets: s.totalSupplyAssets,
          totalSupplyShares: s.totalSupplyShares,
          totalBorrowAssets: s.totalBorrowAssets,
          totalBorrowShares: s.totalBorrowShares,
          totalCollateral: s.totalCollateral,
          lastAccrual: s.lastAccrual,
        };
      }),
    );
  }

  private async readPositions(items: Array<{ id: Hex; account: Address }>) {
    return Promise.all(
      items.map(async ({ id, account }) => {
        const p = await this.ctx.publicClient.readContract({
          address: this.ctx.deployment.marketEngine,
          abi: marketEngineAbi,
          functionName: "position",
          args: [id, account],
        });
        return {
          marketId: id,
          account: account.toLowerCase(),
          supplyShares: p.supplyShares,
          borrowShares: p.borrowShares,
          collateral: p.collateral,
        };
      }),
    );
  }
}
