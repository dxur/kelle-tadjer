import type { Locale } from "../i18n";
import { pick, parseLocalized } from "../i18n";
import type { StoreSettings } from "../settings";
import type { LandingPage, ProductOption, ShippingType } from "../types";
import { CLOSED_STAGES, stageOf, statusDef, type OrderStage } from "../order-status";
import { getOrderStatuses } from "./order-status.server";
import { isValidPhone, normalizePhone, safeJson, slugify } from "../utils";
import { classifySource, deviceOf, isSource } from "../traffic";
import { bump } from "./cache.server";
import type { ProductRow, RegionRow, VariantRow } from "./catalog.server";
import { variantLabel } from "./catalog.server";
import { can, canMoveOrder } from "../permissions";
import type { AdminUser } from "./auth.server";
import { all, first, now, placeholders, uid, type AppEnv } from "./db.server";
import { getSettings } from "./settings.server";

export class OrderError extends Error {
  constructor(
    public code: string,
    public field?: string,
  ) {
    super(code);
  }
}

export type OrderItemInput = {
  productId: string;
  variantId?: string | null;
  selection?: string[];
  quantity: number;
  /** Manual price override in minor units (updateOrderItems only). */
  unitPrice?: number | null;
};

export type OrderInput = {
  locale: Locale;
  customerName: string;
  customerPhone: string;
  regionId: string;
  shippingType: ShippingType;
  commune?: string;
  address?: string;
  note?: string;
  items: OrderItemInput[];
  source: "store" | "page" | "manual";
  /** Only honoured when source === "manual": the confirmation agent who entered the order. */
  manual?: { adminId: string; shippingPrice?: number | null; discount?: number };
  page?: LandingPage | null;
  offerIndex?: number | null;
  utm?: { source?: string; medium?: string; campaign?: string; content?: string };
  referrer?: string;
  /** Classified in the browser (lib/traffic.ts); re-derived from utm/referrer when missing. */
  trafficSource?: string;
  ip?: string;
  country?: string;
  userAgent?: string;
};

export type CreatedOrder = {
  id: string;
  number: number;
  total: number;
  subtotal: number;
  shippingPrice: number;
  currency: string;
  items: Array<{
    productId: string;
    name: string;
    variantLabel: string | null;
    sku: string | null;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  regionName: string;
  phone: string;
  name: string;
  createdAt: number;
};

/**
 * Validate one cart/editor line against fresh catalog rows and return its authoritative price,
 * cost, label and sku. Shared by createOrder and updateOrderItems.
 */
function resolveLine(p: ProductRow, allVariants: VariantRow[], item: OrderItemInput, quantity: number, defaultLocale: Locale) {
  if (!(quantity >= 1 && quantity <= 999)) throw new OrderError("invalid_quantity");
  const options = safeJson<ProductOption[]>(p.options, []);
  const productVariants = allVariants.filter((v) => v.product_id === p.id);
  let selection = item.selection ?? [];
  let variant: VariantRow | undefined;

  if (item.variantId) {
    variant = productVariants.find((v) => v.id === item.variantId);
    if (!variant) throw new OrderError("product_unavailable");
    selection = variant.combo.split("|");
  }
  if (options.length) {
    if (selection.length !== options.length) throw new OrderError("choose_options");
    options.forEach((opt, i) => {
      if (!opt.values.some((v) => v.id === selection[i])) throw new OrderError("choose_options");
    });
    variant ??= productVariants.find((v) => v.combo === selection.join("|"));
  }
  if (variant && !variant.is_active) throw new OrderError("product_unavailable");

  const label = options.length ? variantLabel({ options }, selection, defaultLocale) : null;
  const baseSku = p.sku || p.slug.toUpperCase();
  const sku =
    variant?.sku ||
    (options.length
      ? [baseSku, ...selection.map((id, i) => slugify(pick(options[i].values.find((v) => v.id === id)?.label, "fr") || id))].join("-")
      : baseSku);
  return { variant, unitPrice: variant?.price ?? p.price, unitCost: variant?.cost_price ?? p.cost_price, label, sku };
}

const clean = (s: string | undefined | null, max = 300) => (s ?? "").trim().slice(0, max);

export async function createOrder(env: AppEnv, settings: StoreSettings, input: OrderInput): Promise<CreatedOrder> {
  const db = env.DB;
  const defaultLocale = settings.defaultLocale;

  // ── validate customer fields
  const customerName = clean(input.customerName, 120);
  const phone = clean(input.customerPhone, 30);
  if (customerName.length < 2) throw new OrderError("invalid_name", "customerName");
  if (!isValidPhone(phone)) throw new OrderError("invalid_phone", "customerPhone");
  if (input.shippingType !== "home" && input.shippingType !== "desk") throw new OrderError("invalid_shipping");
  const commune = clean(input.commune, 120);
  const address = clean(input.address, 400);
  if (settings.checkout.requireCommune && !commune) throw new OrderError("required", "commune");
  if (settings.checkout.requireAddressForHome && input.shippingType === "home" && !address)
    throw new OrderError("required", "address");

  if (!input.items.length || input.items.length > 50) throw new OrderError("empty_cart");

  // ── basic abuse protection: max 5 orders per IP per 10 minutes
  if (input.ip) {
    const recent = await first<{ n: number }>(
      db,
      "SELECT COUNT(*) AS n FROM orders WHERE ip = ? AND created_at > ?",
      input.ip,
      now() - 10 * 60_000,
    );
    if ((recent?.n ?? 0) >= 5) throw new OrderError("too_many_orders");
  }

  // ── region
  const region = await first<RegionRow>(db, "SELECT * FROM regions WHERE id = ? AND is_active = 1", input.regionId);
  if (!region) throw new OrderError("invalid_region", "regionId");
  if (input.shippingType === "home" && !region.home_enabled) throw new OrderError("invalid_shipping");
  if (input.shippingType === "desk" && !region.desk_enabled) throw new OrderError("invalid_shipping");
  // manual orders (entered by an agent) may override the shipping price; never from storefront input
  const manual = input.source === "manual" ? input.manual : undefined;
  let shippingPrice = input.shippingType === "home" ? region.home_price : region.desk_price;
  if (manual?.shippingPrice != null) {
    const override = Math.round(Number(manual.shippingPrice));
    if (!Number.isFinite(override) || override < 0) throw new OrderError("invalid_amount", "shippingPrice");
    shippingPrice = override;
  }

  // ── products & variants (fresh, uncached: authoritative prices and stock)
  const productIds = [...new Set(input.items.map((i) => i.productId))];
  const [prodRes, varRes] = await db.batch([
    db.prepare(`SELECT * FROM products WHERE is_active = 1 AND id IN (${placeholders(productIds.length)})`).bind(...productIds),
    db.prepare(`SELECT * FROM product_variants WHERE product_id IN (${placeholders(productIds.length)})`).bind(...productIds),
  ]);
  const products = new Map((prodRes.results as ProductRow[]).map((p) => [p.id, p]));
  const variants = varRes.results as VariantRow[];

  // ── landing page offer (price comes from the stored page, never from the client)
  let offer: { qty: number; price: number } | null = null;
  if (input.source === "page") {
    const page = input.page;
    if (!page || page.status !== "published") throw new OrderError("invalid_page");
    if (input.items.length !== 1 || input.items[0].productId !== page.product_id) throw new OrderError("invalid_page");
    const form = page.blocks.find((b) => b.type === "order_form");
    if (form && form.type === "order_form" && form.offers.length && input.offerIndex != null) {
      const o = form.offers[input.offerIndex];
      if (!o) throw new OrderError("invalid_offer");
      offer = { qty: o.qty, price: o.price };
    }
  }

  const stockUpdates: D1PreparedStatement[] = [];
  let subtotal = 0;
  let costTotal = 0;
  type Line = CreatedOrder["items"][number] & { variantId: string | null; unitCost: number };
  const lines: Line[] = [];

  for (const item of input.items) {
    const p = products.get(item.productId);
    if (!p) throw new OrderError("product_unavailable");
    const quantity = offer ? offer.qty : Math.floor(item.quantity);
    const r = resolveLine(p, variants, item, quantity, defaultLocale);
    const { variant, unitCost, label, sku } = r;
    const unitPrice = r.unitPrice;

    if (p.track_stock) {
      const available = variant ? variant.stock : p.stock;
      if (available < quantity) throw new OrderError("out_of_stock");
      stockUpdates.push(
        variant
          ? db.prepare("UPDATE product_variants SET stock = stock - ? WHERE id = ?").bind(quantity, variant.id)
          : db.prepare("UPDATE products SET stock = stock - ? WHERE id = ?").bind(quantity, p.id),
      );
    }

    const lineTotal = offer ? offer.price : unitPrice * quantity;
    subtotal += lineTotal;
    costTotal += unitCost * quantity;
    lines.push({
      productId: p.id,
      variantId: variant?.id ?? null,
      name: pick(parseLocalized(p.name), defaultLocale),
      variantLabel: label,
      sku,
      quantity,
      unitPrice: offer ? Math.round(offer.price / quantity) : unitPrice,
      unitCost,
      lineTotal,
    });
  }

  // discount is a manual-only override, capped at the subtotal
  const discount = Math.round(Number(manual?.discount ?? 0));
  if (!Number.isFinite(discount) || discount < 0 || discount > subtotal) throw new OrderError("invalid_discount", "discount");

  const total = subtotal - discount + shippingPrice;
  const id = uid();
  const t = now();
  const regionName = pick(parseLocalized(region.name), defaultLocale);

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO orders (
          id, number, status, status_key, customer_name, customer_phone, phone_normalized, region_id, region_name, commune, address,
          shipping_type, subtotal, shipping_price, discount, total, cost_total, customer_note, locale, source, page_id,
          utm_source, utm_medium, utm_campaign, utm_content, referrer, ip, country, user_agent, created_at, updated_at,
          traffic_source, device
        ) VALUES (?, (SELECT COALESCE(MAX(number), 1000) + 1 FROM orders), 'new', 'new', ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        customerName,
        phone,
        normalizePhone(phone),
        region.id,
        regionName,
        commune || null,
        address || null,
        input.shippingType,
        subtotal,
        shippingPrice,
        discount,
        total,
        costTotal,
        clean(input.note, 500) || null,
        input.locale,
        input.source,
        input.page?.id ?? null,
        clean(input.utm?.source, 100) || null,
        clean(input.utm?.medium, 100) || null,
        clean(input.utm?.campaign, 150) || null,
        clean(input.utm?.content, 150) || null,
        clean(input.referrer, 300) || null,
        input.ip || null,
        input.country || null,
        clean(input.userAgent, 300) || null,
        t,
        t,
        isSource(input.trafficSource) ? input.trafficSource : classifySource(input.utm?.source, input.referrer),
        deviceOf(input.userAgent),
      ),
    ...lines.map((l) =>
      db
        .prepare(
          `INSERT INTO order_items (id, order_id, product_id, variant_id, name, variant_label, sku, unit_price, unit_cost, quantity, line_total)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(uid(), id, l.productId, l.variantId, l.name, l.variantLabel, l.sku, l.unitPrice, l.unitCost, l.quantity, l.lineTotal),
    ),
    db
      .prepare("INSERT INTO order_events (id, order_id, type, to_status, admin_id, created_at) VALUES (?, ?, 'created', 'new', ?, ?)")
      .bind(uid(), id, manual?.adminId ?? null, t),
    // the agent who entered the order owns it (created_by stays fixed; assigned_to may change later)
    ...(manual
      ? [
          db
            .prepare("UPDATE orders SET created_by = ?, assigned_to = ?, assigned_at = ? WHERE id = ?")
            .bind(manual.adminId, manual.adminId, t, id),
        ]
      : []),
    ...stockUpdates,
  ];
  await db.batch(statements); // D1 batches run as a single transaction
  if (stockUpdates.length) await bump(env, "catalog");

  const created = await first<{ number: number }>(db, "SELECT number FROM orders WHERE id = ?", id);
  return {
    id,
    number: created!.number,
    total,
    subtotal,
    shippingPrice,
    currency: settings.currency,
    items: lines.map(({ variantId: _v, unitCost: _c, ...l }) => l),
    regionName,
    phone,
    name: customerName,
    createdAt: t,
  };
}

// ───────── status changes ─────────

const TIMESTAMP_COLUMN: Partial<Record<OrderStage, string>> = {
  confirmed: "confirmed_at",
  shipped: "shipped_at",
  delivered: "delivered_at",
  cancelled: "closed_at",
  returned: "closed_at",
};
const CLOSED = CLOSED_STAGES;

/** The acting staff member (only id/role/permissions are needed). */
export type Actor = Pick<AdminUser, "role" | "permissions"> & { id: string | null };

/** Automatic changes (courier sync, cron): every right, logged without an admin. */
export const SYSTEM_ACTOR: Actor = { id: null, role: "owner", permissions: [] };

/** Can `actor` see/act on an order assigned to `assignedTo`? */
export function ownsOrder(actor: Actor, assignedTo: string | null) {
  return can(actor, "orders.view_all") || assignedTo == null || assignedTo === actor.id;
}

/**
 * Change the status (a team status key, built-in or custom) of one or many orders. The key is
 * resolved to its stage: a stage change keeps the full behaviour (timestamps, restock on
 * cancel/return, re-reserve when reopened); a change inside the same stage (new → no_answer) only
 * relabels the order. Unknown or hidden keys are refused (OrderError "invalid_status").
 * Orders the actor may not move (wrong stage permission, or someone else's order) are skipped;
 * an agent without orders.view_all claims the unassigned orders they touch.
 * Returns how many orders changed.
 */
export async function setOrderStatus(env: AppEnv, ids: string[], statusKey: string, actor: Actor, note?: string) {
  if (!ids.length) return 0;
  const def = statusDef(await getOrderStatuses(env), statusKey);
  if (!def || (def.hidden && actor !== SYSTEM_ACTOR)) throw new OrderError("invalid_status");
  const stage = def.stage;
  const db = env.DB;
  const orders = await all<{ id: string; status: OrderStage; status_key: string; assigned_to: string | null }>(
    db,
    `SELECT id, status, status_key, assigned_to FROM orders WHERE id IN (${placeholders(ids.length)})`,
    ...ids,
  );
  const changing = orders.filter((o) => o.status_key !== statusKey && canMoveOrder(actor, o.status, stage) && ownsOrder(actor, o.assigned_to));
  if (!changing.length) return 0;
  const adminId = actor.id;
  const claims = can(actor, "orders.view_all") ? [] : changing.filter((o) => o.assigned_to == null);

  const items = await all<{ order_id: string; product_id: string | null; variant_id: string | null; quantity: number }>(
    db,
    `SELECT oi.order_id, oi.product_id, oi.variant_id, oi.quantity FROM order_items oi
     JOIN products p ON p.id = oi.product_id AND p.track_stock = 1
     WHERE oi.order_id IN (${placeholders(changing.length)})`,
    ...changing.map((o) => o.id),
  );

  const t = now();
  const col = TIMESTAMP_COLUMN[stage];
  const statements: D1PreparedStatement[] = [];
  let stockTouched = false;

  for (const o of changing) {
    const stageChanged = o.status !== stage;
    statements.push(
      db
        .prepare(
          `UPDATE orders SET status = ?, status_key = ?, updated_at = ?${col && stageChanged ? `, ${col} = COALESCE(${col}, ?)` : ""} WHERE id = ?`,
        )
        .bind(...(col && stageChanged ? [stage, statusKey, t, t, o.id] : [stage, statusKey, t, o.id])),
      db
        .prepare(
          "INSERT INTO order_events (id, order_id, type, from_status, to_status, note, admin_id, created_at) VALUES (?, ?, 'status', ?, ?, ?, ?, ?)",
        )
        .bind(uid(), o.id, o.status_key, statusKey, note?.trim() || null, adminId, t),
    );
    const wasClosed = CLOSED.includes(o.status);
    const nowClosed = CLOSED.includes(stage);
    if (wasClosed !== nowClosed) {
      const sign = nowClosed ? 1 : -1; // closing gives stock back, reopening takes it again
      for (const it of items.filter((i) => i.order_id === o.id)) {
        stockTouched = true;
        statements.push(
          it.variant_id
            ? db.prepare("UPDATE product_variants SET stock = stock + ? WHERE id = ?").bind(sign * it.quantity, it.variant_id)
            : db.prepare("UPDATE products SET stock = stock + ? WHERE id = ?").bind(sign * it.quantity, it.product_id),
        );
      }
    }
  }
  for (const o of claims) {
    statements.push(db.prepare("UPDATE orders SET assigned_to = ?, assigned_at = ? WHERE id = ? AND assigned_to IS NULL").bind(adminId, t, o.id));
  }
  await db.batch(statements);
  if (stockTouched) await bump(env, "catalog");
  return changing.length;
}

/** Whether `key` is a status the team currently offers (exists and is not hidden). */
export async function isStatusKey(env: AppEnv, key: unknown): Promise<boolean> {
  if (typeof key !== "string") return false;
  const def = statusDef(await getOrderStatuses(env), key);
  return !!def && !def.hidden;
}

/** The stage of a status key, or null. */
export async function stageForKey(env: AppEnv, key: string) {
  return stageOf(await getOrderStatuses(env), key);
}

/** Assign orders to an agent (null = unassign). Logged on each order's timeline. */
export async function assignOrders(env: AppEnv, ids: string[], agentId: string | null, actorId: string) {
  if (!ids.length) return 0;
  const db = env.DB;
  const agent = agentId ? await first<{ name: string }>(db, "SELECT name FROM admins WHERE id = ? AND is_active = 1", agentId) : null;
  if (agentId && !agent) throw new OrderError("invalid_agent");
  const t = now();
  await db.batch(
    ids.flatMap((id) => [
      db.prepare("UPDATE orders SET assigned_to = ?, assigned_at = ?, updated_at = ? WHERE id = ?").bind(agentId, agentId ? t : null, t, id),
      db
        .prepare("INSERT INTO order_events (id, order_id, type, note, admin_id, created_at) VALUES (?, ?, 'assign', ?, ?, ?)")
        .bind(uid(), id, agent?.name ?? null, actorId, t),
    ]),
  );
  return ids.length;
}

export async function addOrderNote(env: AppEnv, orderId: string, note: string, adminId: string) {
  await env.DB.prepare(
    "INSERT INTO order_events (id, order_id, type, note, admin_id, created_at) VALUES (?, ?, 'note', ?, ?, ?)",
  )
    .bind(uid(), orderId, note.trim().slice(0, 1000), adminId, now())
    .run();
}

// ───────── editing items ─────────

/** Catalog as the items editor needs it (active products; a product with options is orderable only through an active variant). */
export async function loadItemCatalog(env: AppEnv, locale: Locale): Promise<ItemCatalogProduct[]> {
  const [productRows, variantRows] = await Promise.all([
    all<ProductRow>(env.DB, "SELECT * FROM products WHERE is_active = 1 ORDER BY sort_order, created_at DESC"),
    all<VariantRow>(env.DB, "SELECT * FROM product_variants WHERE is_active = 1"),
  ]);
  const byProduct = new Map<string, VariantRow[]>();
  for (const v of variantRows) byProduct.set(v.product_id, [...(byProduct.get(v.product_id) ?? []), v]);
  return productRows
    .map((p) => {
      const options = safeJson<ProductOption[]>(p.options, []);
      const hasOptions = options.length > 0;
      return {
        id: p.id,
        name: parseLocalized(p.name),
        price: p.price,
        trackStock: Boolean(p.track_stock),
        stock: p.stock,
        hasOptions,
        variants: hasOptions
          ? (byProduct.get(p.id) ?? []).map((v) => ({
              id: v.id,
              label: variantLabel({ options }, v.combo.split("|"), locale) ?? v.combo,
              price: v.price,
              stock: v.stock,
            }))
          : [],
      };
    })
    .filter((p) => !p.hasOptions || p.variants.length > 0);
}

export type ItemCatalogProduct = {
  id: string;
  name: Record<string, string>;
  price: number;
  trackStock: boolean;
  stock: number;
  hasOptions: boolean;
  variants: Array<{ id: string; label: string; price: number | null; stock: number }>;
};

/** Why the items of an order cannot be edited right now, or null when they can. */
export async function itemsLockReason(env: AppEnv, orderId: string): Promise<"order_not_editable" | "order_has_parcel" | "not_found" | null> {
  const o = await first<{ status: OrderStage }>(env.DB, "SELECT status FROM orders WHERE id = ?", orderId);
  if (!o) return "not_found";
  if (o.status !== "new" && o.status !== "confirmed") return "order_not_editable";
  const parcel = await first<{ id: string }>(env.DB, "SELECT id FROM shipments WHERE order_id = ? AND is_active = 1 AND tracking IS NOT NULL LIMIT 1", orderId);
  return parcel ? "order_has_parcel" : null;
}

type StoredItem = {
  id: string;
  product_id: string | null;
  variant_id: string | null;
  name: string;
  variant_label: string | null;
  sku: string | null;
  unit_price: number;
  unit_cost: number;
  quantity: number;
};

/**
 * Replace the lines of an order that is still new/confirmed and has no parcel at the courier.
 * Prices default to the current catalog price, or the agent's override; lines that did not change
 * keep their stored cost. Stock is rebalanced (net per product/variant) and totals recomputed, all
 * in one batch. Throws OrderError: not_found, forbidden, order_not_editable, order_has_parcel,
 * empty_cart, product_unavailable, choose_options, invalid_quantity, invalid_amount, out_of_stock,
 * invalid_discount.
 */
export async function updateOrderItems(env: AppEnv, orderId: string, input: OrderItemInput[], actor: Actor) {
  const db = env.DB;
  if (!can(actor, "orders.confirm")) throw new OrderError("forbidden");
  const order = await first<{ id: string; status: OrderStage; assigned_to: string | null; discount: number; shipping_price: number }>(
    db,
    "SELECT id, status, assigned_to, discount, shipping_price FROM orders WHERE id = ?",
    orderId,
  );
  if (!order || !ownsOrder(actor, order.assigned_to)) throw new OrderError("not_found");
  const lock = await itemsLockReason(env, orderId);
  if (lock) throw new OrderError(lock);
  if (!Array.isArray(input) || !input.length || input.length > 50) throw new OrderError("empty_cart");

  const defaultLocale = (await getSettings(env)).defaultLocale;
  const old = await all<StoredItem>(db, "SELECT id, product_id, variant_id, name, variant_label, sku, unit_price, unit_cost, quantity FROM order_items WHERE order_id = ?", orderId);

  const productIds = [...new Set([...input.map((i) => i.productId), ...old.map((o) => o.product_id).filter((x): x is string => !!x)])];
  const [prodRes, varRes] = await db.batch([
    db.prepare(`SELECT * FROM products WHERE id IN (${placeholders(productIds.length)})`).bind(...productIds),
    db.prepare(`SELECT * FROM product_variants WHERE product_id IN (${placeholders(productIds.length)})`).bind(...productIds),
  ]);
  const products = new Map((prodRes.results as ProductRow[]).map((p) => [p.id, p]));
  const variants = varRes.results as VariantRow[];

  type NewLine = StoredItem & { line_total: number; track: boolean };
  const unused = [...old];
  const lines: NewLine[] = [];
  for (const item of input) {
    const p = products.get(String(item.productId));
    if (!p || !p.is_active) throw new OrderError("product_unavailable");
    const quantity = Math.floor(Number(item.quantity));
    const r = resolveLine(p, variants, item, quantity, defaultLocale);
    let unitPrice = r.unitPrice;
    if (item.unitPrice != null) {
      unitPrice = Math.round(Number(item.unitPrice));
      if (!Number.isFinite(unitPrice) || unitPrice < 0) throw new OrderError("invalid_amount", "unitPrice");
    }
    const variantId = r.variant?.id ?? null;
    const same = unused.findIndex((o) => o.product_id === p.id && o.variant_id === variantId && o.quantity === quantity && o.unit_price === unitPrice);
    if (same >= 0) {
      const [kept] = unused.splice(same, 1);
      lines.push({ ...kept, line_total: unitPrice * quantity, track: !!p.track_stock });
    } else {
      lines.push({
        id: uid(),
        product_id: p.id,
        variant_id: variantId,
        name: pick(parseLocalized(p.name), defaultLocale),
        variant_label: r.label,
        sku: r.sku,
        unit_price: unitPrice,
        unit_cost: r.unitCost,
        quantity,
        line_total: unitPrice * quantity,
        track: !!p.track_stock,
      });
    }
  }

  // ── stock: give back the old quantities, take the new ones (net per product/variant)
  const net = new Map<string, { productId: string; variantId: string | null; delta: number }>();
  const addNet = (productId: string | null, variantId: string | null, delta: number) => {
    if (!productId || !products.get(productId)?.track_stock) return;
    const k = variantId ?? `p:${productId}`;
    const e = net.get(k) ?? { productId, variantId, delta: 0 };
    e.delta += delta;
    net.set(k, e);
  };
  for (const o of old) addNet(o.product_id, o.variant_id, -o.quantity);
  for (const l of lines) addNet(l.product_id, l.variant_id, l.quantity);
  const stockStatements: D1PreparedStatement[] = [];
  for (const e of net.values()) {
    if (e.delta === 0) continue;
    const available = e.variantId ? variants.find((v) => v.id === e.variantId)?.stock : products.get(e.productId)?.stock;
    if (e.delta > (available ?? 0)) throw new OrderError("out_of_stock");
    stockStatements.push(
      e.variantId
        ? db.prepare("UPDATE product_variants SET stock = stock - ? WHERE id = ?").bind(e.delta, e.variantId)
        : db.prepare("UPDATE products SET stock = stock - ? WHERE id = ?").bind(e.delta, e.productId),
    );
  }

  const subtotal = lines.reduce((s, l) => s + l.line_total, 0);
  const costTotal = lines.reduce((s, l) => s + l.unit_cost * l.quantity, 0);
  if (order.discount > subtotal) throw new OrderError("invalid_discount", "discount");
  const total = subtotal - order.discount + order.shipping_price;

  // ── human diff for the timeline
  const key = (l: { product_id: string | null; variant_id: string | null }) => `${l.product_id}|${l.variant_id ?? ""}`;
  const label = (l: { name: string; variant_label: string | null }) => `${l.name}${l.variant_label ? ` (${l.variant_label})` : ""}`;
  const before = new Map<string, { label: string; q: number; price: number }>();
  for (const o of old) before.set(key(o), { label: label(o), q: (before.get(key(o))?.q ?? 0) + o.quantity, price: o.unit_price });
  const after = new Map<string, { label: string; q: number; price: number }>();
  for (const l of lines) after.set(key(l), { label: label(l), q: (after.get(key(l))?.q ?? 0) + l.quantity, price: l.unit_price });
  const diff: string[] = [];
  for (const k of new Set([...before.keys(), ...after.keys()])) {
    const b = before.get(k);
    const a = after.get(k);
    const dq = (a?.q ?? 0) - (b?.q ?? 0);
    if (dq > 0) diff.push(`+${dq} ${(a ?? b)!.label}`);
    else if (dq < 0) diff.push(`\u2212${-dq} ${(b ?? a)!.label}`);
    if (a && b && a.price !== b.price) diff.push(`${a.label}: ${b.price / 100} \u2192 ${a.price / 100}`);
  }
  if (!diff.length && !stockStatements.length && total === (await first<{ total: number }>(db, "SELECT total FROM orders WHERE id = ?", orderId))?.total) return;

  const t = now();
  await db.batch([
    db.prepare("DELETE FROM order_items WHERE order_id = ?").bind(orderId),
    ...lines.map((l) =>
      db
        .prepare(
          `INSERT INTO order_items (id, order_id, product_id, variant_id, name, variant_label, sku, unit_price, unit_cost, quantity, line_total)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(uid(), orderId, l.product_id, l.variant_id, l.name, l.variant_label, l.sku, l.unit_price, l.unit_cost, l.quantity, l.line_total),
    ),
    db.prepare("UPDATE orders SET subtotal = ?, cost_total = ?, total = ?, updated_at = ? WHERE id = ?").bind(subtotal, costTotal, total, t, orderId),
    db
      .prepare("INSERT INTO order_events (id, order_id, type, note, admin_id, created_at) VALUES (?, ?, 'items', ?, ?, ?)")
      .bind(uid(), orderId, diff.join(", ").slice(0, 900) || null, actor.id, t),
    ...stockStatements,
  ]);
  if (stockStatements.length) await bump(env, "catalog");
}
