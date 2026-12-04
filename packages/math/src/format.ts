// Decimal strings are only for the edge of the system. Everything between the
// chain and the screen stays bigint.
import { WAD } from "./constants.ts";

/** "1.20" -> 1200000000000000000n. Digits beyond 18 decimals are truncated. */
export function parseWad(value: string): bigint {
  const trimmed = value.trim();
  const match = /^(-?)(\d*)(?:\.(\d*))?$/.exec(trimmed);
  if (!match || (match[2] === "" && (match[3] ?? "") === "")) {
    throw new SyntaxError(`parseWad: not a decimal number: "${value}"`);
  }
  const negative = match[1] === "-";
  const whole = BigInt(match[2] || "0");
  const fraction = BigInt(((match[3] ?? "") + "0".repeat(18)).slice(0, 18));
  const result = whole * WAD + fraction;
  return negative ? -result : result;
}

/** 1200000000000000000n -> "1.2". `decimals` caps the fraction length, truncating. */
export function formatWad(value: bigint, decimals = 18): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / WAD;
  let fraction = (abs % WAD).toString().padStart(18, "0").slice(0, Math.max(0, Math.min(18, decimals)));
  fraction = fraction.replace(/0+$/, "");
  const text = fraction.length > 0 ? `${whole}.${fraction}` : whole.toString();
  return negative && (whole !== 0n || fraction.length > 0) ? `-${text}` : text;
}

/** 0.68e18 -> "68.00". For rates and ratios shown as a percentage. */
export function formatPercent(value: bigint, decimals = 2): string {
  const scale = 10n ** BigInt(decimals);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const scaled = (abs * 100n * scale) / WAD;
  const whole = scaled / scale;
  const fraction = decimals > 0 ? `.${(scaled % scale).toString().padStart(decimals, "0")}` : "";
  return `${negative && scaled !== 0n ? "-" : ""}${whole}${fraction}`;
}
