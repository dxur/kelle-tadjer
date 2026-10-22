import { AlertTriangle, Copy, Download, Filter, Phone, RotateCcw, Search, ShoppingCart } from "lucide-react";
import { useEffect, useState } from "react";
import { Form, Link, useNavigation, useSearchParams, useSubmit } from "react-router";
import { PageHeader, Pagination, td, th } from "~/components/admin/kit";
import { Badge, Button, EmptyState, Input, Select } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { parseLocalized } from "~/lib/i18n";
import { requireAdmin } from "~/lib/server/auth.server";
import { all, envOf, first, placeholders } from "~/lib/server/db.server";
import { ORDER_SORT, orderWhere, parseOrderFilters } from "~/lib/server/order-query.server";
import { isStatus, setOrderStatus } from "~/lib/server/orders.server";
import { getSettings } from "~/lib/server/settings.server";
import { ORDER_STATUSES, STATUS_TONE, type OrderStatus } from "~/lib/types";
import { cn } from "~/lib/utils";
import type { Route } from "./+types/orders";

type OrderListRow = {
  id: string;
  number: number;
  status: OrderStatus;
  customer_name: string;
  customer_phone: string;
  region_name: string;
  commune: string | null;
  shipping_type: "home" | "desk";
  total: number;
  source: string;
  page_title: string | null;
  utm_source: string | null;
  created_at: number;
  items_summary: string | null;
  dup_count: number;
  returned_count: number;
  delivered_count: number;
};

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request);
  const settings = await getSettings(env);
  const url = new URL(request.url);
  const f = parseOrderFilters(url);
  const w = orderWhere(f, settings.timezone);
  const wAll = orderWhere(f, settings.timezone, { ignoreStatus: true });

  const [rows, totals, statusCounts, regions, pages, products] = await Promise.all([
    all<OrderListRow>(
      env.DB,
      `SELECT o.id, o.number, o.status, o.customer_name, o.customer_phone, o.region_name, o.commune, o.shipping_type, o.total,
         o.source, o.utm_source, o.created_at, p.title AS page_title,
         (SELECT GROUP_CONCAT(oi.quantity || '× ' || oi.name || COALESCE(' (' || oi.variant_label || ')', ''), ' · ') FROM order_items oi WHERE oi.order_id = o.id) AS items_summary,
         (SELECT COUNT(*) FROM orders d WHERE d.phone_normalized = o.phone_normalized AND d.id != o.id) AS dup_count,
         (SELECT COUNT(*) FROM orders d WHERE d.phone_normalized = o.phone_normalized AND d.id != o.id AND d.status = 'returned') AS returned_count,
         (SELECT COUNT(*) FROM orders d WHERE d.phone_normalized = o.phone_normalized AND d.id != o.id AND d.status = 'delivered') AS delivered_count
       FROM orders o LEFT JOIN pages p ON p.id = o.page_id
       ${w.sql} ORDER BY ${ORDER_SORT[f.sort]} LIMIT ? OFFSET ?`,
      ...w.args,
      f.per,
      (f.pageNum - 1) * f.per,
    ),
    first<{ n: number; total: number }>(env.DB, `SELECT COUNT(*) AS n, COALESCE(SUM(o.total), 0) AS total FROM orders o ${w.sql}`, ...w.args),
    all<{ status: OrderStatus; n: number }>(env.DB, `SELECT o.status, COUNT(*) AS n FROM orders o ${wAll.sql} GROUP BY o.status`, ...wAll.args),
    all<{ id: string; name: string; code: string | null }>(env.DB, "SELECT id, name, code FROM regions ORDER BY CAST(code AS INTEGER), sort_order"),
    all<{ id: string; title: string }>(env.DB, "SELECT id, title FROM pages ORDER BY created_at DESC"),
    all<{ id: string; name: string }>(env.DB, "SELECT id, name FROM products ORDER BY sort_order, created_at DESC"),
  ]);

  return {
    rows,
    total: totals?.n ?? 0,
    sum: totals?.total ?? 0,
    pages: Math.max(1, Math.ceil((totals?.n ?? 0) / f.per)),
    filters: f,
    statusCounts: Object.fromEntries(statusCounts.map((s) => [s.status, s.n])) as Partial<Record<OrderStatus, number>>,
    regions: regions.map((r) => ({ id: r.id, code: r.code, name: parseLocalized(r.name) })),
    landingPages: pages,
    products: products.map((p) => ({ id: p.id, name: parseLocalized(p.name) })),
  };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  const admin = await requireAdmin(env, request);
  const body = await readJson<{ ids: string[]; status: string }>(request);
  if (body.intent === "status") {
    if (!isStatus(body.status) || !Array.isArray(body.ids)) return { ok: false, error: "invalid" };
    const n = await setOrderStatus(env, body.ids.slice(0, 500), body.status, admin.id);
    return { ok: true, message: `${n} ✓` };
  }
  if (body.intent === "delete") {
    if (admin.role !== "owner") return { ok: false, error: "forbidden" };
    const ids = (body.ids ?? []).slice(0, 500);
    if (ids.length) await env.DB.prepare(`DELETE FROM orders WHERE id IN (${placeholders(ids.length)})`).bind(...ids).run();
    return { ok: true };
  }
  return { ok: false, error: "unknown_intent" };
}

export default function Orders({ loaderData }: Route.ComponentProps) {
  const { rows, total, sum, pages, filters, statusCounts, regions, landingPages, products } = loaderData;
  const { t, money, date, tr, admin } = useAdmin();
  const [params] = useSearchParams();
  const navigation = useNavigation();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showFilters, setShowFilters] = useState(() => Boolean(filters.from || filters.to || filters.region || filters.source || filters.page || filters.product || filters.shipping || filters.flag));
  const bulk = useJsonAction({ onSuccess: () => setSelected(new Set()) });
  const submit = useSubmit();

  useEffect(() => setSelected(new Set()), [params]);

  const tabLink = (s: OrderStatus | null) => {
    const next = new URLSearchParams(params);
    if (s) next.set("status", s);
    else next.delete("status");
    next.delete("page");
    return `?${next}`;
  };
  const allCount = Object.values(statusCounts).reduce((a, b) => a + (b ?? 0), 0);
  const activeStatus = filters.status.length === 1 ? filters.status[0] : null;
  const exportHref = `/admin/orders/export?${params}`;

  return (
    <>
      <PageHeader
        title={t("admin.nav.orders")}
        description={t("admin.orders.summary", { count: total, total: money(sum) })}
        actions={
          <a href={exportHref} className="inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-surface px-4 text-sm font-semibold hover:bg-bg">
            <Download className="size-4" /> {t("admin.exportCsv")}
          </a>
        }
      />

      {/* status tabs */}
      <div className="-mx-4 mb-4 flex gap-1 overflow-x-auto px-4 pb-1 md:mx-0 md:px-0">
        <Link to={tabLink(null)} className={tabCls(!filters.status.length)}>
          {t("admin.all")} <span className="tabular opacity-70">{allCount}</span>
        </Link>
        {ORDER_STATUSES.map((s) => (
          <Link key={s} to={tabLink(s)} className={tabCls(activeStatus === s)}>
            {t(`status.${s}`)} <span className="tabular opacity-70">{statusCounts[s] ?? 0}</span>
          </Link>
        ))}
      </div>

      {/* filters */}
      <Form method="get" className="card mb-4 p-3" onChange={(e) => {
          const el = e.target as HTMLInputElement;
          if (el.tagName === "SELECT" || el.type === "date") submit(e.currentTarget, { replace: true });
        }}>
        {filters.status.length ? <input type="hidden" name="status" value={filters.status.join(",")} /> : null}
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 size-4 -translate-y-1/2 text-muted [inset-inline-start:0.75rem]" />
            <Input name="q" defaultValue={filters.q} placeholder={t("admin.orders.search")} className="ps-9" type="search" />
          </div>
          <Select name="sort" defaultValue={filters.sort} className="w-auto">
            <option value="newest">{t("admin.sort.newest")}</option>
            <option value="oldest">{t("admin.sort.oldest")}</option>
            <option value="total_desc">{t("admin.sort.totalDesc")}</option>
            <option value="total_asc">{t("admin.sort.totalAsc")}</option>
          </Select>
          <Button type="button" variant="secondary" onClick={() => setShowFilters((v) => !v)}>
            <Filter className="size-4" /> {t("admin.filters")}
          </Button>
        </div>
        <div className={cn("mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4", !showFilters && "hidden")}>
          <label className="grid gap-1 text-xs text-muted">
            {t("admin.from")}
            <Input type="date" name="from" defaultValue={filters.from ?? ""} />
          </label>
          <label className="grid gap-1 text-xs text-muted">
            {t("admin.to")}
            <Input type="date" name="to" defaultValue={filters.to ?? ""} />
          </label>
          <label className="grid gap-1 text-xs text-muted">
            {t("order.region")}
            <Select name="region" defaultValue={filters.region ?? ""}>
              <option value="">{t("admin.all")}</option>
              {regions.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.code ? `${r.code} - ` : ""}
                  {tr(r.name)}
                </option>
              ))}
            </Select>
          </label>
          <label className="grid gap-1 text-xs text-muted">
            {t("admin.product")}
            <Select name="product" defaultValue={filters.product ?? ""}>
              <option value="">{t("admin.all")}</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {tr(p.name)}
                </option>
              ))}
            </Select>
          </label>
          <label className="grid gap-1 text-xs text-muted">
            {t("admin.source")}
            <Select name="source" defaultValue={filters.source ?? ""}>
              <option value="">{t("admin.all")}</option>
              <option value="store">{t("admin.source.store")}</option>
              <option value="page">{t("admin.source.page")}</option>
              <option value="manual">{t("admin.source.manual")}</option>
            </Select>
          </label>
          <label className="grid gap-1 text-xs text-muted">
            {t("admin.nav.pages")}
            <Select name="page_id" defaultValue={filters.page ?? ""}>
              <option value="">{t("admin.all")}</option>
              {landingPages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </Select>
          </label>
          <label className="grid gap-1 text-xs text-muted">
            {t("order.delivery")}
            <Select name="shipping" defaultValue={filters.shipping ?? ""}>
              <option value="">{t("admin.all")}</option>
              <option value="home">{t("order.home")}</option>
              <option value="desk">{t("order.desk")}</option>
            </Select>
          </label>
          <label className="grid gap-1 text-xs text-muted">
            {t("admin.flags")}
            <Select name="flag" defaultValue={filters.flag ?? ""}>
              <option value="">{t("admin.all")}</option>
              <option value="duplicate">{t("admin.flag.duplicate")}</option>
              <option value="returned_before">{t("admin.flag.returnedBefore")}</option>
            </Select>
          </label>
        </div>
      </Form>

      {/* bulk bar */}
      {selected.size > 0 ? (
        <div className="sticky top-16 z-20 mb-3 flex flex-wrap items-center gap-2 rounded-xl bg-primary p-2 ps-4 text-on-primary shadow-lg lg:top-2">
          <span className="text-sm font-semibold">{t("admin.selected", { count: selected.size })}</span>
          <div className="ms-auto flex flex-wrap gap-1">
            {ORDER_STATUSES.map((s) => (
              <button
                key={s}
                disabled={bulk.busy}
                onClick={() => bulk.submit({ intent: "status", ids: [...selected], status: s })}
                className="rounded-md bg-white/10 px-2.5 py-1 text-xs font-semibold hover:bg-white/20"
              >
                {t(`status.${s}`)}
              </button>
            ))}
            {admin.role === "owner" ? (
              <button
                disabled={bulk.busy}
                onClick={() => confirm(t("admin.confirmDelete")) && bulk.submit({ intent: "delete", ids: [...selected] })}
                className="rounded-md bg-red-500/90 px-2.5 py-1 text-xs font-semibold hover:bg-red-500"
              >
                {t("common.delete")}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className={cn("card overflow-hidden transition-opacity", navigation.state === "loading" && "opacity-60")}>
        {rows.length === 0 ? (
          <EmptyState icon={<ShoppingCart />} title={t("admin.orders.empty")} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg/60">
                <tr>
                  <th className="w-10 px-4">
                    <input
                      type="checkbox"
                      aria-label="all"
                      checked={selected.size === rows.length}
                      onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())}
                    />
                  </th>
                  <th className={th}>#</th>
                  <th className={th}>{t("admin.customer")}</th>
                  <th className={th}>{t("order.region")}</th>
                  <th className={cn(th, "hidden xl:table-cell")}>{t("admin.items")}</th>
                  <th className={th}>{t("order.total")}</th>
                  <th className={th}>{t("admin.status")}</th>
                  <th className={cn(th, "hidden md:table-cell")}>{t("admin.source")}</th>
                  <th className={th}>{t("admin.date")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((o) => (
                  <tr key={o.id} className={cn("transition hover:bg-bg/60", selected.has(o.id) && "bg-primary/5")}>
                    <td className="px-4">
                      <input
                        type="checkbox"
                        aria-label={`#${o.number}`}
                        checked={selected.has(o.id)}
                        onChange={(e) => {
                          const next = new Set(selected);
                          if (e.target.checked) next.add(o.id);
                          else next.delete(o.id);
                          setSelected(next);
                        }}
                      />
                    </td>
                    <td className={td}>
                      <Link to={`/admin/orders/${o.id}`} className="font-bold text-[var(--accent)] tabular hover:underline">
                        #{o.number}
                      </Link>
                    </td>
                    <td className={td}>
                      <Link to={`/admin/orders/${o.id}`} className="block font-semibold hover:underline">
                        {o.customer_name}
                      </Link>
                      <div className="mt-0.5 flex items-center gap-2 text-xs text-muted">
                        <a href={`tel:${o.customer_phone}`} dir="ltr" className="inline-flex items-center gap-1 hover:text-fg">
                          <Phone className="size-3" />
                          {o.customer_phone}
                        </a>
                        <button type="button" title={t("admin.copy")} onClick={() => navigator.clipboard.writeText(o.customer_phone)} className="hover:text-fg">
                          <Copy className="size-3" />
                        </button>
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {o.returned_count > 0 ? (
                          <Badge tone="red">
                            <RotateCcw className="size-3" /> {t("admin.flag.returnedCount", { count: o.returned_count })}
                          </Badge>
                        ) : null}
                        {o.dup_count > 0 && o.returned_count === 0 ? (
                          <Badge tone="amber">
                            <AlertTriangle className="size-3" /> {t("admin.flag.otherOrders", { count: o.dup_count })}
                          </Badge>
                        ) : null}
                        {o.delivered_count > 0 ? <Badge tone="green">{t("admin.flag.deliveredCount", { count: o.delivered_count })}</Badge> : null}
                      </div>
                    </td>
                    <td className={td}>
                      <div>{o.region_name}</div>
                      <div className="text-xs text-muted">
                        {o.commune ? `${o.commune} · ` : ""}
                        {t(o.shipping_type === "home" ? "order.home" : "order.desk")}
                      </div>
                    </td>
                    <td className={cn(td, "hidden max-w-[260px] xl:table-cell")}>
                      <p className="line-clamp-2 text-xs text-muted">{o.items_summary}</p>
                    </td>
                    <td className={cn(td, "font-semibold whitespace-nowrap tabular")}>{money(o.total)}</td>
                    <td className={td}>
                      <Badge tone={STATUS_TONE[o.status]}>{t(`status.${o.status}`)}</Badge>
                    </td>
                    <td className={cn(td, "hidden text-xs text-muted md:table-cell")}>
                      {o.page_title ? <span className="font-medium text-fg">{o.page_title}</span> : t(`admin.source.${o.source as "store"}`)}
                      {o.utm_source ? <div>{o.utm_source}</div> : null}
                    </td>
                    <td className={cn(td, "text-xs whitespace-nowrap text-muted")}>{date(o.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="border-t border-line">
          <Pagination page={filters.pageNum} pages={pages} total={total} />
        </div>
      </div>
    </>
  );
}

const tabCls = (active: boolean) =>
  cn(
    "flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold whitespace-nowrap transition",
    active ? "bg-primary text-on-primary" : "text-muted hover:bg-black/5 hover:text-fg",
  );
