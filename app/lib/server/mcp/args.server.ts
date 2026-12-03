/**
 * Shared pieces of the MCP tool modules: the Tool type, ToolError, and argument validators.
 * Money is in DZD major units on the way in and out (3900 = 3,900 DZD); D1 keeps minor units.
 */
import { presetRange, type Range } from "../analytics.server";
import { isDay } from "../../utils";
import { toMajor, toMinor } from "../../money";
import { LOCALES, parseLocalized, pick, type Locale, type Localized } from "../../i18n";
import type { StoreSettings } from "../../settings";
import type { Permission } from "../../permissions";
import type { AdminUser } from "../auth.server";
import type { AppEnv } from "../db.server";

/** A failure the model should read and act on (wrong argument, not allowed, not found). */
export class ToolError extends Error {}

export type ToolContext = { env: AppEnv; admin: AdminUser; settings: StoreSettings };
export type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  need?: Permission | Permission[] | "owner";
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  run: (ctx: ToolContext, args: Args) => Promise<Record<string, unknown>>;
};
export type Args = Record<string, unknown>;

// ───────── argument helpers ─────────

export function fail(message: string): never {
  throw new ToolError(message);
}

export function str(a: Args, k: string, max = 300): string | undefined {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") fail(`${k} must be a string`);
  const s = (v as string).trim();
  if (!s) return undefined;
  if (s.length > max) fail(`${k} must be at most ${max} characters`);
  return s;
}

export function required(a: Args, k: string, max = 300): string {
  const s = str(a, k, max);
  if (!s) fail(`${k} is required`);
  return s;
}

export function int(a: Args, k: string, min: number, max: number): number | undefined {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v)) fail(`${k} must be an integer`);
  if ((v as number) < min || (v as number) > max) fail(`${k} must be between ${min} and ${max}`);
  return v as number;
}

/** Major units (DZD), up to two decimals. */
export function money(a: Args, k: string): number | undefined {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) fail(`${k} must be a number (DZD, e.g. 3900)`);
  return v as number;
}

export function oneOf<T extends string>(a: Args, k: string, values: readonly T[]): T | undefined {
  const v = a[k];
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || !(values as readonly string[]).includes(v)) fail(`${k} must be one of: ${values.join(", ")}`);
  return v as T;
}

export function listOf<T extends string>(a: Args, k: string, values: readonly T[]): T[] {
  const v = a[k];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) fail(`${k} must be an array`);
  for (const x of v as unknown[]) if (typeof x !== "string" || !(values as readonly string[]).includes(x)) fail(`${k} must contain only: ${values.join(", ")}`);
  return [...new Set(v as T[])];
}

/** An order reference: an order number (1042) or an order id (uuid). */
export type OrderRef = { id: string } | { number: number };
export const refKey = (r: OrderRef) => ("id" in r ? `id:${r.id}` : `no:${r.number}`);

export function refOf(v: unknown): OrderRef {
  if (typeof v === "number" && Number.isInteger(v) && v > 0) return { number: v };
  if (typeof v === "string" && v.trim()) {
    const s = v.trim().replace(/^#/, "");
    return /^\d+$/.test(s) ? { number: Number(s) } : { id: s };
  }
  return fail("an order is an order number (e.g. 1042) or an order id");
}

export function refsOf(a: Args, k: string, max: number): OrderRef[] {
  const v = a[k];
  if (!Array.isArray(v) || !v.length) fail(`${k} must be a non-empty array of order numbers or ids`);
  if ((v as unknown[]).length > max) fail(`at most ${max} orders per call`);
  const seen = new Map<string, OrderRef>();
  for (const x of v as unknown[]) {
    const r = refOf(x);
    seen.set(refKey(r), r);
  }
  return [...seen.values()];
}

/** A real calendar day. `isDay` checks the shape only ("2026-13-40" passes it). */
export function calendarDay(v: unknown): v is string {
  if (!isDay(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v;
}

export function rangeOf(a: Args, tz: string, dflt: string): Range {
  const from = str(a, "from");
  const to = str(a, "to");
  if (from || to) {
    if (!from || !to) fail("from and to must be given together (YYYY-MM-DD)");
    if (!calendarDay(from) || !calendarDay(to)) fail("from and to must be real dates, YYYY-MM-DD");
    if (from > to) fail("from must not be after to");
    if ((Date.parse(to) - Date.parse(from)) / 86_400_000 + 1 > 400) fail("the range can be at most 400 days");
    return { from, to };
  }
  return presetRange(oneOf(a, "preset", PRESETS) ?? dflt, tz);
}

export const PRESETS = ["today", "yesterday", "7d", "30d", "month", "90d"] as const;
export const RANGE_PROPS = {
  preset: { type: "string", enum: [...PRESETS], description: "Period. Default 30d. Ignored when from/to are given." },
  from: { type: "string", description: "Start day, YYYY-MM-DD (store timezone). Use with to." },
  to: { type: "string", description: "End day, YYYY-MM-DD, inclusive. Use with from." },
};
export const ORDER_REF_SCHEMA = { type: ["integer", "string"], description: "Order number (e.g. 1042) or order id." };
export const STATUS_SCHEMA = {
  type: "string",
  description:
    "An order status key. Built-in keys: new, no_answer, confirmed, shipped, delivered, returned, cancelled. The team can add its own statuses in settings (each belongs to a lifecycle stage); list_orders returns the keys in use.",
};


export const iso = (t: number | null | undefined) => (t == null ? null : new Date(t).toISOString());
export const maj = (v: number | null | undefined) => (v == null ? null : toMajor(v));
export const localName = (v: string | null | undefined, locale: StoreSettings["defaultLocale"]) => pick(parseLocalized(v), locale);

export function bool(a: Args, k: string): boolean | undefined {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") fail(`${k} must be true or false`);
  return v as boolean;
}

/** A non-negative DZD amount converted to minor units, or undefined when absent. */
export function moneyMinor(a: Args, k: string, max = 1_000_000_000): number | undefined {
  const v = money(a, k);
  if (v === undefined) return undefined;
  if (v < 0 || v > max) fail(`${k} must be between 0 and ${max} DZD`);
  return toMinor(v);
}

/**
 * Text in the store languages: either a plain string (stored under `fallback`) or an object
 * { ar?, fr?, en? }. Returns undefined when absent.
 */
export function localized(a: Args, k: string, fallback: Locale, max = 5000): Localized | undefined {
  const v = a[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v === "string") {
    if (v.length > max) fail(`${k} must be at most ${max} characters`);
    return { [fallback]: v.trim() } as Localized;
  }
  if (typeof v !== "object" || Array.isArray(v)) fail(`${k} must be a string or an object like { "ar": "…", "fr": "…" }`);
  const out: Record<string, string> = {};
  for (const [lang, text] of Object.entries(v as Record<string, unknown>)) {
    if (!(LOCALES as readonly string[]).includes(lang)) fail(`${k}: unknown language "${lang}" (use ${LOCALES.join(", ")})`);
    if (typeof text !== "string") fail(`${k}.${lang} must be a string`);
    if ((text as string).length > max) fail(`${k}.${lang} must be at most ${max} characters`);
    out[lang] = (text as string).trim();
  }
  return out as Localized;
}

export const LOCALIZED_SCHEMA = (description: string) => ({
  description: `${description} A string (in the store's default language) or { "ar": "…", "fr": "…", "en": "…" }.`,
  anyOf: [{ type: "string" }, { type: "object", properties: { ar: { type: "string" }, fr: { type: "string" }, en: { type: "string" } }, additionalProperties: false }],
});
