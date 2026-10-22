import { ORDER_STATUSES, type OrderStatus } from "../types";
import { addDays, isDay, normalizePhone, zonedDayStart } from "../utils";

export type OrderFilters = {
  q: string;
  status: OrderStatus[];
  from: string | null;
  to: string | null;
  region: string | null;
  source: "store" | "page" | "manual" | null;
  page: string | null; // landing page id
  product: string | null;
  shipping: "home" | "desk" | null;
  flag: "duplicate" | "returned_before" | null;
  sort: "newest" | "oldest" | "total_desc" | "total_asc";
  pageNum: number;
  per: number;
};

export function parseOrderFilters(url: URL): OrderFilters {
  const p = url.searchParams;
  const status = (p.get("status") ?? "")
    .split(",")
    .filter((s): s is OrderStatus => (ORDER_STATUSES as readonly string[]).includes(s));
  const one = <T extends string>(k: string, allowed: readonly T[]) => {
    const v = p.get(k);
    return v && (allowed as readonly string[]).includes(v) ? (v as T) : null;
  };
  return {
    q: (p.get("q") ?? "").trim().slice(0, 100),
    status,
    from: isDay(p.get("from")) ? p.get("from") : null,
    to: isDay(p.get("to")) ? p.get("to") : null,
    region: p.get("region") || null,
    source: one("source", ["store", "page", "manual"] as const),
    page: p.get("page_id") || null,
    product: p.get("product") || null,
    shipping: one("shipping", ["home", "desk"] as const),
    flag: one("flag", ["duplicate", "returned_before"] as const),
    sort: one("sort", ["newest", "oldest", "total_desc", "total_asc"] as const) ?? "newest",
    pageNum: Math.max(1, Number(p.get("page")) || 1),
    per: Math.min(200, Math.max(10, Number(p.get("per")) || 50)),
  };
}

/** WHERE clause for the orders table aliased as `o`. */
export function orderWhere(f: OrderFilters, tz: string, opts: { ignoreStatus?: boolean } = {}) {
  const where: string[] = [];
  const args: Array<string | number> = [];
  if (f.q) {
    const digits = normalizePhone(f.q);
    const num = Number(f.q.replace(/^#/, ""));
    const parts = ["o.customer_name LIKE ?", "o.commune LIKE ?"];
    args.push(`%${f.q}%`, `%${f.q}%`);
    if (digits.length >= 3) {
      parts.push("o.phone_normalized LIKE ?");
      args.push(`%${digits}%`);
    }
    if (Number.isInteger(num) && num > 0) {
      parts.push("o.number = ?");
      args.push(num);
    }
    where.push(`(${parts.join(" OR ")})`);
  }
  if (!opts.ignoreStatus && f.status.length) {
    where.push(`o.status IN (${f.status.map(() => "?").join(",")})`);
    args.push(...f.status);
  }
  if (f.from) {
    where.push("o.created_at >= ?");
    args.push(zonedDayStart(f.from, tz));
  }
  if (f.to) {
    where.push("o.created_at < ?");
    args.push(zonedDayStart(addDays(f.to, 1), tz));
  }
  if (f.region) {
    where.push("o.region_id = ?");
    args.push(f.region);
  }
  if (f.source) {
    where.push("o.source = ?");
    args.push(f.source);
  }
  if (f.page) {
    where.push("o.page_id = ?");
    args.push(f.page);
  }
  if (f.product) {
    where.push("EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.product_id = ?)");
    args.push(f.product);
  }
  if (f.shipping) {
    where.push("o.shipping_type = ?");
    args.push(f.shipping);
  }
  if (f.flag === "duplicate") {
    where.push("EXISTS (SELECT 1 FROM orders d WHERE d.phone_normalized = o.phone_normalized AND d.id != o.id)");
  }
  if (f.flag === "returned_before") {
    where.push("EXISTS (SELECT 1 FROM orders d WHERE d.phone_normalized = o.phone_normalized AND d.id != o.id AND d.status = 'returned')");
  }
  return { sql: where.length ? `WHERE ${where.join(" AND ")}` : "", args };
}

export const ORDER_SORT: Record<OrderFilters["sort"], string> = {
  newest: "o.created_at DESC",
  oldest: "o.created_at ASC",
  total_desc: "o.total DESC",
  total_asc: "o.total ASC",
};
