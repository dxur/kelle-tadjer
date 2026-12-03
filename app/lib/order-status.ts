/**
 * Order statuses, shared by the server and the admin UI (no secrets here).
 *
 * Two levels:
 *  - STAGE (`orders.status`): the fixed lifecycle that drives stock, finance, permissions and the
 *    courier sync. new → confirmed → shipped → delivered | returned, or cancelled.
 *  - STATUS (`orders.status_key`): what the team calls it. Defined in Settings (settings key
 *    'order_statuses'); each status belongs to exactly one stage. "No answer ×2", "Call back
 *    tomorrow", "Wrong number"… are statuses of stage `new` (or `cancelled`).
 *
 * The built-in statuses have the stage names as keys (plus `no_answer`), so `setOrderStatus(…,
 * "shipped")` keeps working everywhere. Built-ins can be renamed/recoloured/hidden, never deleted.
 *
 * The parcel (shipments table) is NOT the order: an order has a status; its parcel, if any, has a
 * courier state (app/lib/couriers.ts). Screens show both side by side.
 */
import type { Localized } from "./i18n";

export const ORDER_STAGES = ["new", "confirmed", "shipped", "delivered", "returned", "cancelled"] as const;
export type OrderStage = (typeof ORDER_STAGES)[number];

export const isStage = (v: unknown): v is OrderStage => typeof v === "string" && (ORDER_STAGES as readonly string[]).includes(v);

/** Stages whose orders are closed: stock went back. */
export const CLOSED_STAGES: readonly OrderStage[] = ["cancelled", "returned"];
/** Stages handled by confirmation agents (permission orders.confirm); the rest is fulfillment. */
export const CONFIRM_STAGES: readonly OrderStage[] = ["new", "confirmed", "cancelled"];

/** Badge tones available for statuses (components/ui.tsx TONES). */
export const STATUS_TONES = ["gray", "blue", "violet", "amber", "cyan", "green", "orange", "red"] as const;
export type StatusTone = (typeof STATUS_TONES)[number];

export type StatusDef = {
  /** Stable key stored in orders.status_key. Lowercase slug; built-ins use the stage names. */
  key: string;
  stage: OrderStage;
  /** Team's wording. Empty for a built-in = translated default (`status.<key>`). */
  label: Localized;
  tone: StatusTone;
  builtin: boolean;
  /** Hidden statuses stay valid on existing orders but are not offered any more. */
  hidden: boolean;
};

export const BUILTIN_STATUSES: readonly StatusDef[] = [
  { key: "new", stage: "new", label: {}, tone: "blue", builtin: true, hidden: false },
  { key: "no_answer", stage: "new", label: {}, tone: "amber", builtin: true, hidden: false },
  { key: "confirmed", stage: "confirmed", label: {}, tone: "violet", builtin: true, hidden: false },
  { key: "shipped", stage: "shipped", label: {}, tone: "cyan", builtin: true, hidden: false },
  { key: "delivered", stage: "delivered", label: {}, tone: "green", builtin: true, hidden: false },
  { key: "returned", stage: "returned", label: {}, tone: "orange", builtin: true, hidden: false },
  { key: "cancelled", stage: "cancelled", label: {}, tone: "red", builtin: true, hidden: false },
];

export const MAX_STATUSES = 40;

/**
 * The effective list from the stored settings value: built-ins always present (stored overrides
 * of label/tone/hidden applied), custom ones kept when valid, in stored order.
 */
export function resolveStatuses(stored: unknown): StatusDef[] {
  const list = Array.isArray(stored) ? (stored as Partial<StatusDef>[]) : [];
  const out: StatusDef[] = [];
  const seen = new Set<string>();
  for (const s of list) {
    if (!s || typeof s.key !== "string" || seen.has(s.key) || !/^[a-z0-9_]{1,40}$/.test(s.key)) continue;
    const builtin = BUILTIN_STATUSES.find((b) => b.key === s.key);
    const stage = builtin ? builtin.stage : isStage(s.stage) ? s.stage : null;
    if (!stage) continue;
    seen.add(s.key);
    out.push({
      key: s.key,
      stage,
      label: s.label && typeof s.label === "object" ? (s.label as Localized) : {},
      tone: (STATUS_TONES as readonly string[]).includes(s.tone as string) ? (s.tone as StatusTone) : (builtin?.tone ?? "gray"),
      builtin: !!builtin,
      hidden: s.hidden === true,
    });
    if (out.length >= MAX_STATUSES) break;
  }
  // built-ins missing from the stored list go back after the statuses of their stage
  for (const b of BUILTIN_STATUSES) {
    if (seen.has(b.key)) continue;
    const at = out.map((s) => s.stage).lastIndexOf(b.stage);
    out.splice(at === -1 ? out.length : at + 1, 0, { ...b });
  }
  // a stage's default status (key === stage) can never be hidden: the courier sync relies on it
  for (const s of out) if (s.key === s.stage) s.hidden = false;
  return out;
}

export const statusDef = (list: readonly StatusDef[], key: string | null | undefined) => list.find((s) => s.key === key);

/** Stage of a status key; unknown keys → null. */
export const stageOf = (list: readonly StatusDef[], key: string | null | undefined): OrderStage | null => statusDef(list, key)?.stage ?? null;

/** A URL-safe key for a new custom status. */
export function statusKeyFrom(label: string, taken: readonly string[]) {
  const base =
    label
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 30) || "status";
  let key = base;
  for (let i = 2; taken.includes(key); i++) key = `${base}_${i}`;
  return key;
}

/** Display label of a status: the team's wording, else the translated default. `t`/`tr` come from useAdmin(). */
export function statusLabel(
  def: StatusDef | undefined,
  key: string,
  t: (k: never) => string,
  tr: (v: Localized) => string,
): string {
  const own = def ? tr(def.label) : "";
  if (own) return own;
  return def?.builtin || !def ? t(`status.${key}` as never) : key;
}
