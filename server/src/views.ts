// What the API and the liquidator both need to know about markets and positions,
// computed with @carrywall/math so the numbers match the contracts.
import {
  MAX_UINT256,
  WAD,
  YEAR,
  accrueInterest,
  borrowRate,
  collateralValue,
  debtValue,
  healthFactor,
  liqPrice,
  supplyRate,
  toAssetsDown,
  toAssetsUp,
  utilization,
} from "@carrywall/math";
import type { Address } from "viem";

import type { ChainContext, Curve } from "./chain.ts";
import type { MarketRow, PositionRow, Store } from "./db.ts";
import { priceOf, type PriceSource, type TokenPrice } from "./price/source.ts";

export interface MarketView extends MarketRow {
  utilization: bigint;
  borrowRate: bigint;
  supplyRate: bigint;
  curve: Curve;
  priceCollateral: TokenPrice;
  priceDebt: TokenPrice;
  /** Annual yield of the collateral token, 1e18 scaled. Null if unknown. */
  collateralYield: bigint | null;
}

export interface PositionView {
  marketId: string;
  account: string;
  supplyShares: bigint;
  borrowShares: bigint;
  collateral: bigint;
  /** Lender's claim in debt token units. */
  supplyAssets: bigint;
  /** Debt in debt token units. */
  debt: bigint;
  collateralValue: bigint;
  debtValue: bigint;
  /** 1e18 scaled, MAX_UINT256 without debt. */
  healthFactor: bigint;
  /** Dollar price of the collateral token at which liquidation starts. 0 without debt. */
  liqPrice: bigint;
  liquidatable: boolean;
}

/** Brings the totals of a market forward to `now` the way MarketEngine.accrue would. */
export function accrued(market: MarketRow, curve: Curve, now: number): MarketRow {
  const dt = BigInt(Math.max(0, now - market.lastAccrual));
  if (dt === 0n || market.totalBorrowAssets === 0n) return market;
  const rate = borrowRate(curve, utilization(market.totalBorrowAssets, market.totalSupplyAssets));
  const a = accrueInterest(market, rate, dt, market.protocolFeeBps);
  return {
    ...market,
    totalSupplyAssets: a.totalSupplyAssets,
    totalSupplyShares: a.totalSupplyShares,
    totalBorrowAssets: a.totalBorrowAssets,
    lastAccrual: now,
  };
}

/**
 * Annual yield of a rate token. The demo source knows it. Otherwise it is measured:
 * the growth of the fund value over the last seven days, annualised.
 */
export function yieldOf(ctx: ChainContext, store: Store, source: PriceSource, token: Address, now: number): bigint | null {
  const known = source.annualYield(token);
  if (known !== null) return known;
  const info = ctx.token(token);
  const latest = store.latestPrice(info.navFeedId);
  if (!latest) return null;
  const earlier = store.priceAt(info.navFeedId, now - 7 * 86_400) ?? store.oldestPrice(info.navFeedId);
  if (!earlier || latest.timestamp - earlier.timestamp < 3_600 || latest.value <= earlier.value) return null;
  const growth = ((latest.value - earlier.value) * WAD) / earlier.value;
  return (growth * YEAR) / BigInt(latest.timestamp - earlier.timestamp);
}

export async function marketView(
  ctx: ChainContext,
  store: Store,
  source: PriceSource,
  row: MarketRow,
  now: number,
): Promise<MarketView> {
  const curve = await ctx.curve(row.rateModel as Address);
  const market = accrued(row, curve, now);
  const util = utilization(market.totalBorrowAssets, market.totalSupplyAssets);
  const rate = borrowRate(curve, util);
  const collateral = ctx.token(market.collateral);
  return {
    ...market,
    utilization: util,
    borrowRate: rate,
    supplyRate: supplyRate(rate, util, market.protocolFeeBps),
    curve,
    priceCollateral: priceOf(source, collateral),
    priceDebt: priceOf(source, ctx.token(market.debt)),
    collateralYield: collateral.isFunding ? null : yieldOf(ctx, store, source, collateral.address, now),
  };
}

export function positionView(market: MarketView, p: PositionRow): PositionView {
  const debt = toAssetsUp(p.borrowShares, market.totalBorrowAssets, market.totalBorrowShares);
  const cValue = collateralValue(p.collateral, market.priceCollateral.price);
  const dValue = debtValue(debt, market.priceDebt.price);
  const health = p.borrowShares === 0n ? MAX_UINT256 : healthFactor(cValue, dValue, market.lltv);
  return {
    marketId: p.marketId,
    account: p.account,
    supplyShares: p.supplyShares,
    borrowShares: p.borrowShares,
    collateral: p.collateral,
    supplyAssets: toAssetsDown(p.supplyShares, market.totalSupplyAssets, market.totalSupplyShares),
    debt,
    collateralValue: cValue,
    debtValue: dValue,
    healthFactor: health,
    liqPrice: liqPrice(dValue, p.collateral, market.lltv),
    liquidatable: p.borrowShares !== 0n && health < WAD,
  };
}
