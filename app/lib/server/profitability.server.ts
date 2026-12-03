import { addDays, zonedDayStart } from "../utils";
import { parseLocalized, type Localized } from "../i18n";
import { all, type AppEnv } from "./db.server";
import type { Range } from "./finance.server";

export type ProductProfit = {
  productId: string | null; // null = unattributed ad spend row
  name: Localized | null;
  leads: number;
  confirmed: number;
  delivered: number;
  returned: number;
  cancelled: number;
  inFlight: number;
  confirmRate: number | null;
  deliveryRate: number | null;
  revenue: number;
  cogs: number;
  deliveryFees: number;
  returnFees: number;
  adSpend: number;
  netProfit: number;
  contribution: number | null; // c: per delivered order, before ads
  returnCost: number | null; // r: avg cost of a returned order
  profitPerLeadBeforeAds: number | null;
  breakEvenCpl: number | null;
  actualCpl: number | null;
  breakEvenCpa: number | null;
  actualCpa: number | null;
  roas: number | null;
};

export type Profitability = { range: Range; rows: ProductProfit[]; unattributed: number; totals: ProductProfit };

const num = (v: unknown) => Number(v) || 0;

function derive(r: Omit<ProductProfit, "netProfit" | "confirmRate" | "deliveryRate" | "contribution" | "returnCost" | "profitPerLeadBeforeAds" | "breakEvenCpl" | "actualCpl" | "breakEvenCpa" | "actualCpa" | "roas">): ProductProfit {
  const confirmRate = r.leads > 0 ? r.confirmed / r.leads : null;
  const closed = r.delivered + r.returned;
  const deliveryRate = closed > 0 ? r.delivered / closed : null;
  const contribution = r.delivered > 0 ? (r.revenue - r.cogs - r.deliveryFees) / r.delivered : null;
  const returnCost = r.returned > 0 ? r.returnFees / r.returned : 0;
  let ppl: number | null = null;
  let cpa: number | null = null;
  if (confirmRate != null && deliveryRate != null && contribution != null) {
    ppl = confirmRate * (deliveryRate * contribution - (1 - deliveryRate) * returnCost);
    if (deliveryRate > 0) cpa = contribution - ((1 - deliveryRate) / deliveryRate) * returnCost;
  }
  return {
    ...r,
    netProfit: r.revenue - r.cogs - r.deliveryFees - r.returnFees - r.adSpend,
    confirmRate,
    deliveryRate,
    contribution,
    returnCost,
    profitPerLeadBeforeAds: ppl,
    breakEvenCpl: ppl,
    actualCpl: r.leads > 0 ? r.adSpend / r.leads : null,
    breakEvenCpa: cpa,
    actualCpa: r.delivered > 0 ? r.adSpend / r.delivered : null,
    roas: r.adSpend > 0 ? r.revenue / r.adSpend : null,
  };
}

const blank = (productId: string | null, name: Localized | null) => ({
  productId, name, leads: 0, confirmed: 0, delivered: 0, returned: 0, cancelled: 0, inFlight: 0,
  revenue: 0, cogs: 0, deliveryFees: 0, returnFees: 0, adSpend: 0,
});

/** Cohort = orders created in the range; ad spend of the same range is what bought them. */
export async function getProfitability(env: AppEnv, range: Range, tz: string): Promise<Profitability> {
  const start = zonedDayStart(range.from, tz);
  const end = zonedDayStart(addDays(range.to, 1), tz);

  // one row per (product, order); share = the product's part of the order subtotal
  const [lines, spend, products] = await Promise.all([
    all<{ product_id: string; status: string; share: number; cost: number; total: number; fee: number; rfee: number }>(
      env.DB,
      `SELECT x.product_id, x.status, x.cost, x.total, x.fee, x.rfee,
              CASE WHEN x.subtotal > 0 THEN x.lt * 1.0 / x.subtotal ELSE 1.0 END AS share
       FROM (
         SELECT oi.product_id AS product_id, o.status AS status, o.subtotal AS subtotal, o.total AS total,
                COALESCE(o.courier_fee, o.shipping_price) AS fee, COALESCE(o.return_fee, 0) AS rfee,
                SUM(oi.line_total) AS lt, SUM(oi.unit_cost * oi.quantity) AS cost
         FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE o.created_at >= ? AND o.created_at < ? AND oi.product_id IS NOT NULL
         GROUP BY oi.product_id, o.id
       ) x`,
      start,
      end,
    ),
    all<{ product_id: string | null; amount: number }>(
      env.DB,
      "SELECT product_id, COALESCE(SUM(amount), 0) AS amount FROM ad_spend WHERE day >= ? AND day <= ? GROUP BY product_id",
      range.from,
      range.to,
    ),
    all<{ id: string; name: string }>(env.DB, "SELECT id, name FROM products"),
  ]);

  const names = new Map(products.map((p) => [p.id, parseLocalized(p.name)]));
  const acc = new Map<string, ReturnType<typeof blank>>();
  const get = (id: string) => {
    let r = acc.get(id);
    if (!r) acc.set(id, (r = blank(id, names.get(id) ?? null)));
    return r;
  };
  for (const l of lines) {
    const r = get(l.product_id);
    r.leads++;
    const share = num(l.share);
    if (l.status === "cancelled") r.cancelled++;
    if (["confirmed", "shipped", "delivered", "returned"].includes(l.status)) r.confirmed++;
    if (l.status === "confirmed" || l.status === "shipped") r.inFlight++;
    if (l.status === "delivered") {
      r.delivered++;
      r.revenue += share * num(l.total);
      r.cogs += num(l.cost);
      r.deliveryFees += share * num(l.fee);
    } else if (l.status === "returned") {
      r.returned++;
      r.returnFees += share * num(l.rfee);
    }
  }
  let unattributed = 0;
  for (const s of spend) {
    if (s.product_id) get(s.product_id).adSpend += num(s.amount);
    else unattributed += num(s.amount);
  }

  const rows = [...acc.values()]
    .map((r) => derive({ ...r, revenue: Math.round(r.revenue), deliveryFees: Math.round(r.deliveryFees), returnFees: Math.round(r.returnFees) }))
    .sort((a, b) => b.netProfit - a.netProfit);

  const t = blank(null, null);
  for (const r of rows) {
    for (const k of ["leads", "confirmed", "delivered", "returned", "cancelled", "inFlight", "revenue", "cogs", "deliveryFees", "returnFees", "adSpend"] as const) t[k] += r[k];
  }
  t.adSpend += unattributed;
  return { range, rows, unattributed, totals: derive(t) };
}
