import { AlertTriangle, Copy, Download, Filter, Phone, Plus, RotateCcw, Search, ShoppingCart, Truck } from "lucide-react";
import { useEffect, useState } from "react";
import { Form, Link, useNavigation, useSearchParams, useSubmit } from "react-router";
import { PageHeader, Pagination, TabStrip, td, th } from "~/components/admin/kit";
import { StateBadge, useCourierSend } from "~/components/admin/courier-panel";
import { Badge, Button, EmptyState, Input, Select, toast } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { parseLocalized } from "~/lib/i18n";
import { requireAdmin } from "~/lib/server/auth.server";
import { all, envOf, first, placeholders } from "~/lib/server/db.server";
import { ORDER_SORT, orderWhere, parseOrderFilters } from "~/lib/server/order-query.server";
import { assignOrders, OrderError, setOrderStatus } from "~/lib/server/orders.server";
import { getOrderStatuses } from "~/lib/server/order-status.server";
import { getSettings } from "~/lib/server/settings.server";
import type { CourierStatus } from "~/lib/couriers";
import type { SendResult } from "~/lib/server/courier.server";
import { ORDER_STAGES, statusDef, statusLabel, type OrderStage } from "~/lib/order-status";
import { cn } from "~/lib/utils";
import { can, ORDERS_ACCESS, stagePermission } from "~/lib/permissions";
import type { Route } from "./+types/orders";

type OrderListRow = {
  id: string;
  number: number;
  status: OrderStage;
  status_key: string;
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
  assigned_to: string | null;
  agent_name: string | null;
  creator_name: string | null;
  dup_count: number;
  returned_count: number;
  delivered_count: number;
  shipment_tracking: string | null;
  shipment_state: string | null;
};

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, ORDERS_ACCESS);
  const settings = await getSettings(env);
  const url = new URL(request.url);
  const f = parseOrderFilters(url);
  const viewer = { id: admin.id, all: can(admin, "orders.view_all") };
  const w = orderWhere(f, settings.timezone, { viewer });
  const wAll = orderWhere(f, settings.timezone, { ignoreStatus: true, viewer });

  const [rows, totals, statusCounts, keyCounts, statuses, regions, pages, products, agents] = await Promise.all([
    all<OrderListRow>(
      env.DB,
      `SELECT o.id, o.number, o.status, o.status_key, o.customer_name, o.customer_phone, o.region_name, o.commune, o.shipping_type, o.total,
         o.source, o.utm_source, o.created_at, p.title AS page_title, o.assigned_to, ag.name AS agent_name, cr.name AS creator_name,
         (SELECT GROUP_CONCAT(oi.quantity || '× ' || oi.name || COALESCE(' (' || oi.variant_label || ')', ''), ' · ') FROM order_items oi WHERE oi.order_id = o.id) AS items_summary,
         (SELECT COUNT(*) FROM orders d WHERE d.phone_normalized = o.phone_normalized AND d.id != o.id) AS dup_count,
         (SELECT COUNT(*) FROM orders d WHERE d.phone_normalized = o.phone_normalized AND d.id != o.id AND d.status = 'returned') AS returned_count,
         (SELECT COUNT(*) FROM orders d WHERE d.phone_normalized = o.phone_normalized AND d.id != o.id AND d.status = 'delivered') AS delivered_count,
         ps.tracking AS shipment_tracking, ps.state AS shipment_state
       FROM orders o LEFT JOIN pages p ON p.id = o.page_id LEFT JOIN admins ag ON ag.id = o.assigned_to LEFT JOIN admins cr ON cr.id = o.created_by
         LEFT JOIN shipments ps ON ps.id = (SELECT s.id FROM shipments s WHERE s.order_id = o.id AND s.is_active = 1 AND s.tracking IS NOT NULL ORDER BY s.created_at DESC LIMIT 1)
       ${w.sql} ORDER BY ${ORDER_SORT[f.sort]} LIMIT ? OFFSET ?`,
      ...w.args,
      f.per,
      (f.pageNum - 1) * f.per,
    ),
    first<{ n: number; total: number }>(env.DB, `SELECT COUNT(*) AS n, COALESCE(SUM(o.total), 0) AS total FROM orders o ${w.sql}`, ...w.args),
    all<{ status: OrderStage; n: number }>(env.DB, `SELECT o.status, COUNT(*) AS n FROM orders o ${wAll.sql} GROUP BY o.status`, ...wAll.args),
    all<{ status_key: string; n: number }>(env.DB, `SELECT o.status_key, COUNT(*) AS n FROM orders o ${wAll.sql} GROUP BY o.status_key`, ...wAll.args),
    getOrderStatuses(env),
    all<{ id: string; name: string; code: string | null }>(env.DB, "SELECT id, name, code FROM regions ORDER BY CAST(code AS INTEGER), sort_order"),
    all<{ id: string; title: string }>(env.DB, "SELECT id, title FROM pages ORDER BY created_at DESC"),
    all<{ id: string; name: string }>(env.DB, "SELECT id, name FROM products ORDER BY sort_order, created_at DESC"),
    all<{ id: string; name: string }>(env.DB, "SELECT id, name FROM admins WHERE is_active = 1 ORDER BY name"),
  ]);

  return {
    rows,
    total: totals?.n ?? 0,
    sum: totals?.total ?? 0,
    pages: Math.max(1, Math.ceil((totals?.n ?? 0) / f.per)),
    filters: f,
    statusCounts: Object.fromEntries(statusCounts.map((s) => [s.status, s.n])) as Partial<Record<OrderStage, number>>,
    keyCounts: Object.fromEntries(keyCounts.map((s) => [s.status_key, s.n])) as Record<string, number>,
    statuses,
    regions: regions.map((r) => ({ id: r.id, code: r.code, name: parseLocalized(r.name) })),
    landingPages: pages,
    products: products.map((p) => ({ id: p.id, name: parseLocalized(p.name) })),
    agents,
  };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, ORDERS_ACCESS);
  const body = await readJson<{ ids: string[]; status: string; agent: string | null }>(request);
  if (body.intent === "status") {
    if (typeof body.status !== "string" || !Array.isArray(body.ids)) return { ok: false, error: "invalid" };
    try {
      const n = await setOrderStatus(env, body.ids.slice(0, 500), body.status, admin);
      return { ok: true, message: `${n} ✓` };
    } catch (e) {
      if (e instanceof OrderError) return { ok: false, error: e.code };
      throw e;
    }
  }
  if (body.intent === "assign") {
    if (!can(admin, "orders.assign")) return { ok: false, error: "forbidden" };
    if (!Array.isArray(body.ids)) return { ok: false, error: "invalid" };
    await assignOrders(env, body.ids.slice(0, 500), body.agent || null, admin.id);
    return { ok: true };
  }
  if (body.intent === "delete") {
    if (!can(admin, "orders.delete")) return { ok: false, error: "forbidden" };
    const ids = (body.ids ?? []).slice(0, 500);
    if (ids.length) await env.DB.prepare(`DELETE FROM orders WHERE id IN (${placeholders(ids.length)})`).bind(...ids).run();
    return { ok: true };
  }
  return { ok: false, error: "unknown_intent" };
}

export default function Orders({ loaderData }: Route.ComponentProps) {
  const { rows, total, sum, pages, filters, statusCounts, keyCounts, statuses, regions, landingPages, products, agents } = loaderData;
  const { t, money, date, tr, admin } = useAdmin();
  const [params] = useSearchParams();
  const navigation = useNavigation();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showFilters, setShowFilters] = useState(() => Boolean(filters.from || filters.to || filters.region || filters.source || filters.page || filters.product || filters.shipping || filters.flag || filters.parcel));
  const bulk = useJsonAction({ onSuccess: () => setSelected(new Set()) });
  const courierBulk = useCourierSend((r: SendResult) => {
    setSelected(new Set());
    const text = t("ship.sentSummary", { sent: r.sent.length, failed: r.failed.length });
    if (r.failed.length) toast.error(text);
    else toast.success(text);
  });
  const submit = useSubmit();

  useEffect(() => setSelected(new Set()), [params]);

  const link = (stage: OrderStage | null, key: string | null = null) => {
    const next = new URLSearchParams(params);
    next.delete("status");
    next.delete("key");
    if (stage) next.set("status", stage);
    if (key) next.set("key", key);
    next.delete("page");
    return `?${next}`;
  };
  const label = (key: string) => statusLabel(statusDef(statuses, key), key, t as (k: never) => string, tr);
  const allCount = Object.values(statusCounts).reduce((a, b) => a + (b ?? 0), 0);
  const activeStage = filters.status.length === 1 ? filters.status[0] : null;
  const activeKey = filters.key.length === 1 ? filters.key[0] : null;
  // statuses of the chosen stage (hidden ones only while orders still use them)
  const stageStatuses = activeStage ? statuses.filter((s) => s.stage === activeStage && (!s.hidden || keyCounts[s.key])) : [];
  const pickable = statuses.filter((s) => !s.hidden && can(admin, stagePermission(s.stage)));
  const exportHref = `/admin/orders/export?${params}`;

  return (
    <>
      <PageHeader
        title={t("admin.nav.orders")}
        description={t("admin.orders.summary", { count: total, total: money(sum) })}
        actions={
          <>
            {can(admin, "orders.export") ? <a href={exportHref} className="inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-surface px-4 text-sm font-semibold hover:bg-bg">
              <Download className="size-4" /> {t("admin.exportCsv")}
            </a> : null}
            {can(admin, "orders.confirm") ? (
              <Link to="/admin/orders/new" className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-on-primary shadow-sm hover:brightness-110">
                <Plus className="size-4" /> {t("neworder.button")}
              </Link>
            ) : null}
          </>
        }
      />

      {/* status tabs */}
      <TabStrip
        tabs={[
          { key: "all", to: link(null), label: t("admin.all"), count: allCount, active: !filters.status.length && !filters.key.length },
          ...ORDER_STAGES.map((s) => ({ key: s, to: link(s), label: t(`status.${s}`), count: statusCounts[s] ?? 0, active: activeStage === s && !activeKey })),
        ]}
      />
      {stageStatuses.length > 1 ? (
        <TabStrip
          tabs={stageStatuses.map((s) => ({ key: s.key, to: link(s.stage, s.key), label: label(s.key), count: keyCounts[s.key] ?? 0, active: activeKey === s.key }))}
        />
      ) : null}

      {/* filters */}
      <Form method="get" className="card mb-4 p-3" onChange={(e) => {
          const el = e.target as HTMLInputElement;
          if (el.tagName === "SELECT" || el.type === "date") submit(e.currentTarget, { replace: true });
        }}>
        {filters.status.length ? <input type="hidden" name="status" value={filters.status.join(",")} /> : null}
        {filters.key.length ? <input type="hidden" name="key" value={filters.key.join(",")} /> : null}
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-1/2 size-4 -translate-y-1/2 text-muted [inset-inline-start:0.75rem]" />
            <Input name="q" defaultValue={filters.q} placeholder={t("admin.orders.search")} className="ps-9" type="search" />
          </div>
          <Select name="agent" defaultValue={filters.agent ?? ""} className="w-auto" aria-label={t("admin.orders.agent")}>
            <option value="">{t("admin.orders.allAgents")}</option>
            <option value="me">{t("admin.orders.mine")}</option>
            <option value="none">{t("admin.orders.unassigned")}</option>
            {can(admin, "orders.view_all")
              ? agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))
              : null}
          </Select>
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
            {t("orders.parcelFilter")}
            <Select name="parcel" defaultValue={filters.parcel ?? ""}>
              <option value="">{t("orders.parcelAny")}</option>
              <option value="has">{t("orders.parcelHas")}</option>
              <option value="none">{t("orders.parcelNone")}</option>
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
            <select
              disabled={bulk.busy}
              value=""
              aria-label={t("orders.statusFilter")}
              onChange={(e) => e.target.value && bulk.submit({ intent: "status", ids: [...selected], status: e.target.value })}
              className="rounded-md bg-white/10 px-2 py-1 text-xs font-semibold text-inherit [&>option]:text-fg"
            >
              <option value="">{t("admin.status")}…</option>
              {ORDER_STAGES.map((stage) => {
                const opts = pickable.filter((s) => s.stage === stage);
                return opts.length ? (
                  <optgroup key={stage} label={t(`status.${stage}`)}>
                    {opts.map((s) => (
                      <option key={s.key} value={s.key}>
                        {label(s.key)}
                      </option>
                    ))}
                  </optgroup>
                ) : null;
              })}
            </select>
            {can(admin, "orders.fulfill") ? (
              <button
                disabled={courierBulk.busy}
                onClick={() => courierBulk.send([...selected])}
                className="inline-flex items-center gap-1 rounded-md bg-white/10 px-2.5 py-1 text-xs font-semibold hover:bg-white/20 disabled:opacity-50"
              >
                <Truck className="size-3" /> {courierBulk.label ?? t("ship.sendSelected", { count: selected.size })}
              </button>
            ) : null}
            {can(admin, "orders.assign") ? (
              <select
                disabled={bulk.busy}
                value=""
                onChange={(e) => e.target.value && bulk.submit({ intent: "assign", ids: [...selected], agent: e.target.value === "none" ? null : e.target.value })}
                className="rounded-md bg-white/10 px-2 py-1 text-xs font-semibold text-inherit [&>option]:text-fg"
              >
                <option value="">{t("admin.orders.assignTo")}</option>
                <option value="none">{t("admin.orders.unassigned")}</option>
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            ) : null}
            {can(admin, "orders.delete") ? (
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
                  <th className={th}>{t("orders.parcel")}</th>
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
                      <Badge tone={statusDef(statuses, o.status_key)?.tone ?? "gray"}>
                        <span title={t("orders.stageOf", { stage: t(`status.${o.status}`) })}>{label(o.status_key)}</span>
                      </Badge>
                      {o.agent_name ? <div className="mt-1 text-xs text-muted">{o.agent_name}</div> : null}
                    </td>
                    <td className={td}>
                      {o.shipment_tracking && o.shipment_state ? (
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted" dir="ltr">
                          <StateBadge state={o.shipment_state as CourierStatus} />
                          <span className="inline-flex items-center gap-1 font-mono">
                            <Truck className="size-3" />
                            {o.shipment_tracking}
                          </span>
                        </div>
                      ) : (
                        <span className="text-xs text-muted">
                          {t("orders.noParcel")}
                          {o.status === "confirmed" ? <span className="ms-1 text-amber-600">· {t("orders.toShip")}</span> : null}
                        </span>
                      )}
                    </td>
                    <td className={cn(td, "hidden text-xs text-muted md:table-cell")}>
                      {o.page_title ? (
                        <span className="font-medium text-fg">{o.page_title}</span>
                      ) : o.source === "manual" && o.creator_name ? (
                        `${t("admin.source.manual")} · ${o.creator_name}`
                      ) : (
                        t(`admin.source.${o.source as "store"}`)
                      )}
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
