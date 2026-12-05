// Carry builder math. previewOpen mirrors CarryRouter.previewOpen, the rest only
// exists in the interface: net carry, break-even FX move and liquidation distance.
import { WAD } from "./constants.ts";
import { mulDivDown, mulDivUp } from "./mulDiv.ts";
import { collateralValue, debtValue, healthFactor, liqPrice } from "./position.ts";
import { swapOut } from "./swap.ts";

/**
 * Annual return on equity while FX stays flat.
 * netCarry = yield x leverage - borrowRate x (leverage - 1)
 */
export function netCarry(yieldRate: bigint, annualBorrowRate: bigint, leverage: bigint): bigint {
  return mulDivDown(yieldRate, leverage, WAD) - mulDivDown(annualBorrowRate, leverage - WAD, WAD);
}

/**
 * How much the funding currency may appreciate against the yield currency over a
 * year before the return reaches zero.
 * breakEven = (1 + yield) x leverage / (1 + (leverage - 1) x (1 + borrowRate)) - 1
 */
export function breakEven(yieldRate: bigint, annualBorrowRate: bigint, leverage: bigint): bigint {
  const grown = mulDivDown(WAD + yieldRate, leverage, WAD);
  const owed = WAD + mulDivDown(leverage - WAD, WAD + annualBorrowRate, WAD);
  return mulDivDown(grown, WAD, owed) - WAD;
}

/**
 * One year return on equity if the funding currency appreciates by `fxMove`
 * against the yield currency. Negative when the position loses money.
 */
export function returnAtFxMove(yieldRate: bigint, annualBorrowRate: bigint, leverage: bigint, fxMove: bigint): bigint {
  const grown = mulDivDown(mulDivDown(WAD + yieldRate, leverage, WAD), WAD, WAD + fxMove);
  const owed = mulDivDown(leverage - WAD, WAD + annualBorrowRate, WAD);
  return grown - owed - WAD;
}

/**
 * Fraction the collateral's dollar value can fall before liquidation:
 * 1 - (leverage - 1) / (leverage x lltv). An unlevered position has no debt and
 * cannot be liquidated, so it returns 100%.
 */
export function liqDistance(leverage: bigint, lltv: bigint): bigint {
  if (leverage <= WAD) return WAD;
  const used = mulDivUp(leverage - WAD, WAD * WAD, leverage * lltv);
  return used >= WAD ? 0n : WAD - used;
}

/** Highest leverage a loop can reach at a given LTV: 1 / (1 - ltv). */
export function maxLeverage(ltv: bigint): bigint {
  return mulDivDown(WAD, WAD, WAD - ltv);
}

/**
 * Debt token amount to borrow for a target leverage.
 * debtValue = equityValue x (leverage - 1), borrowAmount = debtValue / priceDebt
 */
export function borrowAmountForLeverage(
  equity: bigint,
  leverage: bigint,
  priceDebt: bigint,
  priceQuote: bigint = WAD,
): bigint {
  if (leverage <= WAD) return 0n;
  const equityValue = mulDivDown(equity, priceQuote, WAD);
  const targetDebtValue = mulDivDown(equityValue, leverage - WAD, WAD);
  return mulDivDown(targetDebtValue, WAD, priceDebt);
}

export interface BasketComponent {
  /** Weight in basis points. The weights of a basket add up to 10000. */
  weightBps: bigint;
  /** Annual yield of the component in its own currency, 1e18 scaled. */
  yieldRate: bigint;
}

/** What one component adds to the yield of the basket: weight x yield. */
export function basketContribution(component: BasketComponent): bigint {
  return mulDivDown(component.yieldRate, component.weightBps, 10_000n);
}

/**
 * Annual yield of the carry index in the local currencies of its components. In dollars
 * it is lower or higher by however each currency moves against the dollar.
 */
export function basketYield(components: BasketComponent[]): bigint {
  return components.reduce((sum, c) => sum + basketContribution(c), 0n);
}

export interface PreviewOpenInput {
  /** Native USDC sent with the call, 18 decimals. */
  equity: bigint;
  /** Debt token amount to borrow. */
  borrowAmount: bigint;
  priceCollateral: bigint;
  priceDebt: bigint;
  /** Price of WUSDC. 1e18 unless the feed is configured otherwise. */
  priceQuote: bigint;
  /** Fee of the collateral/WUSDC pool that applies right now. */
  collateralFeeBps: bigint;
  /** Fee of the debt/WUSDC pool. Ignored when the debt token is WUSDC. */
  debtFeeBps: bigint;
  debtIsQuote: boolean;
  lltv: bigint;
}

export interface Preview {
  collateralOut: bigint;
  collateralValue: bigint;
  debtValue: bigint;
  leverage: bigint;
  healthFactor: bigint;
  liqPrice: bigint;
}

export function previewOpen(i: PreviewOpenInput): Preview {
  const quoteFromDebt = i.debtIsQuote
    ? i.borrowAmount
    : swapOut(i.borrowAmount, i.priceDebt, i.priceQuote, i.debtFeeBps);
  const collateralOut = swapOut(i.equity + quoteFromDebt, i.priceQuote, i.priceCollateral, i.collateralFeeBps);
  const cValue = collateralValue(collateralOut, i.priceCollateral);
  const dValue = debtValue(i.borrowAmount, i.priceDebt);
  return {
    collateralOut,
    collateralValue: cValue,
    debtValue: dValue,
    leverage: cValue > dValue ? mulDivDown(cValue, WAD, cValue - dValue) : 0n,
    healthFactor: healthFactor(cValue, dValue, i.lltv),
    liqPrice: liqPrice(dValue, collateralOut, i.lltv),
  };
}
