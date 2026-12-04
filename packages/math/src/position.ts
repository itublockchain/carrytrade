// Mirror of MarketEngine's price, health and liquidation math.
import { MAX_UINT256, WAD } from "./constants.ts";
import { min, mulDivDown, mulDivUp } from "./mulDiv.ts";

/** Dollar price of one whole token = fund value (NAV) x FX rate. */
export function price(nav: bigint, fx: bigint): bigint {
  return mulDivDown(nav, fx, WAD);
}

/** Collateral is always valued rounding down. */
export function collateralValue(collateral: bigint, priceCollateral: bigint): bigint {
  return mulDivDown(collateral, priceCollateral, WAD);
}

/** Debt is always valued rounding up. */
export function debtValue(debt: bigint, priceDebt: bigint): bigint {
  return mulDivUp(debt, priceDebt, WAD);
}

/** LTV that applies to new risk. Lower while the FX feed is on its off-hours source. */
export function effectiveLtv(ltv: bigint, weekendHaircut: bigint, offHours: boolean): bigint {
  if (!offHours) return ltv;
  return ltv > weekendHaircut ? ltv - weekendHaircut : 0n;
}

/** True while the position cannot be liquidated. */
export function isHealthy(collValue: bigint, dValue: bigint, lltv: bigint): boolean {
  return mulDivDown(collValue, lltv, WAD) >= dValue;
}

/** True if borrow and withdrawCollateral are allowed to leave the position here. */
export function isWithinLtv(collValue: bigint, dValue: bigint, ltv: bigint): boolean {
  return mulDivDown(collValue, ltv, WAD) >= dValue;
}

/** collateralValue x lltv / debtValue, WAD scaled. Below 1e18 means liquidatable. */
export function healthFactor(collValue: bigint, dValue: bigint, lltv: bigint): bigint {
  if (dValue === 0n) return MAX_UINT256;
  return mulDivDown(collValue, lltv, dValue);
}

/** Dollar price of the collateral token at which liquidation starts. */
export function liqPrice(dValue: bigint, collateral: bigint, lltv: bigint): bigint {
  if (dValue === 0n || collateral === 0n) return 0n;
  return mulDivUp(dValue * WAD, WAD, collateral * lltv);
}

export interface LiquidationInput {
  /** What the liquidator offers to repay, in debt token units. */
  repayAssets: bigint;
  /** Borrower's full debt, in debt token units. */
  debt: bigint;
  /** Borrower's collateral, in collateral token units. */
  collateral: bigint;
  priceCollateral: bigint;
  priceDebt: bigint;
  liqBonus: bigint;
  closeFactor: bigint;
}

export interface LiquidationResult {
  repaid: bigint;
  seized: bigint;
}

/**
 * Steps 3 to 5 of MarketEngine.liquidate: cap the repayment by the close factor,
 * price the collateral with the bonus, and shrink the repayment if the position
 * does not hold enough collateral.
 */
export function liquidationAmounts(i: LiquidationInput): LiquidationResult {
  const maxRepay = mulDivDown(i.debt, i.closeFactor, WAD);
  let repaid = min(i.repayAssets, maxRepay);
  let seized = mulDivDown(mulDivDown(repaid, i.priceDebt, i.priceCollateral), WAD + i.liqBonus, WAD);
  if (seized > i.collateral) {
    seized = i.collateral;
    repaid = min(repaid, mulDivUp(mulDivUp(seized, i.priceCollateral, i.priceDebt), WAD, WAD + i.liqBonus));
  }
  return { repaid, seized };
}
