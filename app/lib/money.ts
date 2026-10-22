import type { Locale } from "./i18n";

/** Money is stored in minor units (cents). */
export function toMinor(major: number | string): number {
  const n = typeof major === "string" ? Number(major.replace(",", ".")) : major;
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export function toMajor(minor: number | null | undefined): number {
  return (minor ?? 0) / 100;
}

const CURRENCY_LABELS: Record<string, Partial<Record<Locale, string>>> = {
  DZD: { ar: "د.ج", fr: "DA", en: "DA" },
};

export function currencyLabel(currency: string, locale: Locale) {
  return CURRENCY_LABELS[currency]?.[locale] ?? currency;
}

export function formatNumber(n: number, digits = 0) {
  return n.toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

export function formatMoney(minor: number | null | undefined, currency: string, locale: Locale) {
  const major = toMajor(minor);
  const digits = Number.isInteger(major) ? 0 : 2;
  return `${formatNumber(major, digits)} ${currencyLabel(currency, locale)}`;
}

export function formatPercent(ratio: number | null | undefined, digits = 1) {
  if (ratio == null || !Number.isFinite(ratio)) return "—";
  return `${(ratio * 100).toFixed(digits)}%`;
}
