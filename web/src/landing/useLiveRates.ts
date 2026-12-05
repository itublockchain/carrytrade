import { n } from "@/lib/format";
import { CURRENCIES, FUNDING_CODES, YIELD_CODES, type CurrencyCode } from "@/lib/currencies";
import { useMarkets } from "@/lib/queries";

export interface Rate {
  rate: number;
  /** True when a market on the L1 has this side of the currency. */
  live: boolean;
}

/**
 * Rates of every currency, kept apart by side. A currency can be earned on one market
 * and borrowed on another (the euro: Aave's EURS rate token as collateral, EURC as a
 * planned loan), so "the euro rate" means nothing without saying which side.
 * Live numbers come from the L1's markets; the plan's reference rates fill the rest.
 */
export function useLiveRates() {
  const markets = useMarkets();
  const ms = markets.data ?? [];
  const codes = Object.keys(CURRENCIES) as CurrencyCode[];

  const earn = {} as Record<CurrencyCode, Rate>;
  const fund = {} as Record<CurrencyCode, Rate>;
  for (const code of codes) {
    const c = CURRENCIES[code];
    earn[code] = { rate: c.yieldRefRate ?? c.refRate, live: false };
    fund[code] = { rate: c.refRate, live: false };
  }
  for (const m of ms) {
    const c = m.collateral.currency as CurrencyCode;
    const d = m.debt.currency as CurrencyCode;
    if (earn[c] && m.collateralYield != null) earn[c] = { rate: n(m.collateralYield), live: true };
    if (fund[d]) fund[d] = { rate: n(m.borrowRate), live: true };
  }

  const liveEarn = [...new Set(ms.map((m) => m.collateral.currency))].filter((c): c is CurrencyCode => c in CURRENCIES);
  const liveFund = [...new Set(ms.map((m) => m.debt.currency))].filter((c): c is CurrencyCode => c in CURRENCIES);
  /** What can be earned: whatever the chain lists first, then the plan's other rate tokens. */
  const earnCodes = [...liveEarn, ...YIELD_CODES.filter((c) => !liveEarn.includes(c))];
  /** What can be borrowed, the same way. */
  const fundCodes = [...liveFund, ...FUNDING_CODES.filter((c) => !liveFund.includes(c))];

  /** True if the L1 has a market for this exact pair. */
  const hasPair = (y: CurrencyCode, f: CurrencyCode) => ms.some((m) => m.collateral.currency === y && m.debt.currency === f);

  /** One number per currency for map labels: the live side wins, then the currency's usual side. */
  const rates = {} as Record<CurrencyCode, Rate>;
  for (const code of codes) {
    const home = CURRENCIES[code].side === "yield" ? earn[code] : fund[code];
    rates[code] = home.live ? home : earn[code].live ? earn[code] : fund[code].live ? fund[code] : home;
  }

  const totals = ms.reduce(
    (acc, m) => {
      const pd = n(m.priceDebt.price);
      acc.supplied += n(m.totalSupplyAssets) * pd;
      acc.borrowed += n(m.totalBorrowAssets) * pd;
      return acc;
    },
    { supplied: 0, borrowed: 0 },
  );
  return { earn, fund, rates, earnCodes, fundCodes, hasPair, totals, markets: markets.data, loading: markets.isLoading };
}
