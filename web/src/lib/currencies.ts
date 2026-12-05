// Where each currency of the plan sits on the map and what the research documents
// say about it. Live numbers replace the reference ones wherever the chain has them.

export type CurrencyCode = "TRY" | "BRL" | "MXN" | "USD" | "JPY" | "EUR";

export interface CurrencyInfo {
  code: CurrencyCode;
  name: string;
  country: string;
  city: string;
  /** [lat, lng] */
  location: [number, number];
  /** Reference annual rate from the product plan, as a fraction. */
  refRate: number;
  side: "yield" | "funding";
  /** Rate token or stablecoin the plan names for it. */
  token: string;
  issuer: string;
  /** "live" means a market for it exists on the L1 today (with a test token). */
  status: "live" | "planned";
  note: string;
  symbol: string;
  /** For a currency that is also earned through a rate token of its own. */
  yieldToken?: string;
  yieldIssuer?: string;
  yieldRefRate?: number;
}

export const CURRENCIES: Record<CurrencyCode, CurrencyInfo> = {
  TRY: {
    code: "TRY",
    name: "Turkish lira",
    country: "Türkiye",
    city: "Istanbul",
    location: [41.01, 28.98],
    refRate: 0.37,
    side: "yield",
    token: "wiTRY",
    issuer: "Brix",
    status: "live",
    note: "Policy rate 37%. Live on the L1 as the test token mTRY.",
    symbol: "₺",
  },
  BRL: {
    code: "BRL",
    name: "Brazilian real",
    country: "Brazil",
    city: "São Paulo",
    location: [-23.55, -46.63],
    refRate: 0.121,
    side: "yield",
    token: "TESOURO",
    issuer: "Etherfuse",
    status: "planned",
    note: "Tokenized Brazilian treasury. First listing wave, with the peso.",
    symbol: "R$",
  },
  MXN: {
    code: "MXN",
    name: "Mexican peso",
    country: "Mexico",
    city: "Mexico City",
    location: [19.43, -99.13],
    refRate: 0.055,
    side: "yield",
    token: "CETES",
    issuer: "Etherfuse",
    status: "planned",
    note: "Tokenized Mexican treasury bills, freely transferable.",
    symbol: "$",
  },
  USD: {
    code: "USD",
    name: "US dollar",
    country: "United States",
    city: "New York",
    location: [40.71, -74.0],
    refRate: 0.04,
    side: "funding",
    token: "USDC",
    issuer: "Circle",
    status: "live",
    note: "Default funding unit and the gas token of the L1.",
    symbol: "$",
  },
  JPY: {
    code: "JPY",
    name: "Japanese yen",
    country: "Japan",
    city: "Tokyo",
    location: [35.68, 139.69],
    refRate: 0.005,
    side: "funding",
    token: "JPYC",
    issuer: "JPYC",
    status: "live",
    note: "The classic funding currency, minted natively on Avalanche. Live as mJPY.",
    symbol: "¥",
  },
  EUR: {
    code: "EUR",
    name: "Euro",
    country: "Euro area",
    city: "Frankfurt",
    location: [50.11, 8.68],
    refRate: 0.025,
    side: "funding",
    token: "EURC",
    issuer: "Circle",
    status: "planned",
    note: "Earned today through waEURS, Aave's EURS deposit bridged from Sepolia. EURC as a loan is planned.",
    symbol: "€",
    yieldToken: "waEURS",
    yieldIssuer: "Aave",
    yieldRefRate: 0.022,
  },
};

export const YIELD_CODES: CurrencyCode[] = ["TRY", "BRL", "MXN"];
export const FUNDING_CODES: CurrencyCode[] = ["USD", "JPY", "EUR"];

export function currency(code: string): CurrencyInfo | undefined {
  return CURRENCIES[code as CurrencyCode];
}
