// Everything the carry builder shows, from @carrywall/math. Same formulas as the
// contracts, so what the slider says is what the router does.
import {
  WAD,
  borrowAmountForLeverage,
  breakEven,
  effectiveLtv,
  liqDistance,
  maxLeverage,
  netCarry,
  previewOpen,
  returnAtFxMove,
  type Preview,
} from "@carrywall/math";

import type { Market } from "./api";
import { n, toWad } from "./format";

export interface PoolFees {
  feeBps: bigint;
  offHoursFeeBps: bigint;
}

export interface CarryInput {
  market: Market;
  equity: bigint;
  leverage: number;
  /** Yield of the rate token, used when the market has none (fraction). */
  fallbackYield?: number;
  collateralPool?: PoolFees;
  debtPool?: PoolFees;
}

export interface CarryNumbers {
  yieldRate: number;
  borrowRate: number;
  leverage: number;
  netCarry: number;
  /** Fraction the yield currency can lose against the funding currency in a year before return hits zero. */
  breakEven: number;
  /** Fraction the collateral's dollar value can fall before liquidation. 1 without debt. */
  liqDistance: number;
  maxLeverage: number;
  uiMaxLeverage: number;
  borrowAmount: bigint;
  preview: Preview;
  annualCarryUsd: number;
  offHours: boolean;
}

/** The interface caps leverage at 3x (product plan), below what the LTV allows. */
export const UI_MAX_LEVERAGE = 3;

export function carryNumbers(i: CarryInput): CarryNumbers {
  const m = i.market;
  const offHours = m.priceCollateral.offHours || m.priceDebt.offHours;
  const yieldWad = m.collateralYield ?? toWad(i.fallbackYield ?? 0);
  const lev = toWad(Math.max(1, i.leverage));
  const ltv = effectiveLtv(m.ltv, m.weekendHaircut, offHours);
  const maxLev = n(maxLeverage(ltv));
  const debtIsQuote = m.debt.symbol === "WUSDC";
  const borrowAmount = borrowAmountForLeverage(i.equity, lev, m.priceDebt.price);
  const cFee = i.collateralPool ? (offHours ? i.collateralPool.offHoursFeeBps : i.collateralPool.feeBps) : 10n;
  const dFee = i.debtPool ? (offHours ? i.debtPool.offHoursFeeBps : i.debtPool.feeBps) : 10n;
  const preview = previewOpen({
    equity: i.equity,
    borrowAmount,
    priceCollateral: m.priceCollateral.price,
    priceDebt: m.priceDebt.price,
    priceQuote: WAD,
    collateralFeeBps: cFee,
    debtFeeBps: dFee,
    debtIsQuote,
    lltv: m.lltv,
  });
  const carry = netCarry(yieldWad, m.borrowRate, lev);
  return {
    yieldRate: n(yieldWad),
    borrowRate: n(m.borrowRate),
    leverage: i.leverage,
    netCarry: n(carry),
    breakEven: n(breakEven(yieldWad, m.borrowRate, lev)),
    liqDistance: n(liqDistance(lev, m.lltv)),
    maxLeverage: maxLev,
    uiMaxLeverage: Math.min(UI_MAX_LEVERAGE, Math.floor(maxLev * 10) / 10),
    borrowAmount,
    preview,
    annualCarryUsd: n(i.equity) * n(carry),
    offHours,
  };
}

/** One year return on equity for an FX move of the funding currency (fraction, +0.1 = funding up 10%). */
export function returnAt(yieldRate: number, borrowRate: number, leverage: number, fxMove: number): number {
  return n(returnAtFxMove(toWad(yieldRate), toWad(borrowRate), toWad(Math.max(1, leverage)), toWad(fxMove)));
}

/** Same as math's netCarry, with plain numbers, for landing illustrations without a market. */
export function quickCarry(yieldRate: number, borrowRate: number, leverage: number) {
  const lev = toWad(Math.max(1, leverage));
  const y = toWad(yieldRate);
  const b = toWad(borrowRate);
  return {
    netCarry: n(netCarry(y, b, lev)),
    breakEven: n(breakEven(y, b, lev)),
    liqDistance: (lltv: number) => n(liqDistance(lev, toWad(lltv))),
  };
}

/** Exchange rate (units per dollar) at which the position is liquidated, from today's rate. */
export function liqFxRate(unitsPerUsd: number, distance: number): number {
  if (distance >= 1) return Number.POSITIVE_INFINITY;
  return unitsPerUsd / (1 - distance);
}

/** Units of local currency per dollar from a 1e18 "dollars per unit" FX price. */
export function unitsPerUsd(fx: bigint): number {
  const v = n(fx);
  return v === 0 ? 0 : 1 / v;
}

/** Break-even as a fall of the yield currency's dollar value: if the funding currency rises by be, the yield currency loses be / (1 + be). */
export function yieldCurrencyLoss(breakEven: number): number {
  return breakEven > 0 ? breakEven / (1 + breakEven) : 0;
}
