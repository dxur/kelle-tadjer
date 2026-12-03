import { toMajor } from "~/lib/money";
import { requireAdmin } from "~/lib/server/auth.server";
import { all, envOf } from "~/lib/server/db.server";
import { ORDER_SORT, orderWhere, parseOrderFilters } from "~/lib/server/order-query.server";
import { getOrderStatuses } from "~/lib/server/order-status.server";
import { getSettings } from "~/lib/server/settings.server";
import { dayKey } from "~/lib/utils";
import type { Route } from "./+types/orders-export";

const csvCell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // neutralise spreadsheet formula injection
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d/.test(s) ? `'${s}` : s;
  return /[",\n\r;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, "orders.export");
  const settings = await getSettings(env);
  const f = parseOrderFilters(new URL(request.url));
  const w = orderWhere(f, settings.timezone);
  const rows = await all<Record<string, string | number | null>>(
    env.DB,
    `SELECT o.number, o.created_at, o.status, o.status_key, o.customer_name, o.customer_phone, o.region_name, o.commune, o.address,
       o.shipping_type, o.subtotal, o.shipping_price, o.total, o.cost_total, o.customer_note, o.admin_note, o.source,
       p.title AS page, o.utm_source, o.utm_campaign, cr.name AS created_by,
       (SELECT GROUP_CONCAT(oi.quantity || 'x ' || oi.name || COALESCE(' (' || oi.variant_label || ')', ''), ' | ') FROM order_items oi WHERE oi.order_id = o.id) AS items,
       (SELECT GROUP_CONCAT(COALESCE(oi.sku, ''), ' | ') FROM order_items oi WHERE oi.order_id = o.id) AS skus,
       (SELECT SUM(oi.quantity) FROM order_items oi WHERE oi.order_id = o.id) AS units
     FROM orders o LEFT JOIN pages p ON p.id = o.page_id LEFT JOIN admins cr ON cr.id = o.created_by ${w.sql} ORDER BY ${ORDER_SORT[f.sort]} LIMIT 20000`,
    ...w.args,
  );
  const header = [
    "number", "date", "status", "status_key", "stage", "name", "phone", "wilaya", "commune", "address", "delivery", "items", "sku", "units",
    "subtotal", "shipping", "total", "cost", "customer_note", "admin_note", "source", "page", "utm_source", "utm_campaign", "created_by",
  ];
  const statuses = new Map((await getOrderStatuses(env)).map((d) => [d.key, d]));
  // team wording in the store language when set, else the key
  const statusText = (key: string) => {
    const l = statuses.get(key)?.label ?? {};
    return l[settings.defaultLocale] || Object.values(l).find(Boolean) || key;
  };
  const fmt = new Intl.DateTimeFormat("en-GB", { timeZone: settings.timezone, dateStyle: "short", timeStyle: "short" });
  const lines = rows.map((r) =>
    [
      r.number, fmt.format(new Date(Number(r.created_at))), statusText(String(r.status_key)), r.status_key, r.status, r.customer_name, r.customer_phone, r.region_name, r.commune,
      r.address, r.shipping_type, r.items, r.skus, r.units, toMajor(Number(r.subtotal)), toMajor(Number(r.shipping_price)),
      toMajor(Number(r.total)), toMajor(Number(r.cost_total)), r.customer_note, r.admin_note, r.source, r.page, r.utm_source, r.utm_campaign, r.created_by,
    ]
      .map(csvCell)
      .join(","),
  );
  const body = "﻿" + [header.join(","), ...lines].join("\r\n");
  return new Response(body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="orders-${dayKey(Date.now(), settings.timezone)}.csv"`,
      "cache-control": "no-store",
    },
  });
}
