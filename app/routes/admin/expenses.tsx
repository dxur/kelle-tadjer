import { Landmark, Receipt, Trash2 } from "lucide-react";
import { useState } from "react";
import { Form, useNavigation, useSubmit } from "react-router";
import { ShareBars } from "~/components/admin/chart";
import { MoneyInput, PageHeader, TabStrip, td, th } from "~/components/admin/kit";
import { Button, Card, CardHeader, EmptyState, Field, IconButton, Input, Select } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { EXPENSE_CATEGORIES, isExpenseCategory, type ExpenseCategory } from "~/lib/finance";
import { requireAdmin, assertCan } from "~/lib/server/auth.server";
import { envOf } from "~/lib/server/db.server";
import { addCapital, addExpense, deleteCapital, deleteExpense, listCapital, listExpenses, parseRange } from "~/lib/server/finance.server";
import { getSettings } from "~/lib/server/settings.server";
import { can } from "~/lib/permissions";
import { cn, dayKey } from "~/lib/utils";
import type { Route } from "./+types/expenses";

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
  const p = new URL(request.url).searchParams;
  const { preset, range } = parseRange(p, settings.timezone);
  const category = isExpenseCategory(p.get("category")) ? (p.get("category") as ExpenseCategory) : "";
  const tab = p.get("tab") === "capital" ? "capital" : "expenses";
  const [rows, capital] = await Promise.all([tab === "expenses" ? listExpenses(env, range, category || null) : [], tab === "capital" ? listCapital(env) : []]);
  return { tab, capital, rows, range, preset, category, canManage: can(admin, "finance.manage"), today: dayKey(Date.now(), settings.timezone) };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, "finance.view");
  assertCan(admin, "finance.manage");
  const b = await readJson<{ id: string; day: string; category: string; kind: string; amount: number; note: string }>(request);
  if (b.intent === "add-capital") {
    const r = await addCapital(env, admin.id, b);
    return r.ok ? { ok: true } : r;
  }
  if (b.intent === "delete-capital") {
    await deleteCapital(env, b.id);
    return { ok: true };
  }
  if (b.intent === "add") {
    const r = await addExpense(env, admin.id, b);
    return r.ok ? { ok: true } : r;
  }
  if (b.intent === "delete") {
    await deleteExpense(env, b.id);
    return { ok: true };
  }
  return { ok: false, error: "unknown_intent" };
}

function Capital({ d }: { d: Route.ComponentProps["loaderData"] }) {
  const { t, money } = useAdmin();
  const [f, setF] = useState({ day: d.today, kind: "injection", amount: 0 as number | null, note: "" });
  const act = useJsonAction({ onSuccess: () => setF((x) => ({ ...x, amount: null, note: "" })) });
  const net = d.capital.reduce((s, r) => s + (r.kind === "injection" ? r.amount : -r.amount), 0);
  return (
    <>
      <p className="mb-3 text-sm text-muted">{t("fin.cap.description")}</p>
      {d.canManage ? (
        <Card className="mb-5">
          <CardHeader title={t("fin.cap.add")} />
          <form
            className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-[150px_220px_160px_1fr_auto] lg:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              act.submit({ intent: "add-capital", ...f });
            }}
          >
            <Field label={t("admin.date")}>
              <Input type="date" value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} />
            </Field>
            <Field label={t("fin.cap.kind")}>
              <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
                <option value="injection">{t("fin.cap.injection")}</option>
                <option value="withdrawal">{t("fin.cap.withdrawal")}</option>
              </Select>
            </Field>
            <Field label={t("fin.amount")}>
              <MoneyInput value={f.amount} nullable onChange={(amount) => setF({ ...f, amount })} />
            </Field>
            <Field label={t("admin.note")}>
              <Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
            </Field>
            <Button type="submit" loading={act.busy}>
              {t("common.add")}
            </Button>
          </form>
        </Card>
      ) : (
        <p className="mb-5 text-sm text-muted">{t("fin.readOnly")}</p>
      )}
      <Card className="min-w-0">
        <CardHeader title={t("fin.cap.listTitle")} description={`${t("fin.cap.net")}: ${money(net)}`} />
        {d.capital.length === 0 ? (
          <EmptyState icon={<Landmark />} title={t("fin.cap.empty")} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg/60">
                <tr>
                  <th className={th}>{t("admin.date")}</th>
                  <th className={th}>{t("fin.cap.kind")}</th>
                  <th className={th}>{t("admin.note")}</th>
                  <th className={cn(th, "text-end")}>{t("fin.amount")}</th>
                  <th className="w-12" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line tabular">
                {d.capital.map((r) => (
                  <tr key={r.id}>
                    <td className={cn(td, "whitespace-nowrap")}>{r.day}</td>
                    <td className={td}>{t(`fin.cap.${r.kind}`)}</td>
                    <td className={cn(td, "text-muted")}>{r.note}</td>
                    <td className={cn(td, "font-semibold text-end", r.kind === "withdrawal" && "text-red-600")}>
                      {r.kind === "withdrawal" ? "− " : ""}
                      {money(r.amount)}
                    </td>
                    <td className="px-2">
                      {d.canManage ? (
                        <IconButton label={t("common.delete")} className="hover:text-red-600" onClick={() => act.submit({ intent: "delete-capital", id: r.id })}>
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
    </>
  );
}

export default function Expenses({ loaderData: d }: Route.ComponentProps) {
  const { t, money } = useAdmin();
  const submit = useSubmit();
  const loading = useNavigation().state === "loading";
  const [f, setF] = useState({ day: d.today, category: "rent" as ExpenseCategory, amount: 0 as number | null, note: "" });
  const act = useJsonAction({ onSuccess: () => setF((x) => ({ ...x, amount: null, note: "" })) });

  const total = d.rows.reduce((s, r) => s + r.amount, 0);
  const byCategory = EXPENSE_CATEGORIES.map((c) => {
    const rows = d.rows.filter((r) => r.category === c);
    return { category: c, amount: rows.reduce((s, r) => s + r.amount, 0), count: rows.length };
  }).filter((c) => c.count > 0);

  const tabs = (
    <TabStrip
      tabs={[
        { key: "expenses", to: "/admin/expenses", label: t("fin.tab.expenses"), active: d.tab === "expenses" },
        { key: "capital", to: "/admin/expenses?tab=capital", label: t("fin.tab.capital"), active: d.tab === "capital" },
      ]}
    />
  );
  if (d.tab === "capital") {
    return (
      <div className={cn("transition-opacity", loading && "opacity-60")}>
        <PageHeader title={t("admin.nav.expenses")} description={t("fin.cap.description")} />
        {tabs}
        <Capital d={d} />
      </div>
    );
  }

  return (
    <div className={cn("transition-opacity", loading && "opacity-60")}>
      <PageHeader
        title={t("admin.nav.expenses")}
        description={t("fin.exp.description")}
        actions={
          <Form method="get" className="flex flex-wrap items-center gap-2" onChange={(e) => submit(e.currentTarget, { replace: true })}>
            <Select name="category" defaultValue={d.category} className="w-auto">
              <option value="">{t("fin.exp.allCategories")}</option>
              {EXPENSE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {t(`fin.cat.${c}`)}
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

      {tabs}
      <p className="mb-3 text-xs text-muted">{t("fin.exp.catMarketingNote")}</p>
      {d.canManage ? (
        <Card className="mb-5">
          <CardHeader title={t("fin.exp.add")} />
          <form
            className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-[150px_200px_160px_1fr_auto] lg:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              act.submit({ intent: "add", ...f });
            }}
          >
            <Field label={t("admin.date")}>
              <Input type="date" value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} />
            </Field>
            <Field label={t("fin.exp.category")}>
              <Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as ExpenseCategory })}>
                {EXPENSE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {t(`fin.cat.${c}`)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("fin.amount")}>
              <MoneyInput value={f.amount} nullable onChange={(amount) => setF({ ...f, amount })} />
            </Field>
            <Field label={t("admin.note")}>
              <Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
            </Field>
            <Button type="submit" loading={act.busy}>
              {t("common.add")}
            </Button>
          </form>
        </Card>
      ) : (
        <p className="mb-5 text-sm text-muted">{t("fin.readOnly")}</p>
      )}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Card className="min-w-0">
          <CardHeader title={t("fin.exp.listTitle")} description={`${t("fin.exp.entries", { count: d.rows.length })} · ${t("fin.exp.total")}: ${money(total)}`} />
          {d.rows.length === 0 ? (
            <EmptyState icon={<Receipt />} title={t("fin.exp.empty")} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-line bg-bg/60">
                  <tr>
                    <th className={th}>{t("admin.date")}</th>
                    <th className={th}>{t("fin.exp.category")}</th>
                    <th className={th}>{t("admin.note")}</th>
                    <th className={cn(th, "text-end")}>{t("fin.amount")}</th>
                    <th className="w-12" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-line tabular">
                  {d.rows.map((r) => (
                    <tr key={r.id}>
                      <td className={cn(td, "whitespace-nowrap")}>{r.day}</td>
                      <td className={td}>{t(`fin.cat.${r.category}`)}</td>
                      <td className={cn(td, "text-muted")}>{r.note}</td>
                      <td className={cn(td, "font-semibold text-end")}>{money(r.amount)}</td>
                      <td className="px-2">
                        {d.canManage ? (
                          <IconButton label={t("common.delete")} className="hover:text-red-600" onClick={() => act.submit({ intent: "delete", id: r.id })}>
                            <Trash2 className="size-4" />
                          </IconButton>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="border-t border-line bg-bg/60 font-semibold tabular">
                  <tr>
                    <td className={td} colSpan={3}>
                      {t("fin.exp.total")}
                    </td>
                    <td className={cn(td, "text-end")}>{money(total)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </Card>

        <Card className="min-w-0">
          <CardHeader title={t("fin.byCategory")} description={t("fin.byCategoryHint")} />
          <div className="p-5">
            {byCategory.length ? (
              <ShareBars
                total={total}
                format={money}
                items={byCategory.map((c) => ({ key: c.category, label: t(`fin.cat.${c.category}`), value: c.amount, color: CATEGORY_COLOR[c.category] }))}
              />
            ) : (
              <p className="py-8 text-center text-sm text-muted">{t("admin.noData")}</p>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}
