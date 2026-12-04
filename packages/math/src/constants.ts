/** 1e18. Token amounts, ratios, prices and annual rates all use this scale. */
export const WAD = 10n ** 18n;

/** Basis point denominator. */
export const BPS = 10_000n;

/** Seconds in the 365 day year used by interest accrual. */
export const YEAR = 365n * 24n * 60n * 60n;

/** Virtual shares and assets added to every share conversion. See SharesLib.sol. */
export const VIRTUAL_SHARES = 10n ** 6n;
export const VIRTUAL_ASSETS = 1n;

/** type(uint256).max, returned as the health factor of a position without debt. */
export const MAX_UINT256 = 2n ** 256n - 1n;
