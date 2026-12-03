/**
 * The MCP tool registry. Every tool wraps an existing server function, so the rules live where
 * they already are (permissions, order pipeline, stock, courier). A tool:
 *   • declares `need` — the permission(s) or owner role; tools/list and tools/call both hide the rest
 *   • validates its arguments and throws ToolError (shown to the model) instead of failing with a 500
 *   • checks each order with `ownsOrder` / `canMoveOrder`, the same checks the screens use
 * Money is in DZD major units on the way in and out (3900 = 3,900 DZD); D1 keeps minor units.
 */
import { isStage, stageOf, statusDef, type OrderStage, type StatusDef } from "../../order-status";
import { getOrderStatuses } from "../order-status.server";
import { ORDERS_ACCESS, can, canMoveOrder, type Permission } from "../../permissions";
import { EXPENSE_CATEGORIES, isExpenseCategory } from "../../finance";
import { PARCEL_FILTERS, SEND_LIMIT, type ParcelFilter } from "../../couriers";
import { toMajor, toMinor } from "../../money";
import { parseLocalized, pick } from "../../i18n";
import { dayKey, isDay, safeJson } from "../../utils";
import type { StoreSettings } from "../../settings";
import { satisfies, type AdminUser } from "../auth.server";
import { all, first, type AppEnv } from "../db.server";
import { variantLabel } from "../catalog.server";
import { getDashboard, presetRange, type Kpis, type Range } from "../analytics.server";
import { addExpense, getFinance, listExpenses } from "../finance.server";
import { assignOrders, addOrderNote, OrderError, ownsOrder, setOrderStatus, isStatusKey, type Actor } from "../orders.server";
import { orderWhere, ORDER_SORT, type OrderFilters } from "../order-query.server";
import { listBatches, listMaterials, supplierBalances } from "../production.server";
import type { ProductOption } from "../../types";
import { listParcels, orderShipments, readyToShip, sendOrders, ShipError, syncOne } from "../courier.server";

import { ToolError, fail, str, required, int, money, oneOf, listOf, refOf, refsOf, calendarDay, rangeOf, PRESETS, RANGE_PROPS, ORDER_REF_SCHEMA, STATUS_SCHEMA, refKey, iso, maj, localName, type Args, type OrderRef, type Tool, type ToolContext } from "./args.server";
export { ToolError, type Tool, type ToolContext } from "./args.server";
import { PAGE_TOOLS } from "./pages.tools.server";
import { CRM_TOOLS } from "./crm.tools.server";
import { CATALOG_TOOLS } from "./catalog.tools.server";

/** Label of a status for the store language: the team's wording, else the key made readable. */
function statusText(def: StatusDef | undefined, key: string, locale: "ar" | "fr" | "en") {
  const l = def?.label ?? {};
  return l[locale] || Object.values(l).find(Boolean) || key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}



function shipMessage(e: ShipError) {
  if (e.code === "ship_not_configured") return "ZR Express is not set up: enter its token and key in Shipping settings and switch it on.";
  return `Courier error: ${e.code}`;
}

/** Load the rows behind a set of order references in one query. Missing refs map to undefined. */
type OrderLite = { id: string; number: number; status: OrderStage; status_key: string; assigned_to: string | null };
async function loadOrders(env: AppEnv, refs: OrderRef[]): Promise<Map<string, OrderLite>> {
  const ids = refs.flatMap((r) => ("id" in r ? [r.id] : []));
  const nums = refs.flatMap((r) => ("number" in r ? [r.number] : []));
  const conds: string[] = [];
  if (ids.length) conds.push(`o.id IN (${ids.map(() => "?").join(",")})`);
  if (nums.length) conds.push(`o.number IN (${nums.map(() => "?").join(",")})`);
  const out = new Map<string, OrderLite>();
  if (!conds.length) return out;
  const rows = await all<OrderLite>(env.DB, `SELECT o.id, o.number, o.status, o.status_key, o.assigned_to FROM orders o WHERE ${conds.join(" OR ")}`, ...ids, ...nums);
  const byId = new Map(rows.map((r) => [`id:${r.id}`, r]));
  const byNum = new Map(rows.map((r) => [`no:${r.number}`, r]));
  for (const r of refs) {
    const hit = byId.get(refKey(r)) ?? byNum.get(refKey(r));
    if (hit) out.set(refKey(r), hit);
  }
  return out;
}

const actorOf = (admin: AdminUser): Actor => ({ id: admin.id, role: admin.role, permissions: admin.permissions });

// ───────── orders ─────────

const list_orders: Tool = {
  name: "list_orders",
  description:
    "List orders, newest first, with filters. Each order has a status (the team's own, configurable: `status` key + `status_label`) inside a lifecycle `stage`. Money is in DZD (major units). Agents without the orders.view_all permission only see orders assigned to them or unassigned. Returns { total, page, limit, orders }.",
  inputSchema: {
    type: "object",
    properties: {
      status: { type: "array", items: STATUS_SCHEMA, description: "Only these statuses: status keys (e.g. no_answer, or your own) or lifecycle stages (new, confirmed, shipped, delivered, returned, cancelled)." },
      q: { type: "string", description: "Customer name, phone, commune or order number." },
      from: RANGE_PROPS.from,
      to: RANGE_PROPS.to,
      agent: { type: "string", description: '"me", "none" (unassigned) or a team member id.' },
      limit: { type: "integer", minimum: 1, maximum: 100, description: "Orders per page (default 25)." },
      page: { type: "integer", minimum: 1, description: "Page number, from 1." },
    },
  },
  need: ORDERS_ACCESS,
  annotations: { readOnlyHint: true },
  async run({ env, admin, settings }, a) {
    const f: OrderFilters = {
      q: str(a, "q", 100) ?? "",
      status: [],
      key: [],
      parcel: null,
      from: null,
      to: null,
      region: null,
      source: null,
      page: null,
      product: null,
      shipping: null,
      flag: null,
      agent: str(a, "agent", 64) ?? null,
      sort: "newest",
      pageNum: int(a, "page", 1, 100_000) ?? 1,
      per: int(a, "limit", 1, 100) ?? 25,
    };
    const wanted = a.status == null ? [] : Array.isArray(a.status) ? (a.status as unknown[]) : fail("status must be an array");
    for (const x of wanted) {
      if (typeof x !== "string" || !/^[a-z0-9_]{1,40}$/.test(x)) fail("status must contain status keys or stages");
      if (isStage(x)) f.status.push(x);
      else f.key.push(x);
    }
    const statuses = await getOrderStatuses(env);
    const from = str(a, "from");
    const to = str(a, "to");
    if (from || to) {
      if (!from || !to || !calendarDay(from) || !calendarDay(to) || from > to) fail("from and to must be real dates, YYYY-MM-DD, from not after to");
      f.from = from;
      f.to = to;
    }
    const w = orderWhere(f, settings.timezone, { viewer: { id: admin.id, all: can(admin, "orders.view_all") } });
    const [rows, count] = await Promise.all([
      all<{
        id: string;
        number: number;
        status: OrderStage;
        status_key: string;
        customer_name: string;
        customer_phone: string;
        region_name: string;
        commune: string | null;
        total: number;
        items_summary: string | null;
        agent_name: string | null;
        creator_name: string | null;
        created_at: number;
      }>(
        env.DB,
        `SELECT o.id, o.number, o.status, o.status_key, o.customer_name, o.customer_phone, o.region_name, o.commune, o.total, o.created_at, ag.name AS agent_name, cr.name AS creator_name,
           (SELECT GROUP_CONCAT(oi.quantity || '× ' || oi.name || COALESCE(' (' || oi.variant_label || ')', ''), ' · ') FROM order_items oi WHERE oi.order_id = o.id) AS items_summary
         FROM orders o LEFT JOIN admins ag ON ag.id = o.assigned_to LEFT JOIN admins cr ON cr.id = o.created_by
         ${w.sql} ORDER BY ${ORDER_SORT[f.sort]} LIMIT ? OFFSET ?`,
        ...w.args,
        f.per,
        (f.pageNum - 1) * f.per,
      ),
      first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM orders o ${w.sql}`, ...w.args),
    ]);
    return {
      total: count?.n ?? 0,
      page: f.pageNum,
      limit: f.per,
      orders: rows.map((r) => ({
        id: r.id,
        number: r.number,
        status: r.status_key,
        status_label: statusText(statusDef(statuses, r.status_key), r.status_key, settings.defaultLocale),
        stage: r.status,
        customer: r.customer_name,
        phone: r.customer_phone,
        wilaya: r.region_name,
        commune: r.commune,
        total: toMajor(r.total),
        items: r.items_summary,
        agent: r.agent_name,
        created_by: r.creator_name,
        created_at: iso(r.created_at),
      })),
    };
  },
};

const get_order: Tool = {
  name: "get_order",
  description:
    "One order in full: customer, items, totals, status timeline (events) and courier parcels. Money in DZD (major units). Cost, profit and courier fees are included only for members with finance.view.",
  inputSchema: {
    type: "object",
    properties: { order: { ...ORDER_REF_SCHEMA } },
    required: ["order"],
  },
  need: ORDERS_ACCESS,
  annotations: { readOnlyHint: true },
  async run({ env, admin, settings }, a) {
    const ref = refOf(a.order);
    const row = await first<Record<string, unknown> & { id: string; assigned_to: string | null; agent_name: string | null; creator_name: string | null }>(
      env.DB,
      `SELECT o.*, ag.name AS agent_name, cr.name AS creator_name FROM orders o LEFT JOIN admins ag ON ag.id = o.assigned_to LEFT JOIN admins cr ON cr.id = o.created_by
       WHERE ${"id" in ref ? "o.id = ?" : "o.number = ?"}`,
      "id" in ref ? ref.id : ref.number,
    );
    if (!row || !ownsOrder(actorOf(admin), row.assigned_to)) fail("Order not found");
    const id = row.id;
    const [items, events, shipments] = await Promise.all([
      all<{ name: string; variant_label: string | null; sku: string | null; unit_price: number; unit_cost: number; quantity: number; line_total: number }>(
        env.DB,
        "SELECT name, variant_label, sku, unit_price, unit_cost, quantity, line_total FROM order_items WHERE order_id = ? ORDER BY rowid",
        id,
      ),
      all<{ type: string; from_status: string | null; to_status: string | null; note: string | null; created_at: number; admin_name: string | null }>(
        env.DB,
        `SELECT e.type, e.from_status, e.to_status, e.note, e.created_at, ad.name AS admin_name
         FROM order_events e LEFT JOIN admins ad ON ad.id = e.admin_id WHERE e.order_id = ? ORDER BY e.created_at ASC`,
        id,
      ),
      orderShipments(env, id),
    ]);
    const finance = can(admin, "finance.view");
    const statuses = await getOrderStatuses(env);
    const r = row as Record<string, number | string | null>;
    const out: Record<string, unknown> = {
      id,
      number: r.number,
      status: r.status_key,
      status_label: statusText(statusDef(statuses, r.status_key as string), r.status_key as string, settings.defaultLocale),
      stage: r.status,
      customer: { name: r.customer_name, phone: r.customer_phone, wilaya: r.region_name, commune: r.commune, address: r.address, shipping: r.shipping_type },
      money: {
        currency: settings.currency,
        subtotal: toMajor(r.subtotal as number),
        shipping_price: toMajor(r.shipping_price as number),
        discount: toMajor(r.discount as number),
        total: toMajor(r.total as number),
      },
      customer_note: r.customer_note,
      admin_note: r.admin_note,
      source: r.source,
      utm_source: r.utm_source,
      agent: row.agent_name,
      created_by: row.creator_name,
      dates: {
        created_at: iso(r.created_at as number),
        confirmed_at: iso(r.confirmed_at as number | null),
        shipped_at: iso(r.shipped_at as number | null),
        delivered_at: iso(r.delivered_at as number | null),
        closed_at: iso(r.closed_at as number | null),
      },
      items: items.map((i) => ({
        name: i.name,
        variant: i.variant_label,
        sku: i.sku,
        quantity: i.quantity,
        unit_price: toMajor(i.unit_price),
        line_total: toMajor(i.line_total),
        ...(finance ? { unit_cost: toMajor(i.unit_cost) } : {}),
      })),
      events: events.map((e) => ({
        at: iso(e.created_at),
        type: e.type,
        from: e.from_status,
        to: e.to_status,
        note: e.note,
        by: e.admin_name,
      })),
      shipments: shipments.map((s) => ({
        tracking: s.tracking,
        state: s.state,
        raw_status: s.raw_status,
        cod_amount: toMajor(s.cod_amount),
        is_active: s.is_active,
        error: s.error,
        synced_at: iso(s.synced_at),
        events: s.events,
      })),
    };
    if (finance) {
      const goods = (r.subtotal as number) - (r.discount as number);
      out.finance = {
        cost: toMajor(r.cost_total as number),
        profit_before_courier: toMajor(goods - (r.cost_total as number)),
        courier_fee: maj(r.courier_fee as number | null),
        return_fee: maj(r.return_fee as number | null),
      };
    }
    return out;
  },
};

const update_order_status: Tool = {
  name: "update_order_status",
  description:
    "Move one to 100 orders to a new status, optionally with a note on each timeline. A member can only move orders between the stages their permissions cover (confirmation stages: new, confirmed, cancelled; fulfillment stages: shipped, delivered, returned; a status inside the same stage, such as no_answer or a custom one, only needs that stage's permission). Status keys are configurable by the team: use the `status` values returned by list_orders or get_order, and only orders they can see. Cancelling or returning restocks the items. Returns { changed, skipped } where skipped lists each order that was not changed and why (not_found, not_allowed, already_in_status).",
  inputSchema: {
    type: "object",
    properties: {
      orders: { type: "array", items: ORDER_REF_SCHEMA, minItems: 1, maxItems: 100, description: "Order numbers or ids." },
      status: { ...STATUS_SCHEMA, description: "Target status." },
      note: { type: "string", maxLength: 500, description: "Optional note stored on the order timeline." },
    },
    required: ["orders", "status"],
  },
  need: ORDERS_ACCESS,
  annotations: { destructiveHint: false },
  async run({ env, admin }, a) {
    const refs = refsOf(a, "orders", 100);
    const status = a.status;
    if (typeof status !== "string" || !(await isStatusKey(env, status))) fail("status must be a status key that exists and is not hidden (see the status values of list_orders)");
    const stage = stageOf(await getOrderStatuses(env), status)!;
    const note = str(a, "note", 500);
    const found = await loadOrders(env, refs);
    const skipped: Array<{ order: string | number; reason: string }> = [];
    const allowed: string[] = [];
    const allowedNumbers: number[] = [];
    for (const r of refs) {
      const label = "id" in r ? r.id : r.number;
      const o = found.get(refKey(r));
      if (!o || !ownsOrder(actorOf(admin), o.assigned_to)) skipped.push({ order: label, reason: "not_found" });
      else if (o.status_key === status) skipped.push({ order: o.number, reason: "already_in_status" });
      else if (!canMoveOrder(admin, o.status, stage)) skipped.push({ order: o.number, reason: "not_allowed" });
      else {
        allowed.push(o.id);
        allowedNumbers.push(o.number);
      }
    }
    const changed = await setOrderStatus(env, allowed, status, actorOf(admin), note);
    return { status, changed, changed_orders: allowedNumbers.slice(0, changed), skipped };
  },
};

const add_order_note: Tool = {
  name: "add_order_note",
  description: "Add a note to an order's timeline (internal, not shown to the customer). Up to 1000 characters.",
  inputSchema: {
    type: "object",
    properties: { order: { ...ORDER_REF_SCHEMA }, note: { type: "string", maxLength: 1000 } },
    required: ["order", "note"],
  },
  need: ORDERS_ACCESS,
  async run({ env, admin }, a) {
    const ref = refOf(a.order);
    const note = required(a, "note", 1000);
    const o = (await loadOrders(env, [ref])).get(refKey(ref));
    if (!o || !ownsOrder(actorOf(admin), o.assigned_to)) fail("Order not found");
    await addOrderNote(env, o.id, note, admin.id);
    return { ok: true, order: o.number };
  },
};

const assign_orders: Tool = {
  name: "assign_orders",
  description:
    'Assign one to 100 orders to a team member (their agent), or unassign them with agent "none". Use "me" for yourself. Returns { assigned, skipped }.',
  inputSchema: {
    type: "object",
    properties: {
      orders: { type: "array", items: ORDER_REF_SCHEMA, minItems: 1, maxItems: 100 },
      agent: { type: "string", description: '"me", "none" to unassign, or a team member id.' },
    },
    required: ["orders", "agent"],
  },
  need: "orders.assign",
  async run({ env, admin }, a) {
    const refs = refsOf(a, "orders", 100);
    const agentArg = required(a, "agent", 64);
    const agentId = agentArg === "none" ? null : agentArg === "me" ? admin.id : agentArg;
    const found = await loadOrders(env, refs);
    const ids: string[] = [];
    const skipped: Array<{ order: string | number; reason: string }> = [];
    for (const r of refs) {
      const o = found.get(refKey(r));
      if (!o || !ownsOrder(actorOf(admin), o.assigned_to)) skipped.push({ order: "id" in r ? r.id : r.number, reason: "not_found" });
      else ids.push(o.id);
    }
    if (!ids.length) return { assigned: 0, skipped };
    try {
      await assignOrders(env, ids, agentId, admin.id);
    } catch (e) {
      if (e instanceof OrderError && e.code === "invalid_agent") fail("That team member does not exist or is disabled");
      throw e;
    }
    return { assigned: ids.length, agent: agentId, skipped };
  },
};

const ready_to_ship: Tool = {
  name: "ready_to_ship",
  description: "Confirmed orders that do not have a courier parcel yet, oldest first (max 200). Money in DZD (major units).",
  inputSchema: { type: "object", properties: {} },
  need: "orders.fulfill",
  annotations: { readOnlyHint: true },
  async run({ env, admin }) {
    const rows = await readyToShip(env, admin);
    return {
      orders: rows.map((r) => ({
        id: r.id,
        number: r.number,
        customer: r.customer_name,
        phone: r.customer_phone,
        wilaya: r.region_name,
        wilaya_code: r.wilaya_code,
        commune: r.commune,
        shipping: r.shipping_type,
        total: toMajor(r.total),
      })),
    };
  },
};

const ship_orders: Tool = {
  name: "ship_orders",
  description: `Create ZR Express parcels for confirmed orders (1 to ${SEND_LIMIT} per call). Each order is sent on its own; the result lists what was sent (with tracking numbers) and what failed, and why. Cash on delivery amount = order total.`,
  inputSchema: {
    type: "object",
    properties: { orders: { type: "array", items: ORDER_REF_SCHEMA, minItems: 1, maxItems: SEND_LIMIT } },
    required: ["orders"],
  },
  need: "orders.fulfill",
  async run({ env, admin }, a) {
    const refs = refsOf(a, "orders", SEND_LIMIT);
    const found = await loadOrders(env, refs);
    const ids: string[] = [];
    const notFound: Array<{ order: string | number; error: string }> = [];
    for (const r of refs) {
      const o = found.get(refKey(r));
      if (o) ids.push(o.id);
      else notFound.push({ order: "id" in r ? r.id : r.number, error: "ship_not_found" });
    }
    try {
      const result = await sendOrders(env, ids, actorOf(admin));
      return { sent: result.sent, failed: [...notFound, ...result.failed] };
    } catch (e) {
      if (e instanceof ShipError) fail(shipMessage(e));
      throw e;
    }
  },
};

const sync_shipment: Tool = {
  name: "sync_shipment",
  description: "Refresh the courier status of an order's active parcel from ZR Express now. Returns the parcel's state after the refresh.",
  inputSchema: {
    type: "object",
    properties: { order: { ...ORDER_REF_SCHEMA } },
    required: ["order"],
  },
  need: "orders.fulfill",
  annotations: { readOnlyHint: true },
  async run({ env, admin }, a) {
    const ref = refOf(a.order);
    const o = (await loadOrders(env, [ref])).get(refKey(ref));
    if (!o || !ownsOrder(actorOf(admin), o.assigned_to)) fail("Order not found");
    const before = (await orderShipments(env, o.id)).find((s) => s.is_active && s.tracking);
    if (!before) fail("This order has no active parcel");
    try {
      const r = await syncOne(env, before.id);
      if (!r.ok) fail("ZR Express did not answer, try again later");
    } catch (e) {
      if (e instanceof ShipError) fail(shipMessage(e));
      throw e;
    }
    const after = (await orderShipments(env, o.id)).find((s) => s.is_active && s.tracking);
    return {
      order: o.number,
      shipment: after
        ? { tracking: after.tracking, state: after.state, raw_status: after.raw_status, synced_at: iso(after.synced_at) }
        : null,
    };
  },
};

const list_parcels: Tool = {
  name: "list_parcels",
  description:
    'Courier parcels (ZR Express), newest first. filter: "active" (default, not finished yet), "all", "delivered", "returned" or "issues" (delivery attempted, on hold, lost, unknown). Courier fees only for members with finance.view.',
  inputSchema: {
    type: "object",
    properties: { filter: { type: "string", enum: [...PARCEL_FILTERS], description: 'Default "active".' } },
  },
  need: "orders.fulfill",
  annotations: { readOnlyHint: true },
  async run({ env, admin }, a) {
    const filter: ParcelFilter = oneOf(a, "filter", PARCEL_FILTERS) ?? "active";
    const rows = await listParcels(env, admin, filter);
    const finance = can(admin, "finance.view");
    return {
      filter,
      parcels: rows.map((p) => ({
        id: p.id,
        order: p.number,
        order_id: p.order_id,
        tracking: p.tracking,
        state: p.state,
        raw_status: p.raw_status,
        customer: p.customer_name,
        phone: p.customer_phone,
        wilaya: p.region_name,
        commune: p.commune,
        cod_amount: toMajor(p.cod_amount),
        error: p.error,
        synced_at: iso(p.synced_at),
        ...(finance ? { fee: maj(p.fee), return_fee: maj(p.return_fee) } : {}),
      })),
    };
  },
};

// ───────── dashboard & finance ─────────

const kpiOut = {
  kpis: (k: Kpis) => ({
    orders: k.orders,
    byStatus: k.byStatus,
    confirmationRate: k.confirmationRate,
    deliveryRate: k.deliveryRate,
    cancelRate: k.cancelRate,
    conversionRate: k.conversionRate,
    roas: k.roas,
    visitors: k.visitors,
    views: k.views,
    delivered_revenue: maj(k.deliveredRevenue),
    delivered_goods: maj(k.deliveredGoods),
    gross_profit: maj(k.grossProfit),
    pipeline_value: maj(k.pipelineValue),
    average_order: maj(k.aov),
    ad_spend: maj(k.spend),
    cost_per_confirmed: maj(k.cpa),
    net_profit: maj(k.netProfit),
  }),
};

const dashboard_stats: Tool = {
  name: "dashboard_stats",
  description:
    "Dashboard KPIs for a period, with the previous period of the same length for comparison. Revenue and profit are for delivered orders; profit is after product cost and ad spend. Money in DZD (major units). Default period: 30d.",
  inputSchema: {
    type: "object",
    properties: { ...RANGE_PROPS },
  },
  need: "dashboard.view",
  annotations: { readOnlyHint: true },
  async run({ env, settings }, a) {
    const range = rangeOf(a, settings.timezone, "30d");
    const d = await getDashboard(env, range, settings.timezone);
    return {
      currency: settings.currency,
      range: d.range,
      previous_range: d.prevRange,
      kpis: kpiOut.kpis(d.kpis),
      previous: kpiOut.kpis(d.prevKpis),
      top_products: d.products.slice(0, 10).map((p) => ({
        name: p.name,
        units: p.units,
        orders: p.orders,
        delivered_units: p.delivered_units,
        revenue: toMajor(p.revenue),
        profit: toMajor(p.profit),
        returned: p.returned,
      })),
    };
  },
};

const finance_report: Tool = {
  name: "finance_report",
  description:
    "Profit and loss for a period, plus the cash position today (cash-on-delivery still with the courier, courier money not yet collected, owed to suppliers and workshops, inventory value). Revenue counts orders delivered in the period. Money in DZD (major units). Default period: 30d.",
  inputSchema: { type: "object", properties: { ...RANGE_PROPS } },
  need: "finance.view",
  annotations: { readOnlyHint: true },
  async run({ env, settings }, a) {
    const range = rangeOf(a, settings.timezone, "30d");
    const f = await getFinance(env, range, settings.timezone);
    const p = f.pnl;
    return {
      currency: settings.currency,
      range: f.range,
      pnl: {
        delivered_orders: p.delivered,
        returned_orders: p.returned,
        revenue: toMajor(p.revenue),
        product_cost: toMajor(p.cogs),
        courier_delivery_fees: toMajor(p.deliveryFees),
        courier_return_fees: toMajor(p.returnFees),
        gross_profit: toMajor(p.grossProfit),
        ad_spend: toMajor(p.adSpend),
        expenses: toMajor(p.expenses),
        net_profit: toMajor(p.netProfit),
        margin: p.margin,
      },
      expenses_by_category: f.expensesByCategory.map((c) => ({ category: c.category, amount: toMajor(c.amount), count: c.count })),
      position: {
        cod_with_courier: toMajor(f.position.codInTransit),
        cod_with_courier_orders: f.position.codInTransitCount,
        uncollected_from_courier: toMajor(f.position.uncollected),
        owed_to_suppliers: toMajor(f.position.payables),
        inventory_value: toMajor(f.position.inventoryValue),
      },
    };
  },
};

const list_expenses: Tool = {
  name: "list_expenses",
  description: "Expenses recorded in a period, newest first (max 200 rows), with the total. Money in DZD (major units). Default period: 30d.",
  inputSchema: {
    type: "object",
    properties: {
      ...RANGE_PROPS,
      category: { type: "string", enum: [...EXPENSE_CATEGORIES] },
    },
  },
  need: "finance.view",
  annotations: { readOnlyHint: true },
  async run({ env, settings }, a) {
    const range = rangeOf(a, settings.timezone, "30d");
    const category = oneOf(a, "category", EXPENSE_CATEGORIES);
    const rows = await listExpenses(env, range, category ?? null);
    return {
      range,
      total: toMajor(rows.reduce((s, r) => s + r.amount, 0)),
      count: rows.length,
      expenses: rows.slice(0, 200).map((r) => ({ id: r.id, day: r.day, category: r.category, amount: toMajor(r.amount), note: r.note })),
    };
  },
};

const add_expense: Tool = {
  name: "add_expense",
  description: `Record an expense (rent, salaries, packaging, transport, …). Amount in DZD (major units, e.g. 2500). Categories: ${EXPENSE_CATEGORIES.join(", ")}. Day defaults to today in the store timezone.`,
  inputSchema: {
    type: "object",
    properties: {
      amount: { type: "number", exclusiveMinimum: 0, description: "DZD, e.g. 2500." },
      category: { type: "string", enum: [...EXPENSE_CATEGORIES] },
      day: { type: "string", description: "YYYY-MM-DD. Default: today." },
      note: { type: "string", maxLength: 200 },
    },
    required: ["amount", "category"],
  },
  need: "finance.manage",
  async run({ env, admin, settings }, a) {
    const amount = money(a, "amount");
    if (amount === undefined || amount <= 0 || amount > 1_000_000_000) fail("amount must be above 0 DZD");
    const category = a.category;
    if (!isExpenseCategory(category)) fail(`category must be one of: ${EXPENSE_CATEGORIES.join(", ")}`);
    const day = str(a, "day") ?? dayKey(Date.now(), settings.timezone);
    if (!calendarDay(day)) fail("day must be a real date, YYYY-MM-DD");
    const note = str(a, "note", 200) ?? null;
    const r = await addExpense(env, admin.id, { day, category, amount: toMinor(amount), note });
    if (!r.ok) fail("Invalid expense");
    return { ok: true, day, category, amount, note };
  },
};

// ───────── stock & production ─────────

const LOW_STOCK = 5;

const list_products_stock: Tool = {
  name: "list_products_stock",
  description: `Products and variants with stock and selling price (DZD, major units). Stock at or below ${LOW_STOCK} is flagged low_stock. Cost prices are included only for members with finance.view. Set low_stock_only to see just the flagged ones.`,
  inputSchema: {
    type: "object",
    properties: { low_stock_only: { type: "boolean", description: "Only products and variants flagged low." } },
  },
  need: ["catalog.manage", "production.manage"],
  annotations: { readOnlyHint: true },
  async run({ env, admin, settings }, a) {
    const onlyLow = a.low_stock_only === true;
    const finance = can(admin, "finance.view");
    const [products, variants] = await Promise.all([
      all<{ id: string; name: string; sku: string | null; price: number; cost_price: number; track_stock: number; stock: number; options: string; is_active: number }>(
        env.DB,
        "SELECT id, name, sku, price, cost_price, track_stock, stock, options, is_active FROM products ORDER BY sort_order, created_at LIMIT 500",
      ),
      all<{ id: string; product_id: string; combo: string; sku: string | null; price: number | null; cost_price: number | null; stock: number; is_active: number }>(
        env.DB,
        "SELECT v.id, v.product_id, v.combo, v.sku, v.price, v.cost_price, v.stock, v.is_active FROM product_variants v JOIN products p ON p.id = v.product_id ORDER BY p.sort_order, v.rowid LIMIT 5000",
      ),
    ]);
    const byProduct = new Map<string, typeof variants>();
    for (const v of variants) byProduct.set(v.product_id, [...(byProduct.get(v.product_id) ?? []), v]);
    const locale = settings.defaultLocale;
    const list = products.map((p) => {
      const options = safeJson<ProductOption[]>(p.options, []);
      const vs = byProduct.get(p.id) ?? [];
      const stock = vs.length ? vs.reduce((s, v) => s + v.stock, 0) : p.stock;
      const low = !!p.track_stock && (vs.length ? vs.some((v) => v.is_active && v.stock <= LOW_STOCK) : stock <= LOW_STOCK);
      const row = {
        id: p.id,
        name: localName(p.name, locale) || p.name,
        sku: p.sku,
        active: p.is_active === 1,
        track_stock: p.track_stock === 1,
        stock,
        price: toMajor(p.price),
        ...(finance ? { cost: toMajor(p.cost_price) } : {}),
        low_stock: low,
        variants: vs.map((v) => ({
          id: v.id,
          label: variantLabel({ options }, v.combo.split("|"), locale),
          sku: v.sku,
          active: v.is_active === 1,
          stock: v.stock,
          price: toMajor(v.price ?? p.price),
          ...(finance ? { cost: toMajor(v.cost_price ?? p.cost_price) } : {}),
          low_stock: p.track_stock === 1 && v.is_active === 1 && v.stock <= LOW_STOCK,
        })),
      };
      return row;
    });
    const filtered = onlyLow ? list.filter((p) => p.low_stock || p.variants.some((v) => v.low_stock)) : list;
    return { currency: settings.currency, count: filtered.length, products: filtered };
  },
};

const production_overview: Tool = {
  name: "production_overview",
  description:
    "Workshop and supplier picture: materials with stock and average cost, open workshop batches (draft or in progress), and what is owed to each supplier and workshop. Money in DZD (major units).",
  inputSchema: { type: "object", properties: {} },
  need: "production.manage",
  annotations: { readOnlyHint: true },
  async run({ env, settings }) {
    const [materials, drafts, inProgress, suppliers] = await Promise.all([
      listMaterials(env),
      listBatches(env, "draft", 50),
      listBatches(env, "in_progress", 50),
      supplierBalances(env),
    ]);
    const batch = (b: (typeof drafts)[number]) => ({
      number: b.number,
      status: b.status,
      workshop: b.workshop_name,
      planned: b.planned,
      received: b.received,
      defective: b.defective,
      sent_day: b.sent_day,
      due_day: b.due_day,
      cost: toMajor(b.cost.total),
      cost_is_estimate: b.cost.estimated,
    });
    return {
      currency: settings.currency,
      materials: materials.map((m) => ({
        name: m.name,
        unit: m.unit,
        stock: m.stock,
        avg_cost: toMajor(m.avg_cost),
        stock_value: toMajor(Math.round(m.stock * m.avg_cost)),
        active: m.is_active,
      })),
      open_batches: [...inProgress, ...drafts].map(batch),
      suppliers: suppliers.map((s) => ({
        name: s.name,
        kind: s.kind,
        active: s.is_active,
        purchases: toMajor(s.purchases),
        production: toMajor(s.production),
        paid: toMajor(s.paid),
        owed: toMajor(s.owed),
      })),
    };
  },
};

// ───────── registry ─────────

export const TOOLS: Tool[] = [
  list_orders,
  get_order,
  update_order_status,
  add_order_note,
  assign_orders,
  dashboard_stats,
  finance_report,
  list_expenses,
  add_expense,
  list_products_stock,
  production_overview,
  ready_to_ship,
  ship_orders,
  sync_shipment,
  list_parcels,
  ...PAGE_TOOLS,
  ...CRM_TOOLS,
  ...CATALOG_TOOLS,
];

/** Tools this admin may use. Used by tools/list and, for the same reason, tools/call. */
export function toolsFor(admin: AdminUser): Tool[] {
  return TOOLS.filter((t) => satisfies(admin, t.need));
}

export function findTool(name: string, admin: AdminUser): Tool | undefined {
  return toolsFor(admin).find((t) => t.name === name);
}
