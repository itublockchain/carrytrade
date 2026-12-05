// The scenario table, executed against the TypeScript math. The same file is read
// by contracts/test/scenario so both sides are pinned to the same numbers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  WAD,
  accrueInterest,
  basketContribution,
  basketYield,
  borrowAmountForLeverage,
  borrowRate,
  breakEven,
  effectiveLtv,
  formatPercent,
  healthFactor,
  isHealthy,
  isWithinLtv,
  liqDistance,
  liqPrice,
  liquidationAmounts,
  maxLeverage,
  netCarry,
  previewOpen,
  price,
  returnAtFxMove,
  supplyRate,
  swapInForExactOut,
  swapOut,
  toAssetsDown,
  toAssetsUp,
  toSharesDown,
  toSharesUp,
  collateralValue,
  debtValue,
} from "../src/index.ts";

const s = JSON.parse(readFileSync(new URL("../scenarios.json", import.meta.url), "utf8"));
const n = (v: string): bigint => BigInt(v);

test("price: fund value 1.20 at 48 lira per dollar is 0.025 dollar", () => {
  const c = s.price.liraToken;
  assert.equal(price(n(c.nav), n(c.fx)), n(c.expected));
  assert.equal(n(c.expected), WAD / 40n);
});

test("health factor: open, FX down 20%, FX down 31%", () => {
  for (const key of ["open", "fxDown20", "fxDown31"]) {
    const c = s.healthFactor[key];
    assert.equal(healthFactor(n(c.collateralValue), n(c.debtValue), n(c.lltv)), n(c.expected), key);
    assert.equal(!isHealthy(n(c.collateralValue), n(c.debtValue), n(c.lltv)), c.liquidatable, key);
  }
});

test("liquidation: half the debt, 8% bonus", () => {
  const c = s.liquidation.docExample;
  const e = c.expected;
  const cvBefore = collateralValue(n(c.collateral), n(c.priceCollateral));
  const dvBefore = debtValue(n(c.debt), n(c.priceDebt));
  assert.equal(healthFactor(cvBefore, dvBefore, n(c.lltv)), n(e.healthBefore));

  const r = liquidationAmounts({
    repayAssets: n(c.repayAssets),
    debt: n(c.debt),
    collateral: n(c.collateral),
    priceCollateral: n(c.priceCollateral),
    priceDebt: n(c.priceDebt),
    liqBonus: n(c.liqBonus),
    closeFactor: n(c.closeFactor),
  });
  assert.equal(r.repaid, n(e.repaid));
  assert.equal(r.seized, n(e.seized));

  const collateralAfter = n(c.collateral) - r.seized;
  const debtAfter = n(c.debt) - r.repaid;
  assert.equal(collateralAfter, n(e.collateralAfter));
  assert.equal(debtAfter, n(e.debtAfter));
  const cvAfter = collateralValue(collateralAfter, n(c.priceCollateral));
  assert.equal(cvAfter, n(e.collateralValueAfter));
  assert.equal(healthFactor(cvAfter, debtValue(debtAfter, n(c.priceDebt)), n(c.lltv)), n(e.healthAfter));
});

test("liquidation: repayment above the close factor is capped", () => {
  const c = s.liquidation.docExample;
  const r = liquidationAmounts({
    repayAssets: n(c.debt),
    debt: n(c.debt),
    collateral: n(c.collateral),
    priceCollateral: n(c.priceCollateral),
    priceDebt: n(c.priceDebt),
    liqBonus: n(c.liqBonus),
    closeFactor: n(c.closeFactor),
  });
  assert.equal(r.repaid, n(c.expected.repaid));
});

test("liquidation: seizure is capped by the collateral and the repayment shrinks", () => {
  // 1,000 debt backed by 500 dollar of collateral. Half the debt with an 8% bonus
  // would seize 540 dollar, more than the position holds.
  const r = liquidationAmounts({
    repayAssets: 500n * WAD,
    debt: 1000n * WAD,
    collateral: 500n * WAD,
    priceCollateral: WAD,
    priceDebt: WAD,
    liqBonus: WAD / 100n * 8n,
    closeFactor: WAD / 2n,
  });
  assert.equal(r.seized, 500n * WAD);
  // 500 / 1.08 rounded up
  assert.equal(r.repaid, 462962962962962962963n);
});

test("borrow rate: the five points of the curve", () => {
  const curve = {
    base: n(s.borrowRate.curve.base),
    slope1: n(s.borrowRate.curve.slope1),
    kink: n(s.borrowRate.curve.kink),
    slope2: n(s.borrowRate.curve.slope2),
  };
  for (const p of s.borrowRate.points) {
    assert.equal(borrowRate(curve, n(p.utilization)), n(p.expected), `utilization ${p.utilization}`);
  }
  // utilization can never exceed 100%, the model clamps anyway
  assert.equal(borrowRate(curve, 2n * WAD), borrowRate(curve, WAD));
});

test("supply rate: 8% at 80% utilization with a 10% fee is 5.76%", () => {
  const c = s.supplyRate.docExample;
  assert.equal(supplyRate(n(c.borrowRate), n(c.utilization), n(c.protocolFeeBps)), n(c.expected));
  assert.equal(formatPercent(n(c.expected)), "5.76");
});

test("accrue: one year of simple interest", () => {
  const c = s.accrue.oneYear;
  const a = accrueInterest(
    {
      totalSupplyAssets: n(c.totalSupplyAssets),
      totalSupplyShares: n(c.totalSupplyShares),
      totalBorrowAssets: n(c.totalBorrowAssets),
      totalBorrowShares: n(c.totalBorrowShares),
    },
    n(c.rate),
    n(c.dt),
    n(c.protocolFeeBps),
  );
  assert.equal(a.interest, n(c.expected.interest));
  assert.equal(a.fee, n(c.expected.fee));
  assert.equal(a.feeShares, n(c.expected.feeShares));
  assert.equal(a.totalBorrowAssets, n(c.totalBorrowAssets) + a.interest);
  assert.equal(
    toAssetsDown(n(c.totalSupplyShares), a.totalSupplyAssets, a.totalSupplyShares),
    n(c.expected.lenderAssets),
  );
});

test("liquidation price: 800,000 tokens against 10,000 dollar", () => {
  const c = s.liqPrice.docExample;
  assert.equal(liqPrice(n(c.debtValue), n(c.collateral), n(c.lltv)), n(c.expected));
});

test("weekend mode: ltv drops by ten points for new risk", () => {
  const c = s.weekend.docExample;
  const ltv = effectiveLtv(n(c.ltv), n(c.weekendHaircut), true);
  assert.equal(ltv, n(c.expectedLtv));
  assert.equal(effectiveLtv(n(c.ltv), n(c.weekendHaircut), false), n(c.ltv));
  assert.equal(isWithinLtv(n(c.collateralValue), n(c.maxDebtValue), ltv), true);
  assert.equal(isWithinLtv(n(c.collateralValue), n(c.maxDebtValue) + 1n, ltv), false);
  // the same debt is fine during market hours
  assert.equal(isWithinLtv(n(c.collateralValue), n(c.maxDebtValue) + 1n, n(c.ltv)), true);
});

test("carry: net carry, break-even and the return table of the product plan", () => {
  const y = n(s.carry.yieldRate);
  const b = n(s.carry.borrowRate);
  for (const key of ["unlevered", "twoX"]) {
    const c = s.carry[key];
    const leverage = n(c.leverage);
    assert.equal(netCarry(y, b, leverage), n(c.netCarry), `${key} netCarry`);
    assert.equal(breakEven(y, b, leverage), n(c.breakEven), `${key} breakEven`);
    s.carry.fxMoves.forEach((move: string, i: number) => {
      const r = returnAtFxMove(y, b, leverage, n(move));
      assert.equal(r, n(c.returns[i]), `${key} return at ${move}`);
      // the plan prints one decimal, rounded half up
      const rounded = (r * 1000n + (r >= 0n ? WAD / 2n : -WAD / 2n)) / WAD;
      const text = `${rounded < 0n ? "-" : ""}${(rounded < 0n ? -rounded : rounded) / 10n}.${(rounded < 0n ? -rounded : rounded) % 10n}`;
      assert.equal(text, c.docPercent[i], `${key} doc percent at ${move}`);
    });
    // at the break-even move the return is zero, up to rounding
    const atBreakEven = returnAtFxMove(y, b, leverage, n(c.breakEven));
    assert.ok(atBreakEven >= 0n && atBreakEven < 10n, `${key} return at break-even: ${atBreakEven}`);
  }
  for (const c of s.carry.liqDistance) {
    assert.equal(liqDistance(n(c.leverage), n(c.lltv)), n(c.expected));
  }
  for (const c of s.carry.maxLeverage) {
    assert.equal(maxLeverage(n(c.ltv)), n(c.expected));
  }
});

test("leverage to borrow amount", () => {
  for (const key of ["usdc", "jpy"]) {
    const c = s.borrowAmountForLeverage[key];
    assert.equal(borrowAmountForLeverage(n(c.equity), n(c.leverage), n(c.priceDebt)), n(c.expected), key);
  }
  assert.equal(borrowAmountForLeverage(10n * WAD, WAD, WAD), 0n);
});

test("router open preview: dollar funded and yen funded", () => {
  for (const key of ["usdc", "jpy"]) {
    const c = s.routerOpen[key];
    const p = previewOpen({
      equity: n(c.equity),
      borrowAmount: n(c.borrowAmount),
      priceCollateral: n(c.priceCollateral),
      priceDebt: n(c.priceDebt),
      priceQuote: n(c.priceQuote),
      collateralFeeBps: n(c.collateralFeeBps),
      debtFeeBps: n(c.debtFeeBps),
      debtIsQuote: c.debtIsQuote,
      lltv: n(c.lltv),
    });
    for (const field of ["collateralOut", "collateralValue", "debtValue", "leverage", "healthFactor", "liqPrice"] as const) {
      assert.equal(p[field], n(c.expected[field]), `${key} ${field}`);
    }
  }
});

test("shares: conversions with the virtual offset", () => {
  const a = s.shares.firstDeposit;
  assert.equal(toSharesDown(n(a.assets), n(a.totalAssets), n(a.totalShares)), n(a.sharesDown));
  assert.equal(toSharesUp(n(a.assets), n(a.totalAssets), n(a.totalShares)), n(a.sharesUp));
  const b = s.shares.afterGrowth;
  assert.equal(toSharesDown(n(b.assets), n(b.totalAssets), n(b.totalShares)), n(b.sharesDown));
  assert.equal(toSharesUp(n(b.assets), n(b.totalAssets), n(b.totalShares)), n(b.sharesUp));
  const c = s.shares.redeemAll;
  assert.equal(toAssetsDown(n(c.shares), n(c.totalAssets), n(c.totalShares)), n(c.assetsDown));
  assert.equal(toAssetsUp(n(c.shares), n(c.totalAssets), n(c.totalShares)), n(c.assetsUp));
});

test("swap: exact output through an exact input pool", () => {
  const c = s.swap.exactOut;
  const amountIn = swapInForExactOut(n(c.amountOut), n(c.priceIn), n(c.priceOut), n(c.feeBps));
  assert.equal(amountIn, n(c.expectedIn));
  assert.equal(swapOut(amountIn, n(c.priceIn), n(c.priceOut), n(c.feeBps)), n(c.outForExpectedIn));
  assert.ok(swapOut(amountIn, n(c.priceIn), n(c.priceOut), n(c.feeBps)) >= n(c.amountOut));
});

test("carry index: what each currency adds to the basket", () => {
  const c = s.basket.docExample;
  const components = c.components.map((x: { weightBps: string; yieldRate: string }) => ({
    weightBps: n(x.weightBps),
    yieldRate: n(x.yieldRate),
  }));
  // the design document prints one decimal, rounded half up
  const oneDecimal = (value: bigint) => formatPercent(value + WAD / 2000n, 1);
  c.components.forEach((x: { contribution: string }, i: number) => {
    assert.equal(basketContribution(components[i]), n(x.contribution));
    assert.equal(oneDecimal(n(x.contribution)), c.docPercent[i]);
  });
  assert.equal(basketYield(components), n(c.expected));
  assert.equal(oneDecimal(n(c.expected)), c.docPercent[3]);
});
