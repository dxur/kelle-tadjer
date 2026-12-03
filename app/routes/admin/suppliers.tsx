import { HandCoins, Pencil, Plus, Truck } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { MoneyInput, PageHeader, StatCard, td, th, TabStrip } from "~/components/admin/kit";
import { Badge, Button, Card, CardHeader, EmptyState, Field, IconButton, Input, Modal, Select, Switch } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { can } from "~/lib/permissions";
import { assertCan, requireAdmin } from "~/lib/server/auth.server";
import { envOf } from "~/lib/server/db.server";
import {
  listSupplierPayments,
  recordSupplierPayment,
  saveSupplier,
  storeToday,
  supplierBalances,
  type PaymentMethod,
  type SupplierKind,
} from "~/lib/server/production.server";
import { cn } from "~/lib/utils";
import type { Route } from "./+types/suppliers";

// Mirrors SUPPLIER_KINDS / PAYMENT_METHODS in production.server.ts (kept here so the component never imports a server module).
const KINDS = ["supplier", "workshop", "other"] as const;
const METHODS = ["cash", "transfer", "ccp", "other"] as const;
const TABS = ["all", ...KINDS] as const;

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, ["production.manage", "finance.manage"]);
  const supplierId = new URL(request.url).searchParams.get("supplier");
  const [balances, today] = await Promise.all([supplierBalances(env), storeToday(env)]);
  const selected = balances.find((b) => b.id === supplierId) ?? null;
  const payments = selected ? await listSupplierPayments(env, selected.id) : [];
  return { balances, selected: selected ? selected.id : null, payments, today };
}

type SupplierBody = { id?: string; kind: SupplierKind; name: string; phone: string | null; note: string | null; is_active: boolean };
type PaymentBody = { supplier_id: string; day: string; amount: number; method: PaymentMethod; note: string | null };

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, ["production.manage", "finance.manage"]);
  const body = await readJson<{ supplier?: SupplierBody; payment?: PaymentBody }>(request);
  if (body.intent === "save-supplier" && body.supplier) {
    assertCan(admin, "production.manage");
    return saveSupplier(env, body.supplier);
  }
  if (body.intent === "record-payment" && body.payment) {
    assertCan(admin, "finance.manage");
    return recordSupplierPayment(env, admin.id, body.payment);
  }
  return { ok: false, error: "unknown_intent" };
}

type SupplierForm = { id?: string; kind: SupplierKind; name: string; phone: string; note: string; is_active: boolean };
type PaymentForm = { supplier_id: string; supplier_name: string; day: string; amount: number; method: PaymentMethod; note: string };

export default function Suppliers({ loaderData }: Route.ComponentProps) {
  const { balances, selected, payments, today } = loaderData;
  const { t, money, admin } = useAdmin();
  const [params] = useSearchParams();
  const kindParam = params.get("kind");
  const kind = (TABS as readonly string[]).includes(kindParam ?? "") ? (kindParam as (typeof TABS)[number]) : "all";
  const [editing, setEditing] = useState<SupplierForm | null>(null);
  const [paying, setPaying] = useState<PaymentForm | null>(null);
  const saveAct = useJsonAction({ onSuccess: () => setEditing(null) });
  const payAct = useJsonAction({ onSuccess: () => setPaying(null) });
  const canManage = can(admin, "production.manage");
  const canPay = can(admin, "finance.manage");

  const visible = balances.filter((b) => kind === "all" || b.kind === kind);
  const totalOwed = balances.reduce((s, b) => s + b.owed, 0);
  const current = balances.find((b) => b.id === selected) ?? null;
  const tabLink = (k: string) => {
    const next = new URLSearchParams(params);
    if (k === "all") next.delete("kind");
    else next.set("kind", k);
    return `?${next}`;
  };
  const selectLink = (id: string) => {
    const next = new URLSearchParams(params);
    if (next.get("supplier") === id) next.delete("supplier");
    else next.set("supplier", id);
    return `?${next}`;
  };

  return (
    <>
      <PageHeader
        title={t("admin.nav.suppliers")}
        description={t("prod.suppliers.description")}
        actions={
          canManage ? (
            <Button onClick={() => setEditing({ kind: kind === "all" ? "supplier" : kind, name: "", phone: "", note: "", is_active: true })}>
              <Plus className="size-4" /> {t("prod.suppliers.new")}
            </Button>
          ) : null
        }
      />

      <div className="mb-4 grid gap-4 sm:grid-cols-2">
        <StatCard label={t("prod.suppliers.totalOwed")} value={money(totalOwed)} sub={t("prod.suppliers.owedHint")} />
        <StatCard label={t("prod.suppliers.count")} value={balances.filter((b) => b.is_active).length} />
      </div>

      <TabStrip tabs={TABS.map((k) => ({ key: k, to: tabLink(k), label: t(`prod.kind.${k}` as const), active: k === kind }))} />

      <Card className="min-w-0 overflow-hidden">
        {visible.length === 0 ? (
          <EmptyState icon={<Truck />} title={t("prod.suppliers.empty")} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg/60">
                <tr>
                  <th className={th}>{t("admin.name")}</th>
                  <th className={cn(th, "hidden sm:table-cell")}>{t("prod.suppliers.phone")}</th>
                  <th className={cn(th, "hidden text-end lg:table-cell")}>{t("prod.suppliers.purchases")}</th>
                  <th className={cn(th, "hidden text-end lg:table-cell")}>{t("prod.suppliers.production")}</th>
                  <th className={cn(th, "hidden text-end md:table-cell")}>{t("prod.suppliers.paid")}</th>
                  <th className={cn(th, "text-end")}>{t("prod.suppliers.owed")}</th>
                  <th className="w-24" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {visible.map((b) => (
                  <tr key={b.id} className={cn(!b.is_active && "opacity-50", b.id === selected && "bg-primary/5")}>
                    <td className={td}>
                      <Link to={selectLink(b.id)} replace className="font-semibold hover:text-primary">
                        {b.name}
                      </Link>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                        <Badge tone={b.kind === "workshop" ? "violet" : b.kind === "other" ? "gray" : "blue"}>{t(`prod.kind.${b.kind}` as const)}</Badge>
                        {!b.is_active ? <Badge tone="gray">{t("admin.hidden")}</Badge> : null}
                      </div>
                    </td>
                    <td className={cn(td, "hidden text-xs sm:table-cell")} dir="ltr">
                      {b.phone ?? "—"}
                    </td>
                    <td className={cn(td, "hidden text-end tabular lg:table-cell")}>{money(b.purchases)}</td>
                    <td className={cn(td, "hidden text-end tabular lg:table-cell")}>{money(b.production)}</td>
                    <td className={cn(td, "hidden text-end tabular md:table-cell")}>{money(b.paid)}</td>
                    <td className={cn(td, "text-end font-bold tabular", b.owed > 0 ? "text-red-600" : "text-emerald-600")}>{money(b.owed)}</td>
                    <td className="px-2">
                      <div className="flex justify-end">
                        {canPay ? (
                          <IconButton
                            label={t("prod.suppliers.recordPayment")}
                            onClick={() => setPaying({ supplier_id: b.id, supplier_name: b.name, day: today, amount: Math.max(0, b.owed), method: "cash", note: "" })}
                          >
                            <HandCoins className="size-4" />
                          </IconButton>
                        ) : null}
                        {canManage ? (
                          <IconButton
                            label={t("common.edit")}
                            onClick={() =>
                              setEditing({ id: b.id, kind: b.kind, name: b.name, phone: b.phone ?? "", note: b.note ?? "", is_active: b.is_active })
                            }
                          >
                            <Pencil className="size-4" />
                          </IconButton>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {current ? (
        <Card className="mt-6 min-w-0 overflow-hidden">
          <CardHeader
            title={t("prod.suppliers.history", { name: current.name })}
            description={t("prod.suppliers.historyHint")}
            actions={
              canPay ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    setPaying({ supplier_id: current.id, supplier_name: current.name, day: today, amount: Math.max(0, current.owed), method: "cash", note: "" })
                  }
                >
                  <HandCoins className="size-4" /> {t("prod.suppliers.recordPayment")}
                </Button>
              ) : null
            }
          />
          {payments.length === 0 ? (
            <EmptyState title={t("prod.suppliers.noPayments")} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-line bg-bg/60">
                  <tr>
                    <th className={th}>{t("admin.date")}</th>
                    <th className={th}>{t("prod.payment.method")}</th>
                    <th className={th}>{t("admin.note")}</th>
                    <th className={cn(th, "text-end")}>{t("prod.payment.amount")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {payments.map((p) => (
                    <tr key={p.id}>
                      <td className={cn(td, "tabular")} dir="ltr">
                        {p.day}
                      </td>
                      <td className={td}>{t(`prod.method.${p.method}` as const)}</td>
                      <td className={cn(td, "text-muted")}>{p.note ?? ""}</td>
                      <td className={cn(td, "text-end font-semibold tabular")}>{money(p.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}

      {/* supplier create / edit */}
      <Modal
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing?.id ? t("prod.suppliers.edit") : t("prod.suppliers.new")}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              loading={saveAct.busy}
              disabled={!editing?.name.trim()}
              onClick={() =>
                editing &&
                saveAct.submit({
                  intent: "save-supplier",
                  supplier: { id: editing.id, kind: editing.kind, name: editing.name, phone: editing.phone || null, note: editing.note || null, is_active: editing.is_active },
                })
              }
            >
              {t("common.save")}
            </Button>
          </>
        }
      >
        {editing ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("admin.name")} className="sm:col-span-2">
              <Input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </Field>
            <Field label={t("prod.suppliers.kind")}>
              <Select value={editing.kind} onChange={(e) => setEditing({ ...editing, kind: e.target.value as SupplierKind })}>
                {KINDS.map((k) => (
                  <option key={k} value={k}>
                    {t(`prod.kind.${k}` as const)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("prod.suppliers.phone")}>
              <Input dir="ltr" inputMode="tel" value={editing.phone} onChange={(e) => setEditing({ ...editing, phone: e.target.value })} />
            </Field>
            <Field label={t("admin.note")} className="sm:col-span-2">
              <Input value={editing.note} onChange={(e) => setEditing({ ...editing, note: e.target.value })} />
            </Field>
            <Switch
              className="sm:col-span-2"
              checked={editing.is_active}
              onChange={(is_active) => setEditing({ ...editing, is_active })}
              label={t("admin.active")}
              description={t("prod.suppliers.activeHint")}
            />
          </div>
        ) : null}
      </Modal>

      {/* supplier payment */}
      <Modal
        open={!!paying}
        onClose={() => setPaying(null)}
        title={t("prod.suppliers.recordPayment")}
        footer={
          <>
            <Button variant="secondary" onClick={() => setPaying(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              loading={payAct.busy}
              disabled={!paying?.amount}
              onClick={() =>
                paying &&
                payAct.submit({
                  intent: "record-payment",
                  payment: { supplier_id: paying.supplier_id, day: paying.day, amount: paying.amount, method: paying.method, note: paying.note.trim() || null },
                })
              }
            >
              {t("common.save")}
            </Button>
          </>
        }
      >
        {paying ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <p className="sm:col-span-2 text-sm text-muted">
              {paying.supplier_name}
              {balances.find((b) => b.id === paying.supplier_id) ? (
                <>
                  {" · "}
                  {t("prod.suppliers.owed")}: <span className="font-semibold text-fg tabular">{money(balances.find((b) => b.id === paying.supplier_id)!.owed)}</span>
                </>
              ) : null}
            </p>
            <Field label={t("admin.date")}>
              <Input type="date" dir="ltr" value={paying.day} onChange={(e) => setPaying({ ...paying, day: e.target.value })} />
            </Field>
            <Field label={t("prod.payment.amount")}>
              <MoneyInput value={paying.amount} onChange={(v) => setPaying({ ...paying, amount: v ?? 0 })} />
            </Field>
            <Field label={t("prod.payment.method")}>
              <Select value={paying.method} onChange={(e) => setPaying({ ...paying, method: e.target.value as PaymentMethod })}>
                {METHODS.map((m) => (
                  <option key={m} value={m}>
                    {t(`prod.method.${m}` as const)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("admin.note")} className="sm:col-span-2">
              <Input value={paying.note} onChange={(e) => setPaying({ ...paying, note: e.target.value })} />
            </Field>
          </div>
        ) : null}
      </Modal>
    </>
  );
}
