// Mirror of contracts/src/libraries/MathLib.sol.
// Every division in the protocol goes through one of these two functions so the
// rounding direction is always explicit.

function check(x: bigint, y: bigint, d: bigint): void {
  if (x < 0n || y < 0n) throw new RangeError("mulDiv: negative operand");
  if (d <= 0n) throw new RangeError("mulDiv: non-positive denominator");
}

/** floor(x * y / d) */
export function mulDivDown(x: bigint, y: bigint, d: bigint): bigint {
  check(x, y, d);
  return (x * y) / d;
}

/** ceil(x * y / d) */
export function mulDivUp(x: bigint, y: bigint, d: bigint): bigint {
  check(x, y, d);
  return (x * y + (d - 1n)) / d;
}

export function min(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

export function max(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

/** max(0, a - b) */
export function zeroFloorSub(a: bigint, b: bigint): bigint {
  return a > b ? a - b : 0n;
}
