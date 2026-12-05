import { WAD } from "@carrywall/math";

/** 1e18 scaled bigint (or its decimal string) to a JS number. Display only. */
export function n(value: bigint | string | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const v = typeof value === "string" ? BigInt(value) : value;
  const neg = v < 0n;
  const a = neg ? -v : v;
  const out = Number(a / WAD) + Number(a % WAD) / 1e18;
  return neg ? -out : out;
}

/** JS number to a 1e18 scaled bigint, with 9 decimals of precision. */
export function toWad(value: number): bigint {
  if (!Number.isFinite(value)) return 0n;
  return BigInt(Math.round(value * 1e9)) * 10n ** 9n;
}

const usdFmt = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });
const compactFmt = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });

export function usd(value: number, compact = false): string {
  if (!Number.isFinite(value)) return "$0";
  if (compact && Math.abs(value) >= 10_000) return `$${compactFmt.format(value)}`;
  return usdFmt.format(value);
}

export function amount(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return "0";
  if (Math.abs(value) >= 10_000_000) return compactFmt.format(value);
  return value.toLocaleString("en-US", { maximumFractionDigits: digits });
}

export function pct(fraction: number, digits = 2): string {
  if (!Number.isFinite(fraction)) return "0%";
  return `${(fraction * 100).toFixed(digits)}%`;
}

export function short(address: string | undefined | null): string {
  if (!address) return "";
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/** Health factor as a number. Infinity without debt. */
export function health(value: bigint | string): number {
  const v = typeof value === "string" ? BigInt(value) : value;
  if (v > 10n ** 30n) return Number.POSITIVE_INFINITY;
  return n(v);
}

export function healthTone(h: number): "pos" | "warn" | "neg" {
  if (h < 1.05) return "neg";
  if (h < 1.2) return "warn";
  return "pos";
}

export function ago(unixSeconds: number): string {
  const s = Math.max(0, Math.floor(Date.now() / 1000 - unixSeconds));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
