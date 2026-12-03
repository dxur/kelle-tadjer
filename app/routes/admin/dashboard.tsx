import { useState } from "react";
import { Form, Link, redirect, useNavigation, useSubmit } from "react-router";
import { Monitor, Smartphone, Tablet } from "lucide-react";
import { ColumnChart, ShareBars } from "~/components/admin/chart";
import { change, PageHeader, StatCard, td, th } from "~/components/admin/kit";
import { Card, CardHeader, Input, Select } from "~/components/ui";
import { useAdmin } from "~/lib/admin";
import { formatNumber, formatPercent } from "~/lib/money";
import { getDashboard, presetRange, type Dashboard, type Range } from "~/lib/server/analytics.server";
import { requireAdmin } from "~/lib/server/auth.server";
import { all, envOf } from "~/lib/server/db.server";
import { getSettings } from "~/lib/server/settings.server";
import { ORDER_STATUSES, type OrderStatus } from "~/lib/types";
import { cn, isDay } from "~/lib/utils";
import { can, homePath } from "~/lib/permissions";
import type { Route } from "./+types/dashboard";

const PRESETS = ["today", "yesterday", "7d", "30d", "month", "90d"] as const;

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  const admin = await requireAdmin(env, request);
  if (!can(admin, "dashboard.view")) throw redirect(homePath(admin));
  const settings = await getSettings(env);
  const p = new URL(request.url).searchParams;
  const preset = p.get("range") ?? "30d";
  let range: Range = presetRange(preset, settings.timezone);
  if (preset === "custom" && isDay(p.get("from")) && isDay(p.get("to")) && p.get("from")! <= p.get("to")!) {
    range = { from: p.get("from")!, to: p.get("to")! };
  }
  const pageId = p.get("page_id") || null;
  const [dashboard, pages] = await Promise.all([
    getDashboard(env, range, settings.timezone, { pageId }),
    all<{ id: string; title: string }>(env.DB, "SELECT id, title FROM pages ORDER BY updated_at DESC"),
  ]);
  return { ...dashboard, preset, pageId, pages };
}

const STATUS_COLOR: Record<OrderStatus, string> = {
  new: "#3b82f6",
  confirmed: "#8b5cf6",
  shipped: "#06b6d4",
  delivered: "#10b981",
  returned: "#f97316",
  cancelled: "#ef4444",
};

type Metric = "orders" | "confirmed" | "delivered" | "revenue" | "visitors" | "views";

export default function Dashboard({ loaderData: d }: Route.ComponentProps) {
  const { t, money } = useAdmin();
  const submit = useSubmit();
  const loading = useNavigation().state === "loading";
  const [metric, setMetric] = useState<Metric>("orders");
  const k = d.kpis;
  const p = d.prevKpis;
  const pct = (v: number | null) => formatPercent(v);

  return (
    <div className={cn("transition-opacity", loading && "opacity-60")}>
      <PageHeader
        title={t("admin.nav.dashboard")}
        description={t("admin.dash.period", { from: d.range.from, to: d.range.to })}
        actions={
          <Form method="get" className="flex flex-wrap items-center gap-2" onChange={(e) => submit(e.currentTarget, { replace: true })}>
            <Select name="page_id" defaultValue={d.pageId ?? ""} className="w-auto">
              <option value="">{t("admin.dash.allSources")}</option>
              {d.pages.map((pg) => (
                <option key={pg.id} value={pg.id}>
                  {pg.title}
                </option>
              ))}
            </Select>
            <Select name="range" defaultValue={d.preset} className="w-auto">
              {PRESETS.map((r) => (
                <option key={r} value={r}>
                  {t(`admin.range.${r}`)}
                </option>
              ))}
              <option value="custom">{t("admin.range.custom")}</option>
            </Select>
            {d.preset === "custom" ? (
              <>
                <Input type="date" name="from" defaultValue={d.range.from} className="w-auto" />
                <Input type="date" name="to" defaultValue={d.range.to} className="w-auto" />
              </>
            ) : null}
          </Form>
        }
      />

      {/* headline KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label={t("admin.kpi.orders")}
          value={formatNumber(k.orders)}
          delta={change(k.orders, p.orders)}
          sub={k.pipelineValue ? t("admin.kpi.inProgress", { amount: money(k.pipelineValue) }) : t("admin.kpi.vsPrev")}
          hint={t("admin.kpi.pipelineHint")}
        />
        <StatCard
          label={t("admin.kpi.visitors")}
          value={formatNumber(k.visitors)}
          delta={change(k.visitors, p.visitors)}
          sub={t("admin.kpi.views", { count: formatNumber(k.views) })}
          hint={t("admin.kpi.visitorsHint")}
        />
        <StatCard label={t("admin.kpi.deliveredRevenue")} value={money(k.deliveredRevenue)} delta={change(k.deliveredRevenue, p.deliveredRevenue)} sub={t("admin.kpi.deliveredCount", { count: k.byStatus.delivered })} />
        <StatCard
          label={t("admin.kpi.netProfit")}
          value={money(k.netProfit)}
          delta={change(k.netProfit, p.netProfit)}
          hint={t("admin.kpi.netProfitHint")}
          sub={k.spend ? t("admin.kpi.afterSpend", { spend: money(k.spend) }) : t("admin.kpi.grossOnly")}
        />
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatCard label={t("admin.kpi.confirmation")} value={pct(k.confirmationRate)} delta={change(k.confirmationRate, p.confirmationRate)} hint={t("admin.kpi.confirmationHint")} />
        <StatCard label={t("admin.kpi.delivery")} value={pct(k.deliveryRate)} delta={change(k.deliveryRate, p.deliveryRate)} hint={t("admin.kpi.deliveryHint")} />
        <StatCard label={t("admin.kpi.cancel")} value={pct(k.cancelRate)} delta={change(k.cancelRate, p.cancelRate)} invert />
        <StatCard label={t("admin.kpi.aov")} value={k.aov == null ? "—" : money(k.aov)} delta={change(k.aov, p.aov)} />
        <StatCard
          label={t("admin.kpi.conversion")}
          value={pct(k.conversionRate)}
          delta={change(k.conversionRate, p.conversionRate)}
          sub={t("admin.kpi.visitorsCount", { count: formatNumber(k.visitors) })}
          hint={t("admin.kpi.conversionHint")}
        />
        <StatCard
          label={t("admin.kpi.cpa")}
          value={k.cpa == null ? "—" : money(k.cpa)}
          delta={change(k.cpa, p.cpa)}
          invert
          sub={k.roas == null ? t("admin.kpi.noSpend") : `ROAS ${k.roas.toFixed(2)}×`}
          hint={t("admin.kpi.cpaHint")}
        />
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Card className="min-w-0">
          <CardHeader
            title={t(`admin.metric.${metric}`)}
            description={t("admin.dash.perDay")}
            actions={
              <div className="flex flex-wrap gap-1 rounded-lg bg-black/5 p-1">
                {(["orders", "confirmed", "delivered", "revenue", "visitors", "views"] as Metric[]).map((m) => (
                  <button key={m} onClick={() => setMetric(m)} className={cn("rounded-md px-2.5 py-1 text-xs font-semibold", metric === m ? "bg-surface shadow-sm" : "text-muted")}>
                    {t(`admin.metric.${m}`)}
                  </button>
                ))}
              </div>
            }
          />
          <div className="p-4">
            <ColumnChart
              data={d.series.map((s) => ({ label: s.day, value: metric === "revenue" ? s.revenue / 100 : s[metric] }))}
              format={(v) => (metric === "revenue" ? money(v * 100) : formatNumber(v))}
            />
          </div>
        </Card>
        <Card className="min-w-0">
          <CardHeader title={t("admin.dash.statusMix")} description={t("admin.kpi.ordersCount", { count: k.orders })} />
          <div className="p-5">
            <ShareBars
              total={k.orders}
              items={ORDER_STATUSES.map((s) => ({ key: s, label: t(`status.${s}`), value: k.byStatus[s], color: STATUS_COLOR[s] }))}
            />
          </div>
        </Card>
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Card className="min-w-0">
          <CardHeader title={t("admin.dash.funnel")} description={t("admin.dash.funnelHint")} />
          <div className="p-5">
            <Funnel funnel={d.funnel} />
          </div>
        </Card>
        <Card className="min-w-0">
          <CardHeader title={t("admin.dash.devices")} description={t("admin.dash.devicesHint")} />
          <div className="grid gap-4 p-5">
            {d.devices.length === 0 ? <p className="text-sm text-muted">{t("admin.noData")}</p> : null}
            {d.devices.map((r) => {
              const total = d.devices.reduce((s, x) => s + x.visitors, 0);
              const Icon = r.dim === "mobile" ? Smartphone : r.dim === "tablet" ? Tablet : Monitor;
              return (
                <div key={r.dim}>
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <span className="flex items-center gap-2 font-medium">
                      <Icon className="size-4 text-muted" />
                      {t(`device.${r.dim as "mobile"}`)}
                    </span>
                    <span className="text-muted tabular">
                      {formatNumber(r.visitors)} · {pct(total ? r.visitors / total : null)}
                    </span>
                  </div>
                  <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-black/5">
                    <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${total ? (r.visitors / total) * 100 : 0}%` }} />
                  </div>
                  <p className="mt-1 text-xs text-muted tabular">
                    {t("admin.dash.deviceOrders", { orders: r.orders, rate: pct(r.conversionRate) })}
                  </p>
                </div>
              );
            })}
          </div>
        </Card>
      </div>

      <Card className="mt-5">
        <CardHeader title={t("admin.dash.traffic")} description={t("admin.dash.trafficHint")} />
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-line bg-bg/60">
              <tr>
                <th className={th}>{t("admin.source")}</th>
                <th className={th}>{t("admin.kpi.visitors")}</th>
                <th className={th}>{t("admin.nav.orders")}</th>
                <th className={th}>{t("admin.kpi.conversion")}</th>
                <th className={th}>{t("admin.kpi.confirmation")}</th>
                <th className={th}>{t("admin.kpi.deliveredRevenue")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line tabular">
              {d.traffic.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-muted">
                    {t("admin.noData")}
                  </td>
                </tr>
              ) : null}
              {d.traffic.map((r) => {
                const max = Math.max(1, ...d.traffic.map((x) => x.visitors));
                return (
                  <tr key={r.dim}>
                    <td className={cn(td, "font-medium")}>{sourceLabel(r.dim, t)}</td>
                    <td className={td}>
                      <div className="flex items-center gap-2">
                        <span className="w-10">{formatNumber(r.visitors)}</span>
                        <span className="h-1.5 w-24 overflow-hidden rounded-full bg-black/5">
                          <span className="block h-full rounded-full bg-[var(--accent)]" style={{ width: `${(r.visitors / max) * 100}%` }} />
                        </span>
                      </div>
                    </td>
                    <td className={td}>{r.orders}</td>
                    <td className={td}>{pct(r.conversionRate)}</td>
                    <td className={td}>{pct(r.orders ? r.confirmed / r.orders : null)}</td>
                    <td className={td}>{money(r.revenue)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      {/* sources / landing page performance */}
      <Card className="mt-5">
        <CardHeader title={t("admin.dash.sources")} description={t("admin.dash.sourcesHint")} />
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-line bg-bg/60">
              <tr>
                <th className={th}>{t("admin.source")}</th>
                <th className={th}>{t("admin.kpi.visitors")}</th>
                <th className={th}>{t("admin.nav.orders")}</th>
                <th className={th}>{t("admin.kpi.conversion")}</th>
                <th className={th}>{t("admin.kpi.confirmation")}</th>
                <th className={th}>{t("admin.kpi.delivery")}</th>
                <th className={th}>{t("admin.spend")}</th>
                <th className={th}>{t("admin.kpi.cpa")}</th>
                <th className={th}>ROAS</th>
                <th className={th}>{t("admin.kpi.profit")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line tabular">
              {d.sources.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-4 py-8 text-center text-muted">
                    {t("admin.noData")}
                  </td>
                </tr>
              ) : null}
              {d.sources.map((s) => (
                <tr key={s.scope}>
                  <td className={td}>
                    {s.pageId ? (
                      <Link to={`/admin/pages/${s.pageId}`} className="font-semibold hover:underline">
                        {s.title}
                      </Link>
                    ) : (
                      <span className="font-semibold">{t("admin.source.store")}</span>
                    )}
                  </td>
                  <td className={td}>
                    {formatNumber(s.visitors)}
                    <span className="block text-xs text-muted">{t("admin.kpi.views", { count: formatNumber(s.views) })}</span>
                  </td>
                  <td className={td}>{s.orders}</td>
                  <td className={td}>{pct(s.conversionRate)}</td>
                  <td className={td}>{pct(s.confirmationRate)}</td>
                  <td className={td}>{pct(s.deliveryRate)}</td>
                  <td className={td}>{s.spend ? money(s.spend) : "—"}</td>
                  <td className={td}>{s.cpa == null ? "—" : money(s.cpa)}</td>
                  <td className={td}>{s.roas == null ? "—" : `${s.roas.toFixed(2)}×`}</td>
                  <td className={cn(td, "font-semibold", s.profit < 0 && "text-red-600")}>{money(s.profit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <Card className="min-w-0">
          <CardHeader title={t("admin.dash.topProducts")} />
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg/60">
                <tr>
                  <th className={th}>{t("admin.product")}</th>
                  <th className={th}>{t("admin.units")}</th>
                  <th className={th}>{t("admin.dash.deliveredUnits")}</th>
                  <th className={th}>{t("admin.kpi.profit")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line tabular">
                {d.products.map((p) => (
                  <tr key={p.product_id ?? p.name}>
                    <td className={td}>
                      {p.product_id ? (
                        <Link to={`/admin/products/${p.product_id}`} className="font-medium hover:underline">
                          {p.name}
                        </Link>
                      ) : (
                        p.name
                      )}
                    </td>
                    <td className={td}>{p.units}</td>
                    <td className={td}>{p.delivered_units}</td>
                    <td className={td}>{money(p.profit)}</td>
                  </tr>
                ))}
                {!d.products.length ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-muted">
                      {t("admin.noData")}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </Card>
        <Card className="min-w-0">
          <CardHeader title={t("admin.dash.regions")} />
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg/60">
                <tr>
                  <th className={th}>{t("order.region")}</th>
                  <th className={th}>{t("admin.nav.orders")}</th>
                  <th className={th}>{t("admin.kpi.delivery")}</th>
                  <th className={th}>{t("admin.kpi.deliveredRevenue")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line tabular">
                {d.regions.map((r) => {
                  const fin = r.delivered + r.returned;
                  return (
                    <tr key={r.name}>
                      <td className={td}>{r.name}</td>
                      <td className={td}>{r.orders}</td>
                      <td className={cn(td, fin && r.delivered / fin < 0.6 && "text-red-600")}>{fin ? pct(r.delivered / fin) : "—"}</td>
                      <td className={td}>{money(r.revenue)}</td>
                    </tr>
                  );
                })}
                {!d.regions.length ? (
                  <tr>
                    <td colSpan={4} className="px-4 py-8 text-center text-muted">
                      {t("admin.noData")}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      {d.campaigns.length ? (
        <Card className="mt-5">
          <CardHeader title={t("admin.dash.campaigns")} description={t("admin.dash.campaignsHint")} />
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg/60">
                <tr>
                  <th className={th}>utm_source</th>
                  <th className={th}>utm_campaign</th>
                  <th className={th}>{t("admin.nav.orders")}</th>
                  <th className={th}>{t("admin.kpi.confirmation")}</th>
                  <th className={th}>{t("admin.kpi.deliveredRevenue")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line tabular">
                {d.campaigns.map((c) => (
                  <tr key={`${c.source}|${c.campaign}`}>
                    <td className={td}>{c.source || "—"}</td>
                    <td className={td}>{c.campaign || "—"}</td>
                    <td className={td}>{c.orders}</td>
                    <td className={td}>{pct(c.orders ? c.confirmed / c.orders : null)}</td>
                    <td className={td}>{money(c.revenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
    </div>
  );
}

const SOURCE_KEYS = ["facebook", "instagram", "tiktok", "google", "youtube", "whatsapp", "snapchat", "x", "search", "email", "direct"] as const;

function sourceLabel(dim: string, t: ReturnType<typeof useAdmin>["t"]) {
  return (SOURCE_KEYS as readonly string[]).includes(dim) ? t(`source.${dim as (typeof SOURCE_KEYS)[number]}`) : dim;
}

/** Descending funnel: each step shows its count, the share kept from the previous step, and of all visitors. */
function Funnel({ funnel }: { funnel: Dashboard["funnel"] }) {
  const { t } = useAdmin();
  const steps = [
    { key: "visitors", label: t("funnel.visitors"), value: funnel.visitors },
    ...(funnel.addToCart == null ? [] : [{ key: "cart", label: t("funnel.addToCart"), value: funnel.addToCart }]),
    { key: "checkout", label: t("funnel.checkout"), value: funnel.checkout },
    { key: "orders", label: t("funnel.orders"), value: funnel.orders },
    { key: "confirmed", label: t("funnel.confirmed"), value: funnel.confirmed },
    { key: "delivered", label: t("funnel.delivered"), value: funnel.delivered },
  ];
  const top = Math.max(1, steps[0].value, ...steps.map((s) => s.value));
  return (
    <ol className="grid gap-3">
      {steps.map((s, i) => {
        const prev = i > 0 ? steps[i - 1].value : null;
        const kept = prev ? s.value / prev : null;
        return (
          <li key={s.key} className="grid grid-cols-[130px_minmax(0,1fr)_110px] items-center gap-3 text-sm max-sm:grid-cols-[100px_minmax(0,1fr)_84px]">
            <span className="truncate font-medium">{s.label}</span>
            <span className="h-7 overflow-hidden rounded-md bg-black/[0.04]">
              <span
                className="flex h-full items-center rounded-md bg-[var(--accent)] px-2 text-xs font-semibold text-white tabular"
                style={{ width: `${Math.max(s.value ? 4 : 0, (s.value / top) * 100)}%`, opacity: 1 - i * 0.1 }}
              >
                {s.value > 0 && s.value / top > 0.12 ? formatNumber(s.value) : null}
              </span>
            </span>
            <span className="text-end text-xs text-muted tabular">
              {s.value / top <= 0.12 ? <span className="me-1 font-semibold text-fg">{formatNumber(s.value)}</span> : null}
              {i === 0 ? "100%" : kept == null ? "—" : formatPercent(kept, 0)}
            </span>
          </li>
        );
      })}
      <li className="text-xs text-muted">{t("admin.dash.funnelNote")}</li>
    </ol>
  );
}
