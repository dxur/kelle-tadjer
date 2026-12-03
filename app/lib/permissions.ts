/**
 * Staff permissions. Shared by the server guards and the admin UI (no secrets here).
 *
 * Model: `admins.role` is `owner` (everything, incl. settings and the team) or `staff`. A staff
 * member's rights are the JSON array in `admins.permissions`; NULL means "legacy staff" (the
 * behaviour before permissions existed: everything except settings and the team).
 * Presets are only a starting point in the UI — what is stored is the list.
 */
import { CONFIRM_STAGES, type OrderStage, type StatusDef } from "./order-status";

export const PERMISSIONS = [
  "dashboard.view", // KPIs, revenue and profit on the dashboard
  "orders.view_all", // without it: only orders assigned to me, plus unassigned ones I can claim
  "orders.confirm", // move between the new / confirmed / cancelled stages (and their statuses), edit items and customer details, edit customer details
  "orders.fulfill", // ship (send to courier), mark shipped / delivered / returned
  "orders.assign", // assign orders to agents
  "orders.export",
  "orders.delete",
  "catalog.manage", // products, categories, stock
  "marketing.manage", // landing pages, ad spend
  "shipping.manage", // delivery prices, courier account
  "finance.view", // costs, margins, finance reports
  "finance.manage", // expenses, supplier payments, settlements
  "production.manage", // suppliers, materials, purchases, workshop batches
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const PERMISSION_GROUPS: Array<{ group: string; perms: Permission[] }> = [
  { group: "orders", perms: ["orders.view_all", "orders.confirm", "orders.fulfill", "orders.assign", "orders.export", "orders.delete"] },
  { group: "business", perms: ["dashboard.view", "finance.view", "finance.manage", "production.manage"] },
  { group: "store", perms: ["catalog.manage", "marketing.manage", "shipping.manage"] },
];

/** What a staff member with `permissions = NULL` can do (pre-permissions behaviour). */
export const LEGACY_STAFF: Permission[] = PERMISSIONS.filter((p) => p !== "orders.delete");

export const ROLE_PRESETS = {
  manager: LEGACY_STAFF,
  confirmation: ["orders.confirm"],
  fulfillment: ["orders.view_all", "orders.fulfill", "orders.export"],
  accountant: ["dashboard.view", "orders.view_all", "orders.export", "finance.view", "finance.manage"],
  production: ["production.manage", "finance.view"],
} satisfies Record<string, Permission[]>;
export type RolePreset = keyof typeof ROLE_PRESETS;

export function isPermission(v: unknown): v is Permission {
  return typeof v === "string" && (PERMISSIONS as readonly string[]).includes(v);
}

/** Effective permissions from the stored row. */
export function resolvePermissions(role: string, stored: string | null | undefined): Permission[] {
  if (role === "owner") return [...PERMISSIONS];
  if (stored == null) return [...LEGACY_STAFF];
  try {
    const list = JSON.parse(stored);
    return Array.isArray(list) ? list.filter(isPermission) : [];
  } catch {
    return [];
  }
}

export type Subject = { role: string; permissions: readonly Permission[] };

export function can(user: Subject, perm: Permission) {
  return user.role === "owner" || user.permissions.includes(perm);
}

/** The order pipeline is split in two, each part owned by one permission (see CONFIRM_STAGES). */
export function stagePermission(stage: OrderStage): Permission {
  return CONFIRM_STAGES.includes(stage) ? "orders.confirm" : "orders.fulfill";
}

/** May `user` move an order from stage `from` to stage `to`? Needs the rights of both stages. */
export function canMoveOrder(user: Subject, from: OrderStage, to: OrderStage) {
  return can(user, stagePermission(from)) && can(user, stagePermission(to));
}

/**
 * Statuses `user` may pick for an order currently in `current` (a status key), excluding the
 * current one and hidden ones. Same-stage statuses count when the user has that stage's permission.
 */
export function allowedTargets(user: Subject, current: { stage: OrderStage; key: string }, all: readonly StatusDef[]) {
  return all.filter((s) => !s.hidden && s.key !== current.key && canMoveOrder(user, current.stage, s.stage));
}

/** Where to land after login when the dashboard isn't allowed. */
export function homePath(user: Subject) {
  if (can(user, "dashboard.view")) return "/admin";
  if (can(user, "orders.confirm") || can(user, "orders.fulfill") || can(user, "orders.view_all")) return "/admin/orders";
  if (can(user, "finance.view")) return "/admin/finance";
  if (can(user, "production.manage")) return "/admin/production";
  if (can(user, "catalog.manage")) return "/admin/products";
  return "/admin/team";
}

/** Any of these opens the orders screens. */
export const ORDERS_ACCESS: Permission[] = ["orders.view_all", "orders.confirm", "orders.fulfill"];
