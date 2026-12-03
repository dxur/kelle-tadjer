import { Banknote, Trash2, Wallet } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Form, Link, useNavigation, useSubmit } from "react-router";
import { ShareBars } from "~/components/admin/chart";
import { MoneyInput, PageHeader, StatCard, td, th } from "~/components/admin/kit";
import { Button, Card, CardHeader, EmptyState, Field, IconButton, Input, Select } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import type { ExpenseCategory } from "~/lib/finance";
import { formatNumber, formatPercent } from "~/lib/money";
import { requireAdmin, assertCan } from "~/lib/server/auth.server";
import { envOf } from "~/lib/server/db.server";
import { addSettlement, deleteSettlement, getFinance, listSettlements, parseRange } from "~/lib/server/finance.server";
import { getSettings } from "~/lib/server/settings.server";
import { can } from "~/lib/permissions";
import { cn, dayKey } from "~/lib/utils";
import type { Route } from "./+types/finance";

const PRESETS = ["today", "yesterday", "7d", "30d", "month", "90d"] as const;

const CATEGORY_COLOR: Record<ExpenseCategory, string> = {
  rent: "#6366f1",
  salaries: "#8b5cf6",
  packaging: "#ec4899",
  utilities: "#0ea5e9",
  transport: "#14b8a6",
  equipment: "#f59e0b",
  fees: "#64748b",
  marketing_other: "#f97316",
  other: "#a3a3a3",
};

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, "finance.view");
  const settings = await getSettings(env);
  const { preset, range } = parseRange(new URL(request.url).searchParams, settings.timezone);
  const [finance, settlements] = await Promise.all([getFinance(env, range, settings.timezone), listSettlements(env, range)]);
  return {
    ...finance,
    preset,
    settlements,
    canManage: can(admin, "finance.manage"),
    today: dayKey(Date.now(), settings.timezone),
  };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, "finance.view");
  assertCan(admin, "finance.manage");
  const b = await readJson<{ id: string; day: string; amount: number; note: string }>(request);
  if (b.intent === "add-settlement") {
    const r = await addSettlement(env, admin.id, b);
    return r.ok ? { ok: true } : r;
  }
  if (b.intent === "delete-settlement") {
    await deleteSettlement(env, b.id);
    return { ok: true };
  }
  return { ok: false, error: "unknown_intent" };
}

export default function Finance({ loaderData: d }: Route.ComponentProps) {
  const { t, money } = useAdmin();
  const submit = useSubmit();
  const loading = useNavigation().state === "loading";
  const p = d.pnl;
  const share = (v: number) => (p.revenue > 0 ? formatPercent(v / p.revenue) : "—");
  const [sf, setSf] = useState({ day: d.today, amount: 0 as number | null, note: "" });
  const act = useJsonAction({ onSuccess: () => setSf((x) => ({ ...x, amount: null, note: "" })) });

  return (
    <div className={cn("transition-opacity", loading && "opacity-60")}>
      <PageHeader
        title={t("admin.nav.finance")}
        description={t("admin.dash.period", { from: d.range.from, to: d.range.to })}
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

      <p className="mb-3 text-sm text-muted">{t("fin.description")}</p>

      {/* headline numbers */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label={t("fin.stat.revenue")} value={money(p.revenue)} hint={t("fin.stat.revenueHint")} />
        <StatCard label={t("fin.stat.cogs")} value={money(p.cogs)} hint={t("fin.stat.cogsHint")} />
        <StatCard label={t("fin.stat.courier")} value={money(p.courierFees)} hint={t("fin.stat.courierHint")} />
        <StatCard label={t("admin.spend")} value={money(p.adSpend)} />
        <StatCard label={t("fin.stat.expenses")} value={money(p.expenses)} />
        <StatCard
          label={t("admin.kpi.netProfit")}
          value={<span className={cn(p.netProfit < 0 && "text-red-600")}>{money(p.netProfit)}</span>}
          hint={t("admin.kpi.netProfitHint")}
        />
        <StatCard label={t("fin.stat.margin")} value={formatPercent(p.margin)} hint={t("fin.stat.marginHint")} />
        <StatCard label={t("fin.stat.delivered")} value={formatNumber(p.delivered)} sub={t("fin.stat.returnedCount", { count: p.returned })} />
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        {/* P&L, top to bottom */}
        <Card className="min-w-0">
          <CardHeader title={t("fin.pnl.title")} description={t("fin.pnl.description")} />
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg/60">
                <tr>
                  <th className={th} />
                  <th className={cn(th, "text-end")}>{t("fin.pnl.amount")}</th>
                  <th className={cn(th, "text-end")}>{t("fin.pnl.share")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line tabular">
                <PnlRow label={t("fin.pnl.revenue")} value={p.revenue} share={share(p.revenue)} money={money} strong />
                <PnlRow label={t("fin.pnl.cogs")} value={-p.cogs} share={share(p.cogs)} money={money} />
                <PnlRow label={t("fin.pnl.deliveryFees")} value={-p.deliveryFees} share={share(p.deliveryFees)} money={money} />
                <PnlRow label={t("fin.pnl.returnFees")} value={-p.returnFees} share={share(p.returnFees)} money={money} />
                <PnlRow label={t("fin.pnl.grossProfit")} value={p.grossProfit} share={share(p.grossProfit)} money={money} strong line />
                <PnlRow label={t("fin.pnl.adSpend")} value={-p.adSpend} share={share(p.adSpend)} money={money} />
                <PnlRow label={t("fin.pnl.expenses")} value={-p.expenses} share={share(p.expenses)} money={money} />
                <PnlRow label={t("fin.pnl.netProfit")} value={p.netProfit} share={formatPercent(p.margin)} money={money} strong line big />
              </tbody>
            </table>
          </div>
          <p className="border-t border-line px-5 py-4 text-xs leading-relaxed text-muted">{t("fin.pnl.note")}</p>
        </Card>

        {/* cash & position: not limited to the period */}
        <Card className="min-w-0">
          <CardHeader title={t("fin.cash.title")} description={t("fin.cash.hint")} />
          <ul className="divide-y divide-line px-5">
            <CashRow label={t("fin.cash.inTransit")} hint={`${t("fin.cash.inTransitHint")} · ${t("fin.cash.orders", { count: d.position.codInTransitCount })}`} value={money(d.position.codInTransit)} />
            <CashRow label={t("fin.cash.uncollected")} hint={t("fin.cash.uncollectedHint")} value={money(d.position.uncollected)} />
            <CashRow
              label={t("fin.cash.payables")}
              hint={
                <>
                  {t("fin.cash.payablesHint")} ·{" "}
                  <Link to="/admin/suppliers" className="font-semibold text-[var(--accent)] hover:underline">
                    {t("fin.cash.openSuppliers")}
                  </Link>
                </>
              }
              value={money(d.position.payables)}
            />
            <CashRow label={t("fin.cash.inventory")} hint={t("fin.cash.inventoryHint")} value={money(d.position.inventoryValue)} />
          </ul>
        </Card>
      </div>

      {/* capital & estimates: all time */}
      <Card className="mt-5 min-w-0">
        <CardHeader
          title={t("fin.pos.title")}
          description={t("fin.pos.note")}
          actions={
            <Link to="/admin/expenses?tab=capital" className="text-sm font-semibold text-[var(--accent)] hover:underline">
              {t("fin.pos.manageCapital")}
            </Link>
          }
        />
        <ul className="grid divide-y divide-line px-5 lg:grid-cols-2 lg:gap-x-10 lg:divide-y-0">
          <CashRow label={t("fin.pos.capital")} hint={t("fin.pos.capitalHint")} value={money(d.position.capitalNet)} />
          <CashRow label={t("fin.pos.cash")} hint={t("fin.pos.cashHint")} value={money(d.position.cashEstimate)} />
          <CashRow label={t("fin.pos.receivables")} hint={t("fin.pos.receivablesHint")} value={money(d.position.receivables)} />
          <CashRow label={t("fin.pos.equity")} hint={t("fin.pos.equityHint")} value={money(d.position.equityEstimate)} />
          <CashRow label={t("fin.pos.roc")} hint={t("fin.pos.rocHint")} value={d.position.returnOnCapital == null ? "—" : formatPercent(d.position.returnOnCapital)} />
        </ul>
      </Card>

      <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Card className="min-w-0">
          <CardHeader title={t("fin.chart.title")} description={t("fin.chart.hint")} />
          <div className="p-5">
            <div className="mb-3 flex flex-wrap gap-4 text-xs text-muted">
              <span className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-sm bg-[var(--accent)] opacity-35" />
                {t("fin.chart.revenue")}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="size-2.5 rounded-sm bg-emerald-500" />
                {t("fin.chart.net")}
              </span>
            </div>
            {d.series.length ? (
              <RevenueProfitChart data={d.series} format={money} labels={{ revenue: t("fin.chart.revenue"), net: t("fin.chart.net") }} />
            ) : (
              <p className="py-8 text-center text-sm text-muted">{t("admin.noData")}</p>
            )}
          </div>
        </Card>

        <Card className="min-w-0">
          <CardHeader
            title={t("fin.byCategory")}
            description={t("fin.byCategoryHint")}
            actions={
              <Link to="/admin/expenses" className="text-sm font-semibold text-[var(--accent)] hover:underline">
                {t("fin.manage")}
              </Link>
            }
          />
          <div className="p-5">
            {d.expensesByCategory.length ? (
              <ShareBars
                total={p.expenses}
                format={money}
                items={d.expensesByCategory.map((c) => ({
                  key: c.category,
                  label: t(`fin.cat.${c.category}`),
                  value: c.amount,
                  color: CATEGORY_COLOR[c.category],
                }))}
              />
            ) : (
              <p className="py-8 text-center text-sm text-muted">{t("admin.noData")}</p>
            )}
          </div>
        </Card>
      </div>

      {/* courier payments received */}
      <Card className="mt-5 min-w-0">
        <CardHeader
          title={t("fin.settle.title")}
          description={`${t("fin.settle.hint")} · ${t("fin.settle.total")}: ${money(d.settlements.reduce((s, x) => s + x.amount, 0))}`}
        />
        {d.canManage ? (
          <form
            className="grid gap-3 border-b border-line p-5 sm:grid-cols-2 lg:grid-cols-[150px_180px_1fr_auto] lg:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              act.submit({ intent: "add-settlement", ...sf });
            }}
          >
            <Field label={t("admin.date")}>
              <Input type="date" value={sf.day} onChange={(e) => setSf({ ...sf, day: e.target.value })} />
            </Field>
            <Field label={t("fin.amount")}>
              <MoneyInput value={sf.amount} nullable onChange={(amount) => setSf({ ...sf, amount })} />
            </Field>
            <Field label={t("admin.note")}>
              <Input value={sf.note} onChange={(e) => setSf({ ...sf, note: e.target.value })} />
            </Field>
            <Button type="submit" loading={act.busy}>
              {t("fin.settle.add")}
            </Button>
          </form>
        ) : (
          <p className="border-b border-line px-5 py-3 text-xs text-muted">{t("fin.readOnly")}</p>
        )}
        {d.settlements.length === 0 ? (
          <EmptyState icon={<Banknote />} title={t("fin.settle.empty")} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg/60">
                <tr>
                  <th className={th}>{t("admin.date")}</th>
                  <th className={th}>{t("admin.note")}</th>
                  <th className={cn(th, "text-end")}>{t("fin.amount")}</th>
                  <th className="w-12" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line tabular">
                {d.settlements.map((s) => (
                  <tr key={s.id}>
                    <td className={td}>{s.day}</td>
                    <td className={cn(td, "text-muted")}>{s.note}</td>
                    <td className={cn(td, "font-semibold text-end")}>{money(s.amount)}</td>
                    <td className="px-2">
                      {d.canManage ? (
                        <IconButton label={t("common.delete")} className="hover:text-red-600" onClick={() => act.submit({ intent: "delete-settlement", id: s.id })}>
                          <Trash2 className="size-4" />
                        </IconButton>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function PnlRow({
  label,
  value,
  share,
  money,
  strong,
  line,
  big,
}: {
  label: string;
  value: number;
  share: string;
  money: (minor: number) => string;
  strong?: boolean;
  line?: boolean;
  big?: boolean;
}) {
  const negative = value < 0;
  return (
    <tr className={cn(line && "bg-bg/40")}>
      <td className={cn(td, strong && "font-semibold", big && "text-base")}>{label}</td>
      <td className={cn(td, "text-end", strong && "font-semibold", big && "text-base", value < 0 && !strong && "text-muted", value < 0 && strong && "text-red-600")}>
        {value < 0 ? `− ${money(-value)}` : money(Math.abs(value))}
      </td>
      <td className={cn(td, "text-end text-muted", big && "font-semibold text-fg")}>{share}</td>
    </tr>
  );
}

function CashRow({ label, hint, value }: { label: string; hint: ReactNode; value: string }) {
  return (
    <li className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0">
        <p className="flex items-center gap-2 text-sm font-medium">
          <Wallet className="size-4 shrink-0 text-muted" />
          {label}
        </p>
        <p className="mt-0.5 text-xs leading-relaxed text-muted">{hint}</p>
      </div>
      <p className="shrink-0 pt-0.5 text-sm font-bold tabular">{value}</p>
    </li>
  );
}

/** Grouped columns: revenue (soft) next to net profit (green, red when negative). Handles losses below zero. */
function RevenueProfitChart({
  data,
  format,
  labels,
}: {
  data: Array<{ day: string; revenue: number; netProfit: number }>;
  format: (minor: number) => string;
  labels: { revenue: string; net: string };
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(480);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(280, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const H = 220;
  const pad = { top: 10, right: 4, bottom: 22, left: 4 };
  const W = width;
  const innerW = W - pad.left - pad.right;
  const innerH = H - pad.top - pad.bottom;
  const hi = Math.max(0, ...data.flatMap((d) => [d.revenue, d.netProfit]));
  const lo = Math.min(0, ...data.map((d) => d.netProfit));
  const span = hi - lo || 1;
  const y = (v: number) => pad.top + ((hi - v) / span) * innerH;
  const zero = y(0);
  const band = innerW / Math.max(1, data.length);
  const barW = Math.max(1, Math.min(10, band / 2 - 1));
  const labelEvery = Math.ceil(data.length / Math.max(2, Math.floor(innerW / 56)));

  const bar = (x: number, v: number, fill: string, opacity: number) => {
    const a = y(v);
    const h = Math.abs(a - zero);
    return h > 0 ? <rect x={x} y={Math.min(a, zero)} width={barW} height={h} rx={Math.min(2, barW / 2)} fill={fill} opacity={opacity} /> : null;
  };

  return (
    <div ref={ref} className="relative w-full min-w-0" dir="ltr">
      <svg width={W} height={H} role="img" className="block overflow-visible">
        <line x1={pad.left} x2={W - pad.right} y1={zero} y2={zero} stroke="var(--c-muted)" strokeOpacity={0.5} strokeWidth={1} />
        {data.map((d, i) => {
          const cx = pad.left + i * band + band / 2;
          return (
            <g key={d.day}>
              <title>{`${d.day} · ${labels.revenue}: ${format(d.revenue)} · ${labels.net}: ${format(d.netProfit)}`}</title>
              {bar(cx - barW - 0.5, d.revenue, "var(--accent)", 0.35)}
              {bar(cx + 0.5, d.netProfit, d.netProfit >= 0 ? "#10b981" : "#ef4444", 1)}
              {i % labelEvery === 0 ? (
                <text x={cx} y={H - 6} textAnchor="middle" className="fill-[var(--c-muted)] text-[10px] tabular">
                  {d.day.slice(5)}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

