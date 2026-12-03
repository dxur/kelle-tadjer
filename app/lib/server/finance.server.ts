import { isExpenseCategory, type ExpenseCategory, EXPENSE_CATEGORIES } from "../finance";
import { addDays, isDay, tzOffsetMs, zonedDayStart } from "../utils";
import { presetRange, type Range } from "./analytics.server";
import { all, now, uid, type AppEnv } from "./db.server";

export type { Range };

export type Pnl = {
  delivered: number;
  returned: number;
  revenue: number; // order totals of orders delivered in the range (shipping included)
  cogs: number; // cost_total of those orders
  deliveryFees: number; // courier fee (or customer shipping price when the fee is unknown) on delivered orders
  returnFees: number; // courier return fees on orders returned in the range
  courierFees: number; // deliveryFees + returnFees
  grossProfit: number; // revenue − cogs − courierFees
  adSpend: number;
  expenses: number;
  netProfit: number; // grossProfit − adSpend − expenses
  margin: number | null; // netProfit ÷ revenue
};

export type Position = {
  codInTransit: number; // total of orders currently shipped
  codInTransitCount: number;
  uncollected: number; // delivered totals − courier fees − courier settlements received
  payables: number; // owed to suppliers and workshops
  inventoryValue: number; // materials + finished goods at cost
  capitalIn: number; // owner injections
  capitalOut: number; // owner withdrawals
  capitalNet: number; // capitalIn − capitalOut
  cashEstimate: number; // capitalNet + courier settlements − supplier payments − expenses − ad spend (all time, recorded money only)
  receivables: number; // codInTransit + uncollected
  equityEstimate: number; // cashEstimate + inventoryValue + receivables − payables
  netProfitAllTime: number;
  returnOnCapital: number | null; // netProfitAllTime ÷ capitalNet (null when capitalNet ≤ 0)
};
export type CapitalRow = { id: string; day: string; kind: "injection" | "withdrawal"; amount: number; note: string | null };

export type Finance = {
  range: Range;
  pnl: Pnl;
  expensesByCategory: Array<{ category: ExpenseCategory; amount: number; count: number }>;
  series: Array<{ day: string; revenue: number; netProfit: number }>;
  position: Position;
};

export type ExpenseRow = { id: string; day: string; category: ExpenseCategory; amount: number; note: string | null };
export type SettlementRow = { id: string; day: string; amount: number; note: string | null };
export type Result = { ok: true } | { ok: false; error: string };

/** Range from the URL: a preset (default 30 days) or custom from/to. Same presets as the dashboard. */
export function parseRange(p: URLSearchParams, tz: string): { preset: string; range: Range } {
  const preset = p.get("range") ?? "30d";
  if (preset === "custom" && isDay(p.get("from")) && isDay(p.get("to")) && p.get("from")! <= p.get("to")!) {
    return { preset, range: { from: p.get("from")!, to: p.get("to")! } };
  }
  return { preset, range: presetRange(preset === "custom" ? "30d" : preset, tz) };
}

const num = (v: unknown) => Number(v) || 0;
const DELIVERED_AT = "COALESCE(delivered_at, updated_at)";
const CLOSED_AT = "COALESCE(closed_at, updated_at)";

export async function getFinance(env: AppEnv, range: Range, tz: string): Promise<Finance> {
  const db = env.DB;
  const start = zonedDayStart(range.from, tz);
  const end = zonedDayStart(addDays(range.to, 1), tz);
  const offset = tzOffsetMs(Date.now(), tz);

  const [deliveredRes, returnedRes, adRes, expRes, codRes, deliveredAllRes, settledRes, purchasesRes, batchesRes, paidRes, materialsRes, goodsRes, variantsRes, capRes, expAllRes, adAllRes, retAllRes] =
    await db.batch([
      db
        .prepare(
          `SELECT CAST((${DELIVERED_AT} + ?) / 86400000 AS INTEGER) AS d, COUNT(*) AS n, COALESCE(SUM(total), 0) AS revenue,
             COALESCE(SUM(cost_total), 0) AS cogs, COALESCE(SUM(COALESCE(courier_fee, shipping_price)), 0) AS courier
           FROM orders WHERE status = 'delivered' AND ${DELIVERED_AT} >= ? AND ${DELIVERED_AT} < ? GROUP BY d`,
        )
        .bind(offset, start, end),
      db
        .prepare(
          `SELECT CAST((${CLOSED_AT} + ?) / 86400000 AS INTEGER) AS d, COUNT(*) AS n, COALESCE(SUM(return_fee), 0) AS fees
           FROM orders WHERE status = 'returned' AND ${CLOSED_AT} >= ? AND ${CLOSED_AT} < ? GROUP BY d`,
        )
        .bind(offset, start, end),
      db.prepare("SELECT day, COALESCE(SUM(amount), 0) AS amount FROM ad_spend WHERE day >= ? AND day <= ? GROUP BY day").bind(range.from, range.to),
      db
        .prepare("SELECT day, category, COUNT(*) AS n, COALESCE(SUM(amount), 0) AS amount FROM expenses WHERE day >= ? AND day <= ? GROUP BY day, category")
        .bind(range.from, range.to),
      // ── position (not range-bound)
      db.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS v FROM orders WHERE status = 'shipped'"),
      db.prepare(
        "SELECT COALESCE(SUM(total), 0) AS revenue, COALESCE(SUM(cost_total), 0) AS cogs, COALESCE(SUM(COALESCE(courier_fee, shipping_price)), 0) AS courier FROM orders WHERE status = 'delivered'",
      ),
      db.prepare("SELECT COALESCE(SUM(amount), 0) AS v FROM courier_settlements"),
      db.prepare("SELECT COALESCE(SUM(total), 0) AS v FROM purchases"),
      db.prepare(
        `SELECT COALESCE(SUM(pb.labor_cost_per_piece * COALESCE(x.pieces, 0) + pb.extra_cost), 0) AS v
         FROM production_batches pb
         LEFT JOIN (SELECT batch_id, SUM(received + defective) AS pieces FROM batch_outputs GROUP BY batch_id) x ON x.batch_id = pb.id
         WHERE pb.status = 'received'`,
      ),
      db.prepare("SELECT COALESCE(SUM(amount), 0) AS v FROM supplier_payments"),
      db.prepare("SELECT COALESCE(ROUND(SUM(stock * avg_cost)), 0) AS v FROM materials WHERE is_active = 1"),
      db.prepare(
        `SELECT COALESCE(ROUND(SUM(p.stock * p.cost_price)), 0) AS v FROM products p
         WHERE p.track_stock = 1 AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id)`,
      ),
      db.prepare(
        `SELECT COALESCE(ROUND(SUM(v.stock * COALESCE(v.cost_price, p.cost_price))), 0) AS v
         FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.track_stock = 1`,
      ),
      db.prepare(
        "SELECT COALESCE(SUM(CASE WHEN kind = 'injection' THEN amount END), 0) AS i, COALESCE(SUM(CASE WHEN kind = 'withdrawal' THEN amount END), 0) AS o FROM capital_movements",
      ),
      db.prepare("SELECT COALESCE(SUM(amount), 0) AS v FROM expenses"),
      db.prepare("SELECT COALESCE(SUM(amount), 0) AS v FROM ad_spend"),
      db.prepare("SELECT COALESCE(SUM(return_fee), 0) AS v FROM orders WHERE status = 'returned'"),
    ]);

  // ── P&L from the day rows (one row per store-timezone day)
  type DeliveredDay = { d: number; n: number; revenue: number; cogs: number; courier: number };
  type ReturnedDay = { d: number; n: number; fees: number };
  const delivered = deliveredRes.results as DeliveredDay[];
  const returned = returnedRes.results as ReturnedDay[];
  const ad = adRes.results as Array<{ day: string; amount: number }>;
  const exp = expRes.results as Array<{ day: string; category: string; n: number; amount: number }>;

  const dayOfNum = (d: number) => new Date(d * 86_400_000).toISOString().slice(0, 10);
  const byDay = new Map<string, { revenue: number; cogs: number; courier: number; returnFee: number; ad: number; expenses: number }>();
  const dayRow = (day: string) => {
    let r = byDay.get(day);
    if (!r) byDay.set(day, (r = { revenue: 0, cogs: 0, courier: 0, returnFee: 0, ad: 0, expenses: 0 }));
    return r;
  };
  for (const r of delivered) {
    const x = dayRow(dayOfNum(r.d));
    x.revenue += num(r.revenue);
    x.cogs += num(r.cogs);
    x.courier += num(r.courier);
  }
  for (const r of returned) dayRow(dayOfNum(r.d)).returnFee += num(r.fees);
  for (const r of ad) dayRow(r.day).ad += num(r.amount);
  for (const r of exp) dayRow(r.day).expenses += num(r.amount);

  const sum = <T extends object>(rows: T[], key: keyof T) => rows.reduce((s, r) => s + num(r[key]), 0);
  const revenue = sum(delivered, "revenue");
  const cogs = sum(delivered, "cogs");
  const deliveryFees = sum(delivered, "courier");
  const returnFees = sum(returned, "fees");
  const courierFees = deliveryFees + returnFees;
  const adSpend = sum(ad, "amount");
  const expenses = sum(exp, "amount");
  const grossProfit = revenue - cogs - courierFees;
  const netProfit = grossProfit - adSpend - expenses;

  const categoryMap = new Map<ExpenseCategory, { amount: number; count: number }>();
  for (const r of exp) {
    if (!isExpenseCategory(r.category)) continue;
    const cur = categoryMap.get(r.category) ?? { amount: 0, count: 0 };
    cur.amount += num(r.amount);
    cur.count += num(r.n);
    categoryMap.set(r.category, cur);
  }
  const expensesByCategory = EXPENSE_CATEGORIES.filter((c) => categoryMap.has(c)).map((c) => ({ category: c, ...categoryMap.get(c)! }));

  // ── daily series: every day of the range, so the chart has no gaps
  const series: Finance["series"] = [];
  for (let d = range.from; d <= range.to; d = addDays(d, 1)) {
    const x = byDay.get(d);
    const rev = x?.revenue ?? 0;
    const net = x ? x.revenue - x.cogs - x.courier - x.returnFee - x.ad - x.expenses : 0;
    series.push({ day: d, revenue: rev, netProfit: net });
    if (series.length > 400) break;
  }

  // ── position
  const shipped = codRes.results[0] as { n: number; v: number };
  const deliveredAll = deliveredAllRes.results[0] as { revenue: number; cogs: number; courier: number };
  const settled = num((settledRes.results[0] as { v: number }).v);
  const payables = num((purchasesRes.results[0] as { v: number }).v) + num((batchesRes.results[0] as { v: number }).v) - num((paidRes.results[0] as { v: number }).v);
  const inventoryValue =
    num((materialsRes.results[0] as { v: number }).v) + num((goodsRes.results[0] as { v: number }).v) + num((variantsRes.results[0] as { v: number }).v);
  const cap = capRes.results[0] as { i: number; o: number };
  const capitalIn = num(cap.i);
  const capitalOut = num(cap.o);
  const capitalNet = capitalIn - capitalOut;
  const expAll = num((expAllRes.results[0] as { v: number }).v);
  const adAll = num((adAllRes.results[0] as { v: number }).v);
  const retAll = num((retAllRes.results[0] as { v: number }).v);
  const paid = num((paidRes.results[0] as { v: number }).v);
  const cashEstimate = capitalNet + settled - paid - expAll - adAll;
  const receivables = num(shipped.v) + (num(deliveredAll.revenue) - num(deliveredAll.courier) - settled);
  const equityEstimate = cashEstimate + inventoryValue + receivables - payables;
  const netProfitAllTime = num(deliveredAll.revenue) - num(deliveredAll.cogs) - num(deliveredAll.courier) - retAll - adAll - expAll;

  return {
    range,
    pnl: {
      delivered: sum(delivered, "n"),
      returned: sum(returned, "n"),
      revenue,
      cogs,
      deliveryFees,
      returnFees,
      courierFees,
      grossProfit,
      adSpend,
      expenses,
      netProfit,
      margin: revenue > 0 ? netProfit / revenue : null,
    },
    expensesByCategory,
    series,
    position: {
      codInTransit: num(shipped.v),
      codInTransitCount: num(shipped.n),
      uncollected: num(deliveredAll.revenue) - num(deliveredAll.courier) - settled,
      payables,
      inventoryValue,
      capitalIn,
      capitalOut,
      capitalNet,
      cashEstimate,
      receivables,
      equityEstimate,
      netProfitAllTime,
      returnOnCapital: capitalNet > 0 ? netProfitAllTime / capitalNet : null,
    },
  };
}

/** Expenses in the range (inclusive), newest first. Optional single category. */
export async function listExpenses(env: AppEnv, range: Range, category?: string | null): Promise<ExpenseRow[]> {
  const cat = isExpenseCategory(category) ? category : null;
  const rows = await all<ExpenseRow>(
    env.DB,
    `SELECT id, day, category, amount, note FROM expenses WHERE day >= ? AND day <= ?${cat ? " AND category = ?" : ""} ORDER BY day DESC, created_at DESC`,
    ...(cat ? [range.from, range.to, cat] : [range.from, range.to]),
  );
  return rows;
}

export async function addExpense(
  env: AppEnv,
  adminId: string | null,
  input: { day: string; category: string; amount: number; note?: string | null },
): Promise<Result> {
  if (!isDay(input.day)) return { ok: false, error: "invalid_date" };
  if (!isExpenseCategory(input.category)) return { ok: false, error: "fin_category" };
  const amount = Math.round(Number(input.amount) || 0);
  if (amount <= 0) return { ok: false, error: "invalid_amount" };
  await env.DB.prepare("INSERT INTO expenses (id, day, category, amount, note, admin_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(uid(), input.day, input.category, amount, input.note?.trim().slice(0, 200) || null, adminId, now())
    .run();
  return { ok: true };
}

export async function deleteExpense(env: AppEnv, id: string): Promise<void> {
  await env.DB.prepare("DELETE FROM expenses WHERE id = ?").bind(id).run();
}

/** Courier payments received. With a range: that period (newest first); without: the last 100. */
export async function listSettlements(env: AppEnv, range?: Range): Promise<SettlementRow[]> {
  if (range) {
    return all<SettlementRow>(
      env.DB,
      "SELECT id, day, amount, note FROM courier_settlements WHERE day >= ? AND day <= ? ORDER BY day DESC, created_at DESC",
      range.from,
      range.to,
    );
  }
  return all<SettlementRow>(env.DB, "SELECT id, day, amount, note FROM courier_settlements ORDER BY day DESC, created_at DESC LIMIT 100");
}

export async function addSettlement(env: AppEnv, adminId: string | null, input: { day: string; amount: number; note?: string | null }): Promise<Result> {
  if (!isDay(input.day)) return { ok: false, error: "invalid_date" };
  const amount = Math.round(Number(input.amount) || 0);
  if (amount <= 0) return { ok: false, error: "invalid_amount" };
  await env.DB.prepare("INSERT INTO courier_settlements (id, day, amount, note, admin_id, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(uid(), input.day, amount, input.note?.trim().slice(0, 200) || null, adminId, now())
    .run();
  return { ok: true };
}

export async function deleteSettlement(env: AppEnv, id: string): Promise<void> {
  await env.DB.prepare("DELETE FROM courier_settlements WHERE id = ?").bind(id).run();
}

/** Capital movements, newest first. */
export async function listCapital(env: AppEnv): Promise<CapitalRow[]> {
  return all<CapitalRow>(env.DB, "SELECT id, day, kind, amount, note FROM capital_movements ORDER BY day DESC, created_at DESC LIMIT 500");
}

export async function addCapital(
  env: AppEnv,
  adminId: string | null,
  input: { day: string; kind: string; amount: number; note?: string | null },
): Promise<Result> {
  if (!isDay(input.day)) return { ok: false, error: "invalid_date" };
  if (input.kind !== "injection" && input.kind !== "withdrawal") return { ok: false, error: "fin_kind" };
  const amount = Math.round(Number(input.amount) || 0);
  if (amount <= 0) return { ok: false, error: "invalid_amount" };
  await env.DB.prepare("INSERT INTO capital_movements (id, day, kind, amount, note, admin_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(uid(), input.day, input.kind, amount, input.note?.trim().slice(0, 200) || null, adminId, now())
    .run();
  return { ok: true };
}

export async function deleteCapital(env: AppEnv, id: string): Promise<void> {
  await env.DB.prepare("DELETE FROM capital_movements WHERE id = ?").bind(id).run();
}

/** Average monthly operating expenses over the last 90 days (minor units). */
export async function avgMonthlyExpenses(env: AppEnv, today: string): Promise<number> {
  const from = addDays(today, -89);
  const rows = await all<{ v: number }>(env.DB, "SELECT COALESCE(SUM(amount), 0) AS v FROM expenses WHERE day >= ? AND day <= ?", from, today);
  return Math.round((num(rows[0]?.v) / 90) * 30);
}
