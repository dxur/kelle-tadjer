import type { Locale } from "../i18n";
import { pick, parseLocalized } from "../i18n";
import type { StoreSettings } from "../settings";
import type { LandingPage, OrderStatus, ProductOption, ShippingType } from "../types";
import { ORDER_STATUSES } from "../types";
import { isValidPhone, normalizePhone, safeJson, slugify } from "../utils";
import { classifySource, deviceOf, isSource } from "../traffic";
import { bump } from "./cache.server";
import type { ProductRow, RegionRow, VariantRow } from "./catalog.server";
import { variantLabel } from "./catalog.server";
import { all, first, now, placeholders, uid, type AppEnv } from "./db.server";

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
  const shippingPrice = input.shippingType === "home" ? region.home_price : region.desk_price;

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
    if (!(quantity >= 1 && quantity <= 999)) throw new OrderError("invalid_quantity");

    const options = safeJson<ProductOption[]>(p.options, []);
    const productVariants = variants.filter((v) => v.product_id === p.id);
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

    if (p.track_stock) {
      const available = variant ? variant.stock : p.stock;
      if (available < quantity) throw new OrderError("out_of_stock");
      stockUpdates.push(
        variant
          ? db.prepare("UPDATE product_variants SET stock = stock - ? WHERE id = ?").bind(quantity, variant.id)
          : db.prepare("UPDATE products SET stock = stock - ? WHERE id = ?").bind(quantity, p.id),
      );
    }

    const unitPrice = variant?.price ?? p.price;
    const unitCost = variant?.cost_price ?? p.cost_price;
    const lineTotal = offer ? offer.price : unitPrice * quantity;
    const publicShape = { options };
    const label = options.length ? variantLabel(publicShape, selection, defaultLocale) : null;
    const baseSku = p.sku || p.slug.toUpperCase();
    const sku =
      variant?.sku ||
      (options.length
        ? [baseSku, ...selection.map((id, i) => slugify(pick(options[i].values.find((v) => v.id === id)?.label, "fr") || id))].join("-")
        : baseSku);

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

  const total = subtotal + shippingPrice;
  const id = uid();
  const t = now();
  const regionName = pick(parseLocalized(region.name), defaultLocale);

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO orders (
          id, number, status, customer_name, customer_phone, phone_normalized, region_id, region_name, commune, address,
          shipping_type, subtotal, shipping_price, discount, total, cost_total, customer_note, locale, source, page_id,
          utm_source, utm_medium, utm_campaign, utm_content, referrer, ip, country, user_agent, created_at, updated_at,
          traffic_source, device
        ) VALUES (?, (SELECT COALESCE(MAX(number), 1000) + 1 FROM orders), 'new', ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      .prepare("INSERT INTO order_events (id, order_id, type, to_status, created_at) VALUES (?, ?, 'created', 'new', ?)")
      .bind(uid(), id, t),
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

const TIMESTAMP_COLUMN: Partial<Record<OrderStatus, string>> = {
  confirmed: "confirmed_at",
  shipped: "shipped_at",
  delivered: "delivered_at",
  cancelled: "closed_at",
  returned: "closed_at",
};
const CLOSED: OrderStatus[] = ["cancelled", "returned"];

export function isStatus(v: unknown): v is OrderStatus {
  return typeof v === "string" && (ORDER_STATUSES as readonly string[]).includes(v);
}

/** Change status for one or many orders. Restocks on cancel/return, re-reserves when reopened. */
export async function setOrderStatus(env: AppEnv, ids: string[], status: OrderStatus, adminId: string, note?: string) {
  if (!ids.length) return 0;
  const db = env.DB;
  const orders = await all<{ id: string; status: OrderStatus }>(
    db,
    `SELECT id, status FROM orders WHERE id IN (${placeholders(ids.length)})`,
    ...ids,
  );
  const changing = orders.filter((o) => o.status !== status);
  if (!changing.length) return 0;

  const items = await all<{ order_id: string; product_id: string | null; variant_id: string | null; quantity: number }>(
    db,
    `SELECT oi.order_id, oi.product_id, oi.variant_id, oi.quantity FROM order_items oi
     JOIN products p ON p.id = oi.product_id AND p.track_stock = 1
     WHERE oi.order_id IN (${placeholders(changing.length)})`,
    ...changing.map((o) => o.id),
  );

  const t = now();
  const col = TIMESTAMP_COLUMN[status];
  const statements: D1PreparedStatement[] = [];
  let stockTouched = false;

  for (const o of changing) {
    statements.push(
      db
        .prepare(
          `UPDATE orders SET status = ?, updated_at = ?${col ? `, ${col} = COALESCE(${col}, ?)` : ""} WHERE id = ?`,
        )
        .bind(...(col ? [status, t, t, o.id] : [status, t, o.id])),
      db
        .prepare(
          "INSERT INTO order_events (id, order_id, type, from_status, to_status, note, admin_id, created_at) VALUES (?, ?, 'status', ?, ?, ?, ?, ?)",
        )
        .bind(uid(), o.id, o.status, status, note?.trim() || null, adminId, t),
    );
    const wasClosed = CLOSED.includes(o.status);
    const nowClosed = CLOSED.includes(status);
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
  await db.batch(statements);
  if (stockTouched) await bump(env, "catalog");
  return changing.length;
}

export async function addOrderNote(env: AppEnv, orderId: string, note: string, adminId: string) {
  await env.DB.prepare(
    "INSERT INTO order_events (id, order_id, type, note, admin_id, created_at) VALUES (?, ?, 'note', ?, ?, ?)",
  )
    .bind(uid(), orderId, note.trim().slice(0, 1000), adminId, now())
    .run();
}
