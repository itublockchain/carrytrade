// Mirror of contracts/src/RateModel.sol and of MarketEngine's interest accrual.
import { BPS, WAD, YEAR } from "./constants.ts";
import { mulDivDown } from "./mulDiv.ts";
import { toSharesDown } from "./shares.ts";

/** Kinked interest curve. All fields are WAD scaled. */
export interface Curve {
  base: bigint;
  slope1: bigint;
  kink: bigint;
  slope2: bigint;
}

/** Default dollar curve: 2% at 0, 8% at the 80% kink, 40% at 100%. */
export const USD_CURVE: Curve = {
  base: 20_000_000_000_000_000n,
  slope1: 75_000_000_000_000_000n,
  kink: 800_000_000_000_000_000n,
  slope2: 1_600_000_000_000_000_000n,
};

/** totalBorrowAssets / totalSupplyAssets, WAD scaled. Zero for an empty pool. */
export function utilization(totalBorrowAssets: bigint, totalSupplyAssets: bigint): bigint {
  if (totalSupplyAssets === 0n) return 0n;
  return mulDivDown(totalBorrowAssets, WAD, totalSupplyAssets);
}

/** Annual borrow rate for a utilization, WAD scaled. */
export function borrowRate(curve: Curve, util: bigint): bigint {
  const u = util > WAD ? WAD : util;
  if (u <= curve.kink) {
    return curve.base + mulDivDown(curve.slope1, u, WAD);
  }
  return curve.base + mulDivDown(curve.slope1, curve.kink, WAD) + mulDivDown(curve.slope2, u - curve.kink, WAD);
}

/** Lender yield = borrow rate x utilization x (1 - protocol fee). */
export function supplyRate(annualBorrowRate: bigint, util: bigint, protocolFeeBps: bigint): bigint {
  return mulDivDown(mulDivDown(annualBorrowRate, util, WAD), BPS - protocolFeeBps, BPS);
}

export interface MarketTotals {
  totalSupplyAssets: bigint;
  totalSupplyShares: bigint;
  totalBorrowAssets: bigint;
  totalBorrowShares: bigint;
}

export interface Accrual extends MarketTotals {
  interest: bigint;
  fee: bigint;
  feeShares: bigint;
}

/**
 * Simple interest over `dt` seconds, exactly as MarketEngine.accrue does it.
 * The fee is paid by minting supply shares, so lenders are diluted instead of
 * tokens being moved.
 */
export function accrueInterest(
  totals: MarketTotals,
  annualBorrowRate: bigint,
  dt: bigint,
  protocolFeeBps: bigint,
): Accrual {
  const interest = mulDivDown(totals.totalBorrowAssets, annualBorrowRate * dt, YEAR * WAD);
  const fee = mulDivDown(interest, protocolFeeBps, BPS);
  const totalSupplyAssets = totals.totalSupplyAssets + interest;
  const feeShares = fee === 0n ? 0n : toSharesDown(fee, totalSupplyAssets - fee, totals.totalSupplyShares);
  return {
    totalSupplyAssets,
    totalSupplyShares: totals.totalSupplyShares + feeShares,
    totalBorrowAssets: totals.totalBorrowAssets + interest,
    totalBorrowShares: totals.totalBorrowShares,
    interest,
    fee,
    feeShares,
  };
}
