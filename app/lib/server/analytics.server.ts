import type { OrderStatus } from "../types";
import { addDays, dayKey, tzOffsetMs, zonedDayStart } from "../utils";
import type { AppEnv } from "./db.server";

export type Range = { from: string; to: string }; // inclusive YYYY-MM-DD in store timezone

/** `untouched` = orders of the stage still at the built-in status 'new' (nobody called yet). */
export type StatusRow = { status: OrderStatus; n: number; total: number; goods: number; cost: number; untouched?: number };

export type Kpis = {
  orders: number;
  byStatus: Record<OrderStatus, number>;
  confirmationRate: number | null; // confirmed-or-later / orders that were called
  deliveryRate: number | null; // delivered / (delivered + returned)
  cancelRate: number | null;
  deliveredRevenue: number; // order totals incl. shipping
  deliveredGoods: number; // products only
  grossProfit: number; // delivered goods − product cost
  pipelineValue: number; // not yet closed (stages new, confirmed, shipped)
  aov: number | null;
  spend: number;
  views: number; // page loads
  visitors: number; // unique browsers per day, summed over the range
  conversionRate: number | null; // orders / visitors
  cpa: number | null; // spend / confirmed
  roas: number | null; // delivered revenue / spend
  netProfit: number; // gross profit − ad spend
};

const CONFIRMED_LIKE = new Set<OrderStatus>(["confirmed", "shipped", "delivered", "returned"]);

/** Conversion uses unique visitors; falls back to page views for days recorded before visitor tracking. */
export const conversion = (orders: number, visitors: number, views: number) =>
  visitors > 0 ? orders / visitors : views > 0 ? orders / views : null;

export function computeKpis(rows: StatusRow[], spend: number, views: number, visitors: number): Kpis {
  const by = Object.fromEntries(rows.map((r) => [r.status, r])) as Partial<Record<OrderStatus, StatusRow>>;
  const n = (s: OrderStatus) => by[s]?.n ?? 0;
  const orders = rows.reduce((s, r) => s + r.n, 0);
  const confirmedLike = rows.filter((r) => CONFIRMED_LIKE.has(r.status)).reduce((s, r) => s + r.n, 0);
  // "no answer", "call back"… are statuses of stage new but the order WAS called: only the plain
  // 'new' status means untouched (rows without `untouched` fall back to the whole stage)
  const called = orders - (by.new ? (by.new.untouched ?? by.new.n) : 0);
  const finished = n("delivered") + n("returned");
  const open = rows.filter((r) => ["new", "confirmed", "shipped"].includes(r.status));
  const notCancelled = rows.filter((r) => r.status !== "cancelled");
  const notCancelledCount = notCancelled.reduce((s, r) => s + r.n, 0);
  const deliveredRevenue = by.delivered?.total ?? 0;
  const deliveredGoods = by.delivered?.goods ?? 0;
  const grossProfit = deliveredGoods - (by.delivered?.cost ?? 0);
  return {
    orders,
    byStatus: {
      new: n("new"),
      confirmed: n("confirmed"),
      shipped: n("shipped"),
      delivered: n("delivered"),
      returned: n("returned"),
      cancelled: n("cancelled"),
    },
    confirmationRate: called > 0 ? confirmedLike / called : null,
    deliveryRate: finished > 0 ? n("delivered") / finished : null,
    cancelRate: orders > 0 ? n("cancelled") / orders : null,
    deliveredRevenue,
    deliveredGoods,
    grossProfit,
    pipelineValue: open.reduce((s, r) => s + r.total, 0),
    aov: notCancelledCount > 0 ? notCancelled.reduce((s, r) => s + r.total, 0) / notCancelledCount : null,
    spend,
    views,
    visitors,
    conversionRate: conversion(orders, visitors, views),
    cpa: spend > 0 && confirmedLike > 0 ? spend / confirmedLike : null,
    roas: spend > 0 ? deliveredRevenue / spend : null,
    netProfit: grossProfit - spend,
  };
}

function bounds(range: Range, tz: string) {
  return { start: zonedDayStart(range.from, tz), end: zonedDayStart(addDays(range.to, 1), tz) };
}

export function previousRange(range: Range): Range {
  const days = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000) + 1;
  return { from: addDays(range.from, -days), to: addDays(range.from, -1) };
}

export function presetRange(preset: string, tz: string): Range {
  const today = dayKey(Date.now(), tz);
  switch (preset) {
    case "today":
      return { from: today, to: today };
    case "yesterday":
      return { from: addDays(today, -1), to: addDays(today, -1) };
    case "7d":
      return { from: addDays(today, -6), to: today };
    case "90d":
      return { from: addDays(today, -89), to: today };
    case "month":
      return { from: `${today.slice(0, 8)}01`, to: today };
    default:
      return { from: addDays(today, -29), to: today };
  }
}

export type Scope = { pageId?: string | null };

const STATUS_SQL = `SELECT status, COUNT(*) AS n, SUM(total) AS total, SUM(subtotal - discount) AS goods, SUM(cost_total) AS cost,
    COALESCE(SUM(status_key = 'new'), 0) AS untouched
  FROM orders WHERE created_at >= ? AND created_at < ?`;

const OUTCOME_SQL = `COUNT(*) AS orders,
  SUM(status IN ('confirmed','shipped','delivered','returned')) AS confirmed,
  SUM(status = 'delivered') AS delivered,
  SUM(CASE WHEN status = 'delivered' THEN total ELSE 0 END) AS revenue`;

type ScopeSum = { scope: string; metric: string; v: number };
type Outcome = { orders: number; confirmed: number; delivered: number; revenue: number };

export async function getDashboard(env: AppEnv, range: Range, tz: string, scope: Scope = {}) {
  const db = env.DB;
  const { start, end } = bounds(range, tz);
  const prev = previousRange(range);
  const pb = bounds(prev, tz);
  const offset = tzOffsetMs(Date.now(), tz);
  // orders filter, and the matching analytics scope (one landing page, or store + all landing pages)
  const [ow, oa]: [string, string[]] = scope.pageId ? [" AND page_id = ?", [scope.pageId]] : ["", []];
  const [sw, sa]: [string, string[]] = scope.pageId ? [" AND scope = ?", [`page:${scope.pageId}`]] : [" AND scope NOT LIKE 'product:%'", []];
  const q = (sql: string, ...args: (string | number)[]) => db.prepare(sql).bind(...args);
  const statSql = `SELECT scope, metric, SUM(value) AS v FROM daily_stats WHERE day >= ? AND day <= ? AND metric IN ('views','visitors','add_to_cart','checkout') AND scope NOT LIKE 'product:%' GROUP BY scope, metric`;
  const spendSql = "SELECT scope, SUM(amount) AS amount FROM ad_spend WHERE day >= ? AND day <= ? GROUP BY scope";

  const [
    statusRes, prevStatusRes, seriesRes, productsRes, regionsRes, pagesRes, statsRes, prevStatsRes,
    spendRes, prevSpendRes, campaignsRes, dailyStatsRes, sourceVisitsRes, sourceOrdersRes, deviceVisitsRes, deviceOrdersRes,
  ] = await db.batch([
    q(`${STATUS_SQL}${ow} GROUP BY status`, start, end, ...oa),
    q(`${STATUS_SQL}${ow} GROUP BY status`, pb.start, pb.end, ...oa),
    q(
      `SELECT CAST((created_at + ?) / 86400000 AS INTEGER) AS d, ${OUTCOME_SQL}
       FROM orders WHERE created_at >= ? AND created_at < ?${ow} GROUP BY d ORDER BY d`,
      offset,
      start,
      end,
      ...oa,
    ),
    q(
      `SELECT oi.product_id, MAX(oi.name) AS name, SUM(oi.quantity) AS units, COUNT(DISTINCT o.id) AS orders,
         SUM(CASE WHEN o.status = 'delivered' THEN oi.quantity ELSE 0 END) AS delivered_units,
         SUM(CASE WHEN o.status = 'delivered' THEN oi.line_total ELSE 0 END) AS revenue,
         SUM(CASE WHEN o.status = 'delivered' THEN oi.line_total - oi.unit_cost * oi.quantity ELSE 0 END) AS profit,
         SUM(o.status = 'returned') AS returned
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
       WHERE o.created_at >= ? AND o.created_at < ? AND o.status != 'cancelled'${ow.replace("page_id", "o.page_id")}
       GROUP BY oi.product_id ORDER BY units DESC LIMIT 10`,
      start,
      end,
      ...oa,
    ),
    q(
      `SELECT region_name AS name, COUNT(*) AS orders, SUM(status = 'delivered') AS delivered,
         SUM(status = 'returned') AS returned, SUM(status = 'cancelled') AS cancelled,
         SUM(CASE WHEN status = 'delivered' THEN total ELSE 0 END) AS revenue
       FROM orders WHERE created_at >= ? AND created_at < ?${ow} GROUP BY region_id ORDER BY orders DESC LIMIT 12`,
      start,
      end,
      ...oa,
    ),
    q(
      `SELECT page_id, ${OUTCOME_SQL}, SUM(status = 'returned') AS returned,
         SUM(CASE WHEN status = 'delivered' THEN subtotal - discount - cost_total ELSE 0 END) AS profit
       FROM orders WHERE created_at >= ? AND created_at < ? GROUP BY page_id`,
      start,
      end,
    ),
    q(statSql, range.from, range.to),
    q(statSql, prev.from, prev.to),
    q(spendSql, range.from, range.to),
    q(spendSql, prev.from, prev.to),
    q(
      `SELECT COALESCE(utm_source, '') AS source, COALESCE(utm_campaign, '') AS campaign, ${OUTCOME_SQL}
       FROM orders WHERE created_at >= ? AND created_at < ?${ow} AND (utm_source IS NOT NULL OR utm_campaign IS NOT NULL)
       GROUP BY utm_source, utm_campaign ORDER BY orders DESC LIMIT 15`,
      start,
      end,
      ...oa,
    ),
    q(
      `SELECT day, metric, SUM(value) AS v FROM daily_stats WHERE day >= ? AND day <= ? AND metric IN ('views','visitors')${sw} GROUP BY day, metric`,
      range.from,
      range.to,
      ...sa,
    ),
    q(`SELECT dim, SUM(value) AS v FROM daily_stats WHERE day >= ? AND day <= ? AND metric = 'source'${sw} GROUP BY dim`, range.from, range.to, ...sa),
    q(
      `SELECT COALESCE(traffic_source, 'direct') AS dim, ${OUTCOME_SQL} FROM orders WHERE created_at >= ? AND created_at < ?${ow} GROUP BY dim`,
      start,
      end,
      ...oa,
    ),
    q(`SELECT dim, SUM(value) AS v FROM daily_stats WHERE day >= ? AND day <= ? AND metric = 'device'${sw} GROUP BY dim`, range.from, range.to, ...sa),
    q(
      `SELECT COALESCE(device, 'desktop') AS dim, ${OUTCOME_SQL} FROM orders WHERE created_at >= ? AND created_at < ?${ow} GROUP BY dim`,
      start,
      end,
      ...oa,
    ),
  ]);

  const inScope = (sc: string) => (scope.pageId ? sc === `page:${scope.pageId}` : sc === "store" || sc.startsWith("page:"));
  const sum = (rows: ScopeSum[], metric: string) => rows.filter((r) => r.metric === metric && inScope(r.scope)).reduce((s, r) => s + (r.v ?? 0), 0);
  const spendSum = (rows: Array<{ scope: string; amount: number }>) => rows.filter((r) => inScope(r.scope)).reduce((s, r) => s + (r.amount ?? 0), 0);

  const stats = statsRes.results as ScopeSum[];
  const prevStats = prevStatsRes.results as ScopeSum[];
  const kpis = computeKpis(statusRes.results as StatusRow[], spendSum(spendRes.results as never), sum(stats, "views"), sum(stats, "visitors"));
  const prevKpis = computeKpis(prevStatusRes.results as StatusRow[], spendSum(prevSpendRes.results as never), sum(prevStats, "views"), sum(prevStats, "visitors"));

  // ── daily series (every day in range, so charts have no gaps)
  const byDay = new Map(
    (seriesRes.results as Array<Outcome & { d: number }>).map((r) => [new Date(r.d * 86_400_000).toISOString().slice(0, 10), r]),
  );
  const statByDay = new Map<string, { views: number; visitors: number }>();
  for (const r of dailyStatsRes.results as Array<{ day: string; metric: string; v: number }>) {
    const cur = statByDay.get(r.day) ?? { views: 0, visitors: 0 };
    cur[r.metric as "views" | "visitors"] = r.v;
    statByDay.set(r.day, cur);
  }
  const series: Array<{ day: string; orders: number; confirmed: number; delivered: number; revenue: number; views: number; visitors: number }> = [];
  for (let d = range.from; d <= range.to; d = addDays(d, 1)) {
    const r = byDay.get(d);
    const st = statByDay.get(d);
    series.push({
      day: d,
      orders: r?.orders ?? 0,
      confirmed: r?.confirmed ?? 0,
      delivered: r?.delivered ?? 0,
      revenue: r?.revenue ?? 0,
      views: st?.views ?? 0,
      visitors: st?.visitors ?? 0,
    });
    if (series.length > 400) break;
  }

  // ── funnel: visitors → added to cart → started checkout → ordered → confirmed → delivered
  // Landing pages have no cart: there, starting the order form counts as passing the cart step too,
  // so the combined funnel stays consistent (each step ≤ the one before).
  const pageCheckouts = stats.filter((r) => r.metric === "checkout" && r.scope.startsWith("page:")).reduce((s, r) => s + r.v, 0);
  const funnel = {
    visitors: kpis.visitors,
    addToCart: scope.pageId ? null : sum(stats, "add_to_cart") + pageCheckouts,
    checkout: sum(stats, "checkout"),
    orders: kpis.orders,
    confirmed: kpis.byStatus.confirmed + kpis.byStatus.shipped + kpis.byStatus.delivered + kpis.byStatus.returned,
    delivered: kpis.byStatus.delivered,
  };

  // ── traffic sources & devices: visitors next to what they ordered
  const mergeDims = (visits: Array<{ dim: string; v: number }>, orders: Array<Outcome & { dim: string }>) => {
    const map = new Map<string, { dim: string; visitors: number } & Outcome>();
    const get = (dim: string) => map.get(dim) ?? map.set(dim, { dim, visitors: 0, orders: 0, confirmed: 0, delivered: 0, revenue: 0 }).get(dim)!;
    for (const v of visits) get(v.dim || "direct").visitors += v.v;
    for (const o of orders) Object.assign(get(o.dim || "direct"), { orders: o.orders, confirmed: o.confirmed, delivered: o.delivered, revenue: o.revenue });
    return [...map.values()]
      .map((r) => ({ ...r, conversionRate: r.visitors > 0 ? r.orders / r.visitors : null }))
      .sort((a, b) => b.visitors - a.visitors || b.orders - a.orders);
  };
  const traffic = mergeDims(sourceVisitsRes.results as never, sourceOrdersRes.results as never).slice(0, 12);
  const devices = mergeDims(deviceVisitsRes.results as never, deviceOrdersRes.results as never);

  // ── per-source performance (store vs each landing page)
  const pageTitles = new Map(
    (await db.prepare("SELECT id, title, slug, status FROM pages").all<{ id: string; title: string; slug: string; status: string }>()).results.map((p) => [p.id, p]),
  );
  const metricOf = (sc: string, metric: string) => stats.filter((r) => r.scope === sc && r.metric === metric).reduce((s, r) => s + r.v, 0);
  const spendMap = new Map((spendRes.results as Array<{ scope: string; amount: number }>).map((r) => [r.scope, r.amount ?? 0]));
  type SourceRow = Outcome & { page_id: string | null; returned: number; profit: number };
  const sourceRows = pagesRes.results as SourceRow[];
  const sources = ["store", ...[...pageTitles.keys()].map((id) => `page:${id}`)]
    .map((scopeKey) => {
      const pageId = scopeKey === "store" ? null : scopeKey.slice(5);
      const r = sourceRows.find((x) => x.page_id === pageId);
      const views = metricOf(scopeKey, "views");
      const visitors = metricOf(scopeKey, "visitors");
      const spend = spendMap.get(scopeKey) ?? 0;
      const orders = r?.orders ?? 0;
      const confirmed = r?.confirmed ?? 0;
      const delivered = r?.delivered ?? 0;
      const returned = r?.returned ?? 0;
      const revenue = r?.revenue ?? 0;
      const page = pageId ? pageTitles.get(pageId) : null;
      return {
        scope: scopeKey,
        pageId,
        title: page?.title ?? null,
        slug: page?.slug ?? null,
        status: page?.status ?? null,
        views,
        visitors,
        orders,
        confirmed,
        delivered,
        spend,
        revenue,
        profit: (r?.profit ?? 0) - spend,
        conversionRate: conversion(orders, visitors, views),
        confirmationRate: orders > 0 ? confirmed / orders : null,
        deliveryRate: delivered + returned > 0 ? delivered / (delivered + returned) : null,
        cpa: spend > 0 && confirmed > 0 ? spend / confirmed : null,
        roas: spend > 0 ? revenue / spend : null,
      };
    })
    .filter((x) => x.orders > 0 || x.views > 0 || x.spend > 0)
    .sort((a, b) => b.orders - a.orders);

  return {
    range,
    prevRange: prev,
    kpis,
    prevKpis,
    series,
    funnel,
    traffic,
    devices,
    products: productsRes.results as Array<{
      product_id: string;
      name: string;
      units: number;
      orders: number;
      delivered_units: number;
      revenue: number;
      profit: number;
      returned: number;
    }>,
    regions: regionsRes.results as Array<{ name: string; orders: number; delivered: number; returned: number; cancelled: number; revenue: number }>,
    sources,
    campaigns: campaignsRes.results as Array<{ source: string; campaign: string } & Outcome>,
  };
}

export type Dashboard = Awaited<ReturnType<typeof getDashboard>>;
