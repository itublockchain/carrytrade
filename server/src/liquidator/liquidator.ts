import { marketEngineAbi, mockTokenAbi, swapPoolAbi, wusdcAbi } from "@carrywall/abi";
import { BPS, WAD, mulDivDown } from "@carrywall/math";
import { maxUint256, parseEventLogs, zeroAddress, type Address, type Hex } from "viem";

import type { ChainContext } from "../chain.ts";
import type { Config } from "../config.ts";
import { withHeadroom } from "../gas.ts";
import type { Store } from "../db.ts";
import { Unavailable } from "../errors.ts";
import type { Indexer } from "../indexer/indexer.ts";
import { logger, type Logger } from "../log.ts";
import { Loop } from "../loop.ts";
import type { PriceSource } from "../price/source.ts";
import { marketView, positionView, type MarketView, type PositionView } from "../views.ts";

export interface LiquidationResult {
  marketId: string;
  borrower: string;
  healthFactor: string;
  repaid?: string;
  seized?: string;
  txHash?: Hex;
  /** Why nothing was sent, when nothing was sent. */
  skipped?: string;
}

/**
 * The team's liquidator. Open source on purpose: anyone can run a copy, liquidation is
 * open to everybody and the premium goes to whoever is first.
 *
 * One pass:
 *  1. take every position with debt from the indexer's database
 *  2. compute its health factor with the current prices, using @carrywall/math
 *  3. for the ones below 1, attach the price packet and call liquidate
 *  4. sell the seized collateral in the SwapPool back into the debt unit, so there is
 *     money for the next liquidation
 */
export class Liquidator {
  private readonly log: Logger;
  private readonly loop: Loop;
  private busy = false;
  private prepared = false;

  private readonly ctx: ChainContext;
  private readonly config: Config;
  private readonly store: Store;
  private readonly source: PriceSource;
  private readonly indexer: Indexer;

  constructor(ctx: ChainContext, config: Config, store: Store, source: PriceSource, indexer: Indexer, quiet = false) {
    this.ctx = ctx;
    this.config = config;
    this.store = store;
    this.source = source;
    this.indexer = indexer;
    this.log = logger("liquidator", quiet);
    this.loop = new Loop(
      () => this.run({ sync: false }),
      (error) => this.log.error("pass failed", error),
    );
  }

  get enabled(): boolean {
    return this.ctx.wallet !== null;
  }

  get address(): Address | null {
    return this.ctx.wallet?.account.address ?? null;
  }

  start(intervalMs: number): void {
    if (!this.enabled) {
      this.log.warn("no LIQUIDATOR_KEY, the liquidator is off");
      return;
    }
    this.loop.start(intervalMs);
  }

  stop(): Promise<void> {
    return this.loop.stop();
  }

  /**
   * One pass over every borrower. Returns what it did for each unhealthy position.
   *
   * The pass on the timer works from the indexer's database and the server's own prices
   * and makes no request to the chain unless it finds something to liquidate. A pass
   * asked for by hand brings the database up to date first.
   */
  async run(options: { sync?: boolean } = {}): Promise<LiquidationResult[]> {
    if (!this.ctx.wallet) throw new Unavailable("No LIQUIDATOR_KEY: this server cannot liquidate.");
    if (this.busy) return [];
    this.busy = true;
    try {
      await this.prepare();
      if (options.sync !== false) await this.indexer.sync();
      if (this.store.borrowers().length === 0) return [];

      const now = Number(await this.ctx.chainTime());
      const views = new Map<string, MarketView>();
      const results: LiquidationResult[] = [];
      for (const position of this.store.borrowers()) {
        let market = views.get(position.marketId);
        if (!market) {
          const row = this.store.market(position.marketId);
          if (!row) continue;
          market = await marketView(this.ctx, this.store, this.source, row, now);
          views.set(position.marketId, market);
        }
        const view = positionView(market, position);
        if (!view.liquidatable) continue;
        results.push(await this.liquidate(market, view));
      }
      if (results.some((r) => r.txHash)) await this.indexer.sync();
      return results;
    } finally {
      this.busy = false;
    }
  }

  private async liquidate(market: MarketView, position: PositionView): Promise<LiquidationResult> {
    const wallet = this.ctx.wallet!;
    const engine = this.ctx.deployment.marketEngine;
    const debtToken = market.debt as Address;
    const collateralToken = market.collateral as Address;
    const result: LiquidationResult = {
      marketId: position.marketId,
      borrower: position.account,
      healthFactor: position.healthFactor.toString(),
    };

    return this.ctx.serialize(async () => {
      // As much as the close factor allows, limited by what the wallet holds.
      const balance = await this.ctx.publicClient.readContract({
        address: debtToken,
        abi: mockTokenAbi,
        functionName: "balanceOf",
        args: [wallet.account.address],
      });
      // With a GuaranteeVault connected the engine also takes a fifth of the premium
      // from the liquidator, so the balance has to stretch a little further.
      const vault = await this.ctx.publicClient.readContract({ address: engine, abi: marketEngineAbi, functionName: "guaranteeVault" });
      const insuranceShare = vault === zeroAddress ? 0n : mulDivDown(market.liqBonus, 2_000n, BPS);
      const affordable = mulDivDown(balance, WAD, WAD + insuranceShare);
      const wanted = mulDivDown(position.debt, market.closeFactor, WAD);
      const repayAssets = wanted < affordable ? wanted : affordable;
      if (repayAssets === 0n) {
        this.log.warn("no funds to liquidate with", { token: this.ctx.token(debtToken).symbol });
        return { ...result, skipped: `the liquidator holds no ${this.ctx.token(debtToken).symbol}` };
      }

      const packet = await this.source.packet([collateralToken, debtToken]);
      const call = {
        address: engine,
        abi: marketEngineAbi,
        functionName: "liquidate",
        args: [position.marketId as Hex, position.account as Address, repayAssets, packet.payload],
        account: wallet.account,
      } as const;

      try {
        // Run it first: a position somebody else just liquidated costs no gas this way.
        await this.ctx.publicClient.simulateContract(call);
      } catch (error) {
        const reason = (error as Error).message.split("\n")[0] ?? "simulation failed";
        return { ...result, skipped: reason };
      }

      const gas = withHeadroom(await this.ctx.publicClient.estimateContractGas(call));
      const hash = await wallet.writeContract({ ...call, gas });
      const receipt = await this.ctx.publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== "success") return { ...result, txHash: hash, skipped: "the transaction reverted" };

      const [event] = parseEventLogs({ abi: marketEngineAbi, logs: receipt.logs, eventName: "Liquidate" });
      const seized = event?.args.seized ?? 0n;
      const repaid = event?.args.repaid ?? 0n;
      this.log.info("liquidated", { borrower: position.account, repaid, seized, hash });

      await this.recycle(collateralToken, debtToken, seized);
      return { ...result, txHash: hash, repaid: repaid.toString(), seized: seized.toString() };
    });
  }

  /** Seized collateral to WUSDC, and on to the debt unit when that is not WUSDC. */
  private async recycle(collateralToken: Address, debtToken: Address, seized: bigint): Promise<void> {
    if (seized === 0n) return;
    const wallet = this.ctx.wallet!;
    const d = this.ctx.deployment;
    try {
      const sell = await this.swap(await this.poolId(collateralToken), collateralToken, seized);
      if (debtToken.toLowerCase() === d.wusdc.toLowerCase()) return;

      const [logEntry] = parseEventLogs({ abi: swapPoolAbi, logs: sell.logs, eventName: "Swap" });
      const proceeds = logEntry?.args.amountOut ?? 0n;
      if (proceeds > 0n) await this.swap(await this.poolId(debtToken), d.wusdc, proceeds);
    } catch (error) {
      // The liquidation itself is done. Unsold collateral stays in the wallet.
      this.log.warn(`could not sell the seized collateral from ${wallet.account.address}`, error);
    }
  }

  private async poolId(base: Address): Promise<Hex> {
    return this.ctx.publicClient.readContract({
      address: this.ctx.deployment.swapPool,
      abi: swapPoolAbi,
      functionName: "poolId",
      args: [base, this.ctx.deployment.wusdc],
    });
  }

  private async swap(poolId: Hex, tokenIn: Address, amountIn: bigint) {
    const wallet = this.ctx.wallet!;
    const call = {
      address: this.ctx.deployment.swapPool,
      abi: swapPoolAbi,
      functionName: "swapExactIn",
      args: [poolId, tokenIn, amountIn, 0n, wallet.account.address],
      account: wallet.account,
    } as const;
    const gas = withHeadroom(await this.ctx.publicClient.estimateContractGas(call));
    const hash = await wallet.writeContract({ ...call, gas });
    const receipt = await this.ctx.publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") throw new Error(`swap ${hash} reverted`);
    return receipt;
  }

  /**
   * Once per start: approvals for the engine and the pool, and native USDC wrapped
   * into WUSDC, keeping a reserve for gas.
   */
  private async prepare(): Promise<void> {
    if (this.prepared) return;
    const wallet = this.ctx.wallet!;
    const d = this.ctx.deployment;
    const me = wallet.account.address;

    await this.ctx.serialize(async () => {
      for (const token of this.ctx.tokens.values()) {
        for (const spender of [d.marketEngine, d.swapPool]) {
          const allowance = await this.ctx.publicClient.readContract({
            address: token.address,
            abi: mockTokenAbi,
            functionName: "allowance",
            args: [me, spender],
          });
          if (allowance > maxUint256 / 2n) continue;
          const hash = await wallet.writeContract({
            address: token.address,
            abi: mockTokenAbi,
            functionName: "approve",
            args: [spender, maxUint256],
          });
          await this.ctx.publicClient.waitForTransactionReceipt({ hash });
        }
      }

      const native = await this.ctx.publicClient.getBalance({ address: me });
      const reserve = this.config.liquidatorGasReserve * WAD;
      if (native > reserve * 2n) {
        const hash = await wallet.writeContract({
          address: d.wusdc,
          abi: wusdcAbi,
          functionName: "deposit",
          value: native - reserve,
        });
        await this.ctx.publicClient.waitForTransactionReceipt({ hash });
        this.log.info("wrapped native USDC", { amount: native - reserve });
      }
    });
    this.prepared = true;
  }
}
