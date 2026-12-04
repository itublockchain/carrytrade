// Mirror of SwapPool's oracle priced swap.
import { BPS } from "./constants.ts";
import { mulDivDown, mulDivUp } from "./mulDiv.ts";

/** amountOut = amountIn x priceIn / priceOut x (1 - fee). Both steps round down. */
export function swapOut(amountIn: bigint, priceIn: bigint, priceOut: bigint, feeBps: bigint): bigint {
  return mulDivDown(mulDivDown(amountIn, priceIn, priceOut), BPS - feeBps, BPS);
}

/**
 * Smallest input known to return at least `amountOut` from swapOut. The pool only
 * offers exact-in swaps, so CarryRouter uses this when it needs an exact output.
 * The result can overshoot by a few wei, never undershoot.
 */
export function swapInForExactOut(amountOut: bigint, priceIn: bigint, priceOut: bigint, feeBps: bigint): bigint {
  const gross = mulDivUp(amountOut, BPS, BPS - feeBps);
  return mulDivUp(gross, priceOut, priceIn);
}
