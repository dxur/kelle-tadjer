import { Pencil, Plus, ReceiptText, Trash2 } from "lucide-react";
import { useState } from "react";
import { MoneyInput, PageHeader, td, th } from "~/components/admin/kit";
import { Badge, Button, Card, CardHeader, EmptyState, Field, IconButton, Input, Modal, Select, Switch } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { formatNumber } from "~/lib/money";
import { requireAdmin } from "~/lib/server/auth.server";
import { envOf } from "~/lib/server/db.server";
import {
  createPurchase,
  deletePurchase,
  listMaterials,
  listPurchases,
  listSuppliers,
  saveMaterial,
  storeToday,
  type PurchaseDraft,
} from "~/lib/server/production.server";
import { cn } from "~/lib/utils";
import type { Route } from "./+types/materials";

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, "production.manage");
  const [materials, purchases, suppliers, today] = await Promise.all([
    listMaterials(env),
    listPurchases(env),
    listSuppliers(env),
    storeToday(env),
  ]);
  return { materials, purchases, suppliers, today };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, "production.manage");
  const body = await readJson<{
    material?: { id?: string; name: string; unit: string; note: string | null; is_active: boolean };
    purchase?: PurchaseDraft;
    id?: string;
  }>(request);
  if (body.intent === "save-material" && body.material) return saveMaterial(env, body.material);
  if (body.intent === "create-purchase" && body.purchase) return createPurchase(env, admin.id, body.purchase);
  if (body.intent === "delete-purchase" && body.id) return deletePurchase(env, body.id);
  return { ok: false, error: "unknown_intent" };
}

type MaterialForm = { id?: string; name: string; unit: string; note: string; is_active: boolean };
type PurchaseForm = {
  supplier_id: string;
  day: string;
  note: string;
  lines: Array<{ material_id: string; quantity: string; unit_cost: number }>;
};

/** Accepts "2,5" and "2.5"; anything else reads as 0. */
const num = (s: string) => Number(s.replace(",", ".")) || 0;
const cleanNum = (s: string) => s.replace(/[^\d.,]/g, "");

export default function Materials({ loaderData }: Route.ComponentProps) {
  const { materials, purchases, suppliers, today } = loaderData;
  const { t, money } = useAdmin();
  const [editing, setEditing] = useState<MaterialForm | null>(null);
  const [buying, setBuying] = useState<PurchaseForm | null>(null);
  const saveMat = useJsonAction({ onSuccess: () => setEditing(null) });
  const buy = useJsonAction({ onSuccess: () => setBuying(null) });
  const drop = useJsonAction();

  const activeMaterials = materials.filter((m) => m.is_active);
  const activeSuppliers = suppliers.filter((s) => s.is_active);
  const purchaseTotal = buying ? buying.lines.reduce((sum, l) => sum + Math.round(num(l.quantity) * l.unit_cost), 0) : 0;

  const openPurchase = () =>
    setBuying({
      supplier_id: activeSuppliers[0]?.id ?? "",
      day: today,
      note: "",
      lines: [{ material_id: activeMaterials[0]?.id ?? "", quantity: "", unit_cost: 0 }],
    });

  return (
    <>
      <PageHeader
        title={t("admin.nav.materials")}
        description={t("prod.materials.description")}
        actions={
          <>
            <Button variant="secondary" onClick={() => setEditing({ name: "", unit: "m", note: "", is_active: true })}>
              <Plus className="size-4" /> {t("prod.materials.new")}
            </Button>
            <Button onClick={openPurchase}>
              <ReceiptText className="size-4" /> {t("prod.purchases.new")}
            </Button>
          </>
        }
      />

      <div className="grid gap-6">
        <Card className="min-w-0 overflow-hidden">
          <CardHeader title={t("prod.materials.title")} />
          {materials.length === 0 ? (
            <EmptyState title={t("prod.materials.empty")} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-line bg-bg/60">
                  <tr>
                    <th className={th}>{t("admin.name")}</th>
                    <th className={th}>{t("prod.materials.unit")}</th>
                    <th className={cn(th, "text-end")}>{t("admin.stock")}</th>
                    <th className={cn(th, "text-end")}>{t("prod.materials.avgCost")}</th>
                    <th className={cn(th, "text-end")}>{t("prod.materials.value")}</th>
                    <th className={th}>{t("admin.status")}</th>
                    <th className="w-12" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {materials.map((m) => (
                    <tr key={m.id} className={cn(!m.is_active && "opacity-50")}>
                      <td className={td}>
                        <p className="font-semibold">{m.name}</p>
                        {m.note ? <p className="text-xs text-muted">{m.note}</p> : null}
                      </td>
                      <td className={td}>{m.unit}</td>
                      <td className={cn(td, "text-end tabular")} dir="ltr">
                        {formatNumber(m.stock, 3)}
                      </td>
                      <td className={cn(td, "text-end tabular")}>{money(m.avg_cost)}</td>
                      <td className={cn(td, "text-end font-semibold tabular")}>{money(Math.round(m.stock * m.avg_cost))}</td>
                      <td className={td}>
                        <Badge tone={m.is_active ? "green" : "gray"}>{m.is_active ? t("admin.active") : t("admin.hidden")}</Badge>
                      </td>
                      <td className="px-2">
                        <IconButton
                          label={t("common.edit")}
                          onClick={() => setEditing({ id: m.id, name: m.name, unit: m.unit, note: m.note ?? "", is_active: m.is_active })}
                        >
                          <Pencil className="size-4" />
                        </IconButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card className="min-w-0 overflow-hidden">
          <CardHeader title={t("prod.purchases.title")} description={t("prod.purchases.description")} />
          {purchases.length === 0 ? (
            <EmptyState title={t("prod.purchases.empty")} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-line bg-bg/60">
                  <tr>
                    <th className={th}>{t("prod.number")}</th>
                    <th className={th}>{t("admin.date")}</th>
                    <th className={th}>{t("prod.purchases.supplier")}</th>
                    <th className={cn(th, "text-end")}>{t("prod.purchases.total")}</th>
                    <th className="w-12" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {purchases.map((p) => (
                    <tr key={p.id}>
                      <td className={cn(td, "font-semibold tabular")}>#{p.number}</td>
                      <td className={cn(td, "tabular")} dir="ltr">
                        {p.day}
                      </td>
                      <td className={td}>{p.supplier_name ?? t("prod.purchases.noSupplier")}</td>
                      <td className={cn(td, "text-end font-semibold tabular")}>{money(p.total)}</td>
                      <td className="px-2">
                        <IconButton
                          label={t("common.delete")}
                          className="hover:text-red-600"
                          onClick={() => confirm(t("prod.purchases.confirmDelete")) && drop.submit({ intent: "delete-purchase", id: p.id })}
                        >
                          <Trash2 className="size-4" />
                        </IconButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      {/* material create / edit */}
      <Modal
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing?.id ? t("prod.materials.edit") : t("prod.materials.new")}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              loading={saveMat.busy}
              disabled={!editing?.name.trim()}
              onClick={() => editing && saveMat.submit({ intent: "save-material", material: editing })}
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
            <Field label={t("prod.materials.unit")} hint={t("prod.materials.unitHint")}>
              <Input value={editing.unit} onChange={(e) => setEditing({ ...editing, unit: e.target.value })} />
            </Field>
            <Field label={t("admin.note")}>
              <Input value={editing.note} onChange={(e) => setEditing({ ...editing, note: e.target.value })} />
            </Field>
            <Switch className="sm:col-span-2" checked={editing.is_active} onChange={(is_active) => setEditing({ ...editing, is_active })} label={t("admin.active")} description={t("prod.materials.activeHint")} />
          </div>
        ) : null}
      </Modal>

      {/* purchase */}
      <Modal
        open={!!buying}
        onClose={() => setBuying(null)}
        size="lg"
        title={t("prod.purchases.new")}
        footer={
          <>
            <p className="me-auto self-center text-sm font-semibold tabular">
              {t("prod.purchases.total")}: {money(purchaseTotal)}
            </p>
            <Button variant="secondary" onClick={() => setBuying(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              loading={buy.busy}
              disabled={!buying?.supplier_id || !buying.lines.length || buying.lines.some((l) => !l.material_id || num(l.quantity) <= 0)}
              onClick={() =>
                buying &&
                buy.submit({
                  intent: "create-purchase",
                  purchase: {
                    supplier_id: buying.supplier_id,
                    day: buying.day,
                    note: buying.note.trim() || null,
                    lines: buying.lines.map((l) => ({ material_id: l.material_id, quantity: num(l.quantity), unit_cost: l.unit_cost })),
                  },
                })
              }
            >
              {t("common.save")}
            </Button>
          </>
        }
      >
        {buying ? (
          <div className="grid gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t("prod.purchases.supplier")}>
                <Select value={buying.supplier_id} onChange={(e) => setBuying({ ...buying, supplier_id: e.target.value })}>
                  <option value="">{t("prod.purchases.pickSupplier")}</option>
                  {activeSuppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t("admin.date")}>
                <Input type="date" dir="ltr" value={buying.day} onChange={(e) => setBuying({ ...buying, day: e.target.value })} />
              </Field>
            </div>

            <div className="grid gap-2">
              <p className="text-sm font-medium">{t("prod.purchases.lines")}</p>
              {buying.lines.map((l, i) => {
                const material = materials.find((m) => m.id === l.material_id);
                return (
                  <div key={i} className="grid min-w-0 grid-cols-[minmax(0,1fr)_5.5rem] gap-2 rounded-lg border border-line p-2 sm:grid-cols-[minmax(0,1.4fr)_6rem_8rem_auto]">
                    <Select
                      className="col-span-2 sm:col-span-1"
                      value={l.material_id}
                      onChange={(e) => setBuying({ ...buying, lines: buying.lines.map((x, k) => (k === i ? { ...x, material_id: e.target.value } : x)) })}
                    >
                      <option value="">{t("prod.purchases.pickMaterial")}</option>
                      {activeMaterials.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} ({m.unit})
                        </option>
                      ))}
                    </Select>
                    <div className="relative">
                      <Input
                        inputMode="decimal"
                        dir="ltr"
                        placeholder={t("prod.purchases.quantity")}
                        aria-label={t("prod.purchases.quantity")}
                        value={l.quantity}
                        onChange={(e) =>
                          setBuying({ ...buying, lines: buying.lines.map((x, k) => (k === i ? { ...x, quantity: cleanNum(e.target.value) } : x)) })
                        }
                        className="text-center tabular"
                      />
                      {material ? <span className="pointer-events-none absolute top-1/2 -translate-y-1/2 text-xs text-muted [inset-inline-end:0.5rem]">{material.unit}</span> : null}
                    </div>
                    <MoneyInput
                      value={l.unit_cost}
                      placeholder={t("prod.purchases.unitCost")}
                      onChange={(v) => setBuying({ ...buying, lines: buying.lines.map((x, k) => (k === i ? { ...x, unit_cost: v ?? 0 } : x)) })}
                    />
                    <div className="flex items-center justify-end gap-1">
                      <span className="hidden text-sm font-semibold tabular sm:inline">{money(Math.round(num(l.quantity) * l.unit_cost))}</span>
                      <IconButton
                        label={t("common.remove")}
                        disabled={buying.lines.length === 1}
                        className="hover:text-red-600"
                        onClick={() => setBuying({ ...buying, lines: buying.lines.filter((_, k) => k !== i) })}
                      >
                        <Trash2 className="size-4" />
                      </IconButton>
                    </div>
                  </div>
                );
              })}
              <Button
                variant="secondary"
                size="sm"
                className="justify-self-start"
                onClick={() => setBuying({ ...buying, lines: [...buying.lines, { material_id: "", quantity: "", unit_cost: 0 }] })}
              >
                <Plus className="size-3.5" /> {t("prod.purchases.addLine")}
              </Button>
            </div>

            <Field label={t("admin.note")}>
              <Input value={buying.note} onChange={(e) => setBuying({ ...buying, note: e.target.value })} />
            </Field>
          </div>
        ) : null}
      </Modal>
    </>
  );
}
