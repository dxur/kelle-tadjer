import { useState } from "react";
import { Form, useNavigation, useSubmit } from "react-router";
import { BreakEvenCalculator, EMPTY_PRESET, type BreakEvenPreset } from "~/components/admin/breakeven";
import { PageHeader, StatCard, td, th } from "~/components/admin/kit";
import { Card, CardHeader, EmptyState, Input, Select } from "~/components/ui";
import { useAdmin } from "~/lib/admin";
import { formatNumber, formatPercent } from "~/lib/money";
import { requireAdmin } from "~/lib/server/auth.server";
import { envOf } from "~/lib/server/db.server";
import { avgMonthlyExpenses, parseRange } from "~/lib/server/finance.server";
import { getProfitability } from "~/lib/server/profitability.server";
import { getSettings } from "~/lib/server/settings.server";
import { cn, dayKey } from "~/lib/utils";
import type { Route } from "./+types/profitability";

const PRESETS = ["today", "yesterday", "7d", "30d", "month", "90d"] as const;

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, "finance.view");
  const settings = await getSettings(env);
  const { preset, range } = parseRange(new URL(request.url).searchParams, settings.timezone);
  const [data, fixedMonthly] = await Promise.all([
    getProfitability(env, range, settings.timezone),
    avgMonthlyExpenses(env, dayKey(Date.now(), settings.timezone)),
  ]);
  return { ...data, preset, fixedMonthly };
}

type Row = Route.ComponentProps["loaderData"]["rows"][number];

function presetOf(r: Row): BreakEvenPreset {
  const n = r.delivered || 1;
  return {
    price: Math.round(r.revenue / n),
    cost: Math.round(r.cogs / n),
    delivery: Math.round(r.deliveryFees / n),
    returnFee: Math.round(r.returnCost ?? 0),
    confirm: Math.round((r.confirmRate ?? 0.6) * 1000) / 10,
    deliveryRate: Math.round((r.deliveryRate ?? 0.7) * 1000) / 10,
    cpl: Math.round(r.actualCpl ?? 0),
  };
}

export default function Profitability({ loaderData: d }: Route.ComponentProps) {
  const { t, money, tr } = useAdmin();
  const submit = useSubmit();
  const loading = useNavigation().state === "loading";
  const [pick, setPick] = useState<{ key: number; preset: BreakEvenPreset }>({ key: 0, preset: EMPTY_PRESET });
  const tot = d.totals;
  const cplBad = tot.breakEvenCpl != null && tot.actualCpl != null && tot.actualCpl > tot.breakEvenCpl;

  return (
    <div className={cn("transition-opacity", loading && "opacity-60")}>
      <PageHeader
        title={t("prof.title")}
        description={`${t("prof.description")} · ${t("admin.dash.period", { from: d.range.from, to: d.range.to })}`}
        actions={
          <Form method="get" className="flex flex-wrap items-center gap-2" onChange={(e) => submit(e.currentTarget, { replace: true })}>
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

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard
          label={t("prof.stat.net")}
          value={<span className={cn(tot.netProfit < 0 && "text-red-600")}>{money(tot.netProfit)}</span>}
          hint={t("prof.stat.netHint")}
        />
        <StatCard label={t("prof.stat.ads")} value={money(tot.adSpend)} sub={d.unattributed > 0 ? `${t("prof.unattributed")}: ${money(d.unattributed)}` : undefined} />
        <StatCard
          label={t("prof.stat.cpl")}
          value={<span className={cn(cplBad ? "text-red-600" : tot.actualCpl != null && "text-emerald-600")}>{tot.actualCpl != null ? money(Math.round(tot.actualCpl)) : "—"}</span>}
          sub={tot.breakEvenCpl != null ? t("prof.stat.breakEven", { value: money(Math.round(tot.breakEvenCpl)) }) : undefined}
          hint={t("prof.stat.cplHint")}
        />
        <StatCard label={t("prof.stat.delivery")} value={formatPercent(tot.deliveryRate)} sub={t("prof.inFlight", { count: tot.inFlight })} hint={t("prof.stat.deliveryHint")} />
      </div>

      <Card className="mt-5 min-w-0">
        <CardHeader title={t("prof.title")} />
        {d.rows.length === 0 && d.unattributed === 0 ? (
          <EmptyState title={t("prof.empty")} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg/60">
                <tr>
                  <th className={th}>{t("prof.col.product")}</th>
                  <th className={cn(th, "text-end")}>{t("prof.col.leads")}</th>
                  <th className={cn(th, "text-end")}>{t("prof.col.confirm")}</th>
                  <th className={cn(th, "text-end")}>{t("prof.col.delivery")}</th>
                  <th className={cn(th, "text-end")}>{t("prof.col.revenue")}</th>
                  <th className={cn(th, "text-end")}>{t("prof.col.ads")}</th>
                  <th className={cn(th, "text-end")}>{t("prof.col.cpl")}</th>
                  <th className={cn(th, "text-end")}>{t("prof.col.net")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line tabular">
                {d.rows.map((r) => {
                  const bad = r.breakEvenCpl != null && r.actualCpl != null && r.actualCpl > r.breakEvenCpl;
                  return (
                    <tr key={r.productId} className="cursor-pointer hover:bg-black/[.03]" onClick={() => setPick((p) => ({ key: p.key + 1, preset: presetOf(r) }))}>
                      <td className={cn(td, "font-medium")}>{tr(r.name) || r.productId}</td>
                      <td className={cn(td, "text-end")}>{formatNumber(r.leads)}</td>
                      <td className={cn(td, "text-end")}>{formatPercent(r.confirmRate)}</td>
                      <td className={cn(td, "text-end")}>{formatPercent(r.deliveryRate)}</td>
                      <td className={cn(td, "text-end")}>{money(r.revenue)}</td>
                      <td className={cn(td, "text-end")}>{money(r.adSpend)}</td>
                      <td className={cn(td, "whitespace-nowrap text-end")}>
                        {r.actualCpl != null ? <span className={bad ? "font-semibold text-red-600" : "font-semibold text-emerald-600"}>{money(Math.round(r.actualCpl))}</span> : "—"}
                        <span className="text-muted"> / {r.breakEvenCpl != null ? money(Math.round(r.breakEvenCpl)) : "—"}</span>
                      </td>
                      <td className={cn(td, "font-semibold text-end", r.netProfit < 0 && "text-red-600")}>{money(r.netProfit)}</td>
                    </tr>
                  );
                })}
                {d.unattributed > 0 ? (
                  <tr>
                    <td className={cn(td, "text-muted")} colSpan={5}>
                      {t("prof.unattributed")}
                    </td>
                    <td className={cn(td, "text-end")}>{money(d.unattributed)}</td>
                    <td className={td} />
                    <td className={cn(td, "font-semibold text-end text-red-600")}>{money(-d.unattributed)}</td>
                  </tr>
                ) : null}
              </tbody>
              <tfoot className="border-t border-line bg-bg/60 font-semibold tabular">
                <tr>
                  <td className={td}>{t("prof.total")}</td>
                  <td className={cn(td, "text-end")}>{formatNumber(tot.leads)}</td>
                  <td className={cn(td, "text-end")}>{formatPercent(tot.confirmRate)}</td>
                  <td className={cn(td, "text-end")}>{formatPercent(tot.deliveryRate)}</td>
                  <td className={cn(td, "text-end")}>{money(tot.revenue)}</td>
                  <td className={cn(td, "text-end")}>{money(tot.adSpend)}</td>
                  <td className={cn(td, "whitespace-nowrap text-end")}>
                    {tot.actualCpl != null ? money(Math.round(tot.actualCpl)) : "—"}
                    <span className="text-muted"> / {tot.breakEvenCpl != null ? money(Math.round(tot.breakEvenCpl)) : "—"}</span>
                  </td>
                  <td className={cn(td, "text-end", tot.netProfit < 0 && "text-red-600")}>{money(tot.netProfit)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        <p className="border-t border-line px-5 py-4 text-xs leading-relaxed text-muted">{t("prof.hint")}</p>
      </Card>

      <div className="mt-5">
        <BreakEvenCalculator key={pick.key} preset={pick.preset} fixedMonthly={d.fixedMonthly} />
      </div>
    </div>
  );
}
