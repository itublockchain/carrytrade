// Randomised checks of the rounding rules. Every rounding has to favour the protocol.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  WAD,
  formatPercent,
  formatWad,
  mulDivDown,
  mulDivUp,
  parseWad,
  swapInForExactOut,
  swapOut,
  toAssetsDown,
  toAssetsUp,
  toSharesDown,
  toSharesUp,
} from "../src/index.ts";

// Small deterministic generator so failures are reproducible.
function generator(seed: bigint): (max: bigint) => bigint {
  let state = seed;
  return (max: bigint) => {
    state = (state * 6364136223846793005n + 1442695040888963407n) % 2n ** 64n;
    return max === 0n ? 0n : (state * 2n ** 64n + ((state * 2862933555777941757n) % 2n ** 64n)) % max;
  };
}

test("mulDivUp is mulDivDown or one above it", () => {
  const next = generator(1n);
  for (let i = 0; i < 2000; i++) {
    const x = next(10n ** 30n);
    const y = next(10n ** 30n);
    const d = next(10n ** 30n) + 1n;
    const down = mulDivDown(x, y, d);
    const up = mulDivUp(x, y, d);
    assert.ok(up === down || up === down + 1n);
    assert.equal(up === down, (x * y) % d === 0n);
  }
});

test("shares: a round trip never gives back more than was put in", () => {
  const next = generator(2n);
  for (let i = 0; i < 2000; i++) {
    const totalAssets = next(10n ** 27n);
    const totalShares = next(10n ** 33n);
    const assets = next(10n ** 27n) + 1n;

    // supply then withdraw
    const minted = toSharesDown(assets, totalAssets, totalShares);
    const back = toAssetsDown(minted, totalAssets + assets, totalShares + minted);
    assert.ok(back <= assets, "supply/withdraw round trip created value");

    // borrow then repay
    const debtShares = toSharesUp(assets, totalAssets, totalShares);
    const owed = toAssetsUp(debtShares, totalAssets + assets, totalShares + debtShares);
    assert.ok(owed >= assets, "borrow/repay round trip destroyed debt");
  }
});

test("swap: exact output inverse never undershoots and overshoots by dust only", () => {
  const next = generator(3n);
  for (let i = 0; i < 2000; i++) {
    const priceIn = next(10n ** 20n) + 10n ** 12n;
    const priceOut = next(10n ** 20n) + 10n ** 12n;
    const feeBps = next(500n);
    const amountOut = next(10n ** 27n) + 1n;
    const amountIn = swapInForExactOut(amountOut, priceIn, priceOut, feeBps);
    const got = swapOut(amountIn, priceIn, priceOut, feeBps);
    assert.ok(got >= amountOut, "undershoot");
    // one unit of input is worth priceIn / priceOut units of output
    const slack = priceIn / priceOut + 2n;
    assert.ok(got - amountOut <= slack, `overshoot ${got - amountOut} > ${slack}`);
  }
});

test("parseWad and formatWad", () => {
  assert.equal(parseWad("1.20"), 1_200_000_000_000_000_000n);
  assert.equal(parseWad("0.025"), WAD / 40n);
  assert.equal(parseWad("48"), 48n * WAD);
  assert.equal(parseWad(".5"), WAD / 2n);
  assert.equal(parseWad("-0.03"), -30_000_000_000_000_000n);
  assert.equal(parseWad("0.0000000000000000019"), 1n);
  assert.throws(() => parseWad("abc"));
  assert.throws(() => parseWad(""));
  assert.throws(() => parseWad("."));

  assert.equal(formatWad(1_200_000_000_000_000_000n), "1.2");
  assert.equal(formatWad(48n * WAD), "48");
  assert.equal(formatWad(17_361_111_111_111_112n, 5), "0.01736");
  assert.equal(formatWad(-30_370_370_370_370_371n, 3), "-0.03");
  assert.equal(formatWad(-1n, 3), "0");
  assert.equal(formatWad(parseWad("123.456")), "123.456");

  assert.equal(formatPercent(680_000_000_000_000_000n), "68.00");
  assert.equal(formatPercent(330_097_087_378_640_776n, 1), "33.0");
  assert.equal(formatPercent(-30_370_370_370_370_371n, 1), "-3.0");
  assert.equal(formatPercent(57_600_000_000_000_000n), "5.76");
});
