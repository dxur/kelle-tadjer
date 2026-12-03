import { all, bool, first, run, type AppEnv } from "./db.server";
import { normalizePhone } from "../utils";

/**
 * A customer is a phone number (orders.phone_normalized). Every figure is computed from orders; the
 * customers table only holds what the team wrote about the phone (note, blocked flag).
 */

export type CustomerFilter = "all" | "repeat" | "returned" | "blocked";
export type CustomerSort = "last" | "orders" | "spent";

export const CUSTOMERS_PER_PAGE = 50;

export type CustomerRow = {
  phone_normalized: string;
  /** customer_phone of the latest order (keeps the team's formatting) */
  phone: string;
  /** customer_name of the latest order */
  name: string;
  /** region_name of the latest order */
  region: string;
  orders: number;
  delivered: number;
  returned: number;
  cancelled: number;
  /** new / confirmed / shipped */
  open: number;
  /** total of delivered orders, minor units */
  spent: number;
  first_at: number;
  last_at: number;
  note: string | null;
  is_blocked: boolean;
};

/** orders.status lifecycle stages (no_answer is retired). */
export type CustomerOrderStatus = "new" | "confirmed" | "shipped" | "delivered" | "returned" | "cancelled";

export type CustomerOrder = {
  id: string;
  number: number;
  status: CustomerOrderStatus;
  total: number;
  created_at: number;
  region_name: string;
  commune: string | null;
};

export type CustomerDetail = CustomerRow & { orders_list: CustomerOrder[] };

export type CustomerSummary = {
  orders: number;
  delivered: number;
  returned: number;
  cancelled: number;
  /** delivered ÷ (delivered + returned); null when neither happened yet */
  deliveryRate: number | null;
  note: string | null;
  is_blocked: boolean;
};

type RawRow = Omit<CustomerRow, "is_blocked"> & { is_blocked: number };

const latest = (col: string) =>
  `(SELECT l.${col} FROM orders l WHERE l.phone_normalized = o.phone_normalized ORDER BY l.created_at DESC LIMIT 1)`;

/** One row per phone: latest identity fields plus the aggregates. Expects `orders o` with a LEFT JOIN on customers as `c`. */
const AGGREGATE_SELECT = `SELECT o.phone_normalized AS phone_normalized,
    ${latest("customer_phone")} AS phone,
    ${latest("customer_name")} AS name,
    ${latest("region_name")} AS region,
    COUNT(*) AS orders,
    SUM(o.status = 'delivered') AS delivered,
    SUM(o.status = 'returned') AS returned,
    SUM(o.status = 'cancelled') AS cancelled,
    SUM(o.status IN ('new', 'confirmed', 'shipped')) AS open,
    COALESCE(SUM(CASE WHEN o.status = 'delivered' THEN o.total ELSE 0 END), 0) AS spent,
    MIN(o.created_at) AS first_at,
    MAX(o.created_at) AS last_at,
    c.note AS note,
    COALESCE(c.is_blocked, 0) AS is_blocked
  FROM orders o LEFT JOIN customers c ON c.phone_normalized = o.phone_normalized`;

const SORT_SQL: Record<CustomerSort, string> = {
  last: "MAX(o.created_at) DESC",
  orders: "COUNT(*) DESC, MAX(o.created_at) DESC",
  spent: "COALESCE(SUM(CASE WHEN o.status = 'delivered' THEN o.total ELSE 0 END), 0) DESC, MAX(o.created_at) DESC",
};

const toRow = (r: RawRow): CustomerRow => ({ ...r, is_blocked: bool(r.is_blocked) });

/**
 * Customer list, 50 per page. Two queries: the page and the total for the same filters.
 * `q` with 3+ digits matches the phone (any spelling: 0555…, 213555…, 555…); anything else matches
 * a name used on any of the customer's orders.
 */
export async function listCustomers(
  env: AppEnv,
  opts: { q?: string; filter?: CustomerFilter; sort?: CustomerSort; page?: number },
) {
  const q = (opts.q ?? "").trim();
  const filter = opts.filter ?? "all";
  const sort = opts.sort ?? "last";
  const page = Math.max(1, Math.floor(opts.page ?? 1));

  const where: string[] = [];
  const args: Array<string | number> = [];
  const digits = normalizePhone(q);
  if (q && digits.length >= 3) {
    where.push("o.phone_normalized LIKE ?");
    args.push(`%${digits}%`);
  } else if (q) {
    where.push("o.phone_normalized IN (SELECT n.phone_normalized FROM orders n WHERE n.customer_name LIKE ?)");
    args.push(`%${q}%`);
  }
  const having: string[] = [];
  if (filter === "repeat") having.push("COUNT(*) >= 2");
  if (filter === "returned") having.push("SUM(o.status = 'returned') >= 1");
  if (filter === "blocked") having.push("COALESCE(MAX(c.is_blocked), 0) = 1");

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const groupSql = `GROUP BY o.phone_normalized, c.note, c.is_blocked`;
  const havingSql = having.length ? `HAVING ${having.join(" AND ")}` : "";

  const [rows, count] = await Promise.all([
    all<RawRow>(
      env.DB,
      `${AGGREGATE_SELECT} ${whereSql} ${groupSql} ${havingSql} ORDER BY ${SORT_SQL[sort]} LIMIT ? OFFSET ?`,
      ...args,
      CUSTOMERS_PER_PAGE,
      (page - 1) * CUSTOMERS_PER_PAGE,
    ),
    first<{ n: number }>(
      env.DB,
      `SELECT COUNT(*) AS n FROM (SELECT o.phone_normalized FROM orders o LEFT JOIN customers c ON c.phone_normalized = o.phone_normalized ${whereSql} ${groupSql} ${havingSql})`,
      ...args,
    ),
  ]);

  const total = count?.n ?? 0;
  return {
    rows: rows.map(toRow),
    total,
    pages: Math.max(1, Math.ceil(total / CUSTOMERS_PER_PAGE)),
  };
}

/** Aggregate row plus the customer's orders (newest first, max 200). Null when the phone has no orders. */
export async function getCustomer(env: AppEnv, phoneNormalized: string): Promise<CustomerDetail | null> {
  const row = await first<RawRow>(
    env.DB,
    `${AGGREGATE_SELECT} WHERE o.phone_normalized = ? GROUP BY o.phone_normalized, c.note, c.is_blocked`,
    phoneNormalized,
  );
  if (!row) return null;
  const orders = await all<CustomerOrder>(
    env.DB,
    "SELECT id, number, status, total, created_at, region_name, commune FROM orders WHERE phone_normalized = ? ORDER BY created_at DESC LIMIT 200",
    phoneNormalized,
  );
  return { ...toRow(row), orders_list: orders };
}

/** Upsert the team's note and blocked flag for a phone. */
export async function saveCustomer(
  env: AppEnv,
  phoneNormalized: string,
  input: { note: string | null | undefined; is_blocked: boolean },
  adminId: string,
) {
  const note = input.note?.trim().slice(0, 2000) || null;
  await run(
    env.DB,
    `INSERT INTO customers (phone_normalized, note, is_blocked, admin_id, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(phone_normalized) DO UPDATE SET note = excluded.note, is_blocked = excluded.is_blocked,
       admin_id = excluded.admin_id, updated_at = excluded.updated_at`,
    phoneNormalized,
    note,
    input.is_blocked ? 1 : 0,
    adminId,
    Date.now(),
  );
}

/** Small summary for the order screen. Zeros when the phone has no orders. */
export async function customerSummary(env: AppEnv, phoneNormalized: string): Promise<CustomerSummary> {
  const [s, c] = await Promise.all([
    first<{ orders: number; delivered: number; returned: number; cancelled: number }>(
      env.DB,
      `SELECT COUNT(*) AS orders, COALESCE(SUM(o.status = 'delivered'), 0) AS delivered,
         COALESCE(SUM(o.status = 'returned'), 0) AS returned, COALESCE(SUM(o.status = 'cancelled'), 0) AS cancelled
       FROM orders o WHERE o.phone_normalized = ?`,
      phoneNormalized,
    ),
    first<{ note: string | null; is_blocked: number }>(
      env.DB,
      "SELECT note, is_blocked FROM customers WHERE phone_normalized = ?",
      phoneNormalized,
    ),
  ]);
  const delivered = s?.delivered ?? 0;
  const returned = s?.returned ?? 0;
  return {
    orders: s?.orders ?? 0,
    delivered,
    returned,
    cancelled: s?.cancelled ?? 0,
    deliveryRate: delivered + returned > 0 ? delivered / (delivered + returned) : null,
    note: c?.note ?? null,
    is_blocked: bool(c?.is_blocked ?? 0),
  };
}
