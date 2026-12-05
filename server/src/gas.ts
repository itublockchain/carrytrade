/**
 * Gas limit for a transaction, from an estimate.
 *
 * An estimate is a simulation at the time of the latest block. If that block already
 * touched the market, no time has passed in the simulation and interest accrual is a
 * no-op there. The real transaction lands in a later second, accrues interest and needs
 * more gas than the estimate says. The same holds for anything else that depends on
 * the clock. Gas that is not used is not paid for, so the headroom is generous.
 */
export function withHeadroom(estimate: bigint): bigint {
  return (estimate * 3n) / 2n + 100_000n;
}
