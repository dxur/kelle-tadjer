import { ArrowRight, Plus, Trash2, PackageCheck } from "lucide-react";
import { useState } from "react";
import { MoneyInput, PageHeader, td, th } from "~/components/admin/kit";
import { Badge, Button, Card, CardHeader, Field, IconButton, Input, Modal, Select, Textarea } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { formatNumber } from "~/lib/money";
import { requireAdmin } from "~/lib/server/auth.server";
import { envOf, notFound } from "~/lib/server/db.server";
import {
  cancelBatch,
  getBatch,
  listMaterials,
  listSuppliers,
  outputChoices,
  receiveBatch,
  saveBatchDraft,
  sendBatch,
  storeToday,
  type BatchDraft,
  type BatchOutput,
  type BatchMaterial,
  type BatchStatus,
  type Batch,
  type ReceiveInput,
} from "~/lib/server/production.server";
import { cn } from "~/lib/utils";
import type { Route } from "./+types/production-batch";

export async function loader({ request, context, params }: Route.LoaderArgs) {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, "production.manage");
  const [data, suppliers, materials, choices, today] = await Promise.all([
    getBatch(env, params.id),
    listSuppliers(env),
    listMaterials(env),
    outputChoices(env, admin.locale),
    storeToday(env),
  ]);
  if (!data) notFound();
  return {
    batch: data.batch,
    lines: data.materials,
    outputs: data.outputs,
    materials,
    workshops: suppliers.filter((s) => s.is_active),
    choices,
    today,
  };
}

export async function action({ request, context, params }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, "production.manage");
  const id = params.id;
  const body = await readJson<{
    draft?: Omit<BatchDraft, "id">;
    received_day?: string;
    outputs?: ReceiveInput["outputs"];
  }>(request);
  if (body.intent === "save" && body.draft) return saveBatchDraft(env, admin.id, { ...body.draft, id });
  if (body.intent === "send") {
    // sending uses what is on screen: save the draft first, then send it
    if (body.draft) {
      const saved = await saveBatchDraft(env, admin.id, { ...body.draft, id });
      if (!saved.ok) return saved;
    }
    return sendBatch(env, admin.id, id);
  }
  if (body.intent === "receive") return receiveBatch(env, admin.id, { id, received_day: body.received_day, outputs: body.outputs ?? [] });
  if (body.intent === "cancel") return cancelBatch(env, id);
  return { ok: false, error: "unknown_intent" };
}

type Data = Route.ComponentProps["loaderData"];
type DraftForm = {
  workshop_id: string;
  labor: number;
  extra: number;
  due_day: string;
  note: string;
  lines: Array<{ material_id: string; quantity: string }>;
  outputs: Array<{ key: string; planned: string }>;
};
type ReceiveForm = {
  received_day: string;
  rows: Array<{ id: string; label: string; planned: number; received: string; defective: string }>;
};

const TONE: Record<BatchStatus, string> = { draft: "gray", in_progress: "amber", received: "green", cancelled: "red" };
/** Accepts "2,5" and "2.5"; anything else reads as 0. */
const num = (s: string) => Number(s.replace(",", ".")) || 0;
const whole = (s: string) => Math.max(0, Math.round(num(s)));
const cleanNum = (s: string) => s.replace(/[^\d.,]/g, "");
const keyOf = (product_id: string | null, variant_id: string | null) => `${product_id ?? ""}|${variant_id ?? ""}`;

function initialDraft(batch: Batch, lines: BatchMaterial[], outputs: BatchOutput[]): DraftForm {
  return {
    workshop_id: batch.workshop_id ?? "",
    labor: batch.labor_cost_per_piece,
    extra: batch.extra_cost,
    due_day: batch.due_day ?? "",
    note: batch.note ?? "",
    lines: lines.filter((l) => l.material_id).map((l) => ({ material_id: l.material_id!, quantity: String(l.quantity) })),
    outputs: outputs.filter((o) => o.product_id).map((o) => ({ key: keyOf(o.product_id, o.variant_id), planned: String(o.planned) })),
  };
}

export default function ProductionBatch({ loaderData }: Route.ComponentProps) {
  return <BatchView key={`${loaderData.batch.id}:${loaderData.batch.status}`} data={loaderData} />;
}

function BatchView({ data }: { data: Data }) {
  const { batch, lines, outputs, materials, workshops, choices, today } = data;
  const { t, money } = useAdmin();
  const editable = batch.status === "draft";
  const [form, setForm] = useState(() => initialDraft(batch, lines, outputs));
  const [receiving, setReceiving] = useState<ReceiveForm | null>(null);
  const save = useJsonAction();
  const send = useJsonAction();
  const receive = useJsonAction({ onSuccess: () => setReceiving(null) });
  const cancel = useJsonAction();
  const busy = save.busy || send.busy || receive.busy || cancel.busy;

  const materialById = new Map(materials.map((m) => [m.id, m]));
  const choiceByKey = new Map(choices.map((c) => [c.key, c]));
  const label = (s: BatchStatus) => t(`prod.status.${s}` as const);

  // ── draft payload and checks
  const draftPayload = (): Omit<BatchDraft, "id"> => ({
    workshop_id: form.workshop_id || null,
    labor_cost_per_piece: whole(String(form.labor)),
    extra_cost: whole(String(form.extra)),
    due_day: form.due_day || null,
    note: form.note.trim() || null,
    materials: form.lines.filter((l) => l.material_id).map((l) => ({ material_id: l.material_id, quantity: num(l.quantity) })),
    outputs: form.outputs
      .filter((o) => o.key)
      .map((o) => {
        const [product_id, variant_id] = o.key.split("|");
        return { product_id, variant_id: variant_id || null, planned: whole(o.planned) };
      }),
  });
  const plannedTotal = form.outputs.reduce((s, o) => s + whole(o.planned), 0);
  const draftValid =
    form.lines.every((l) => l.material_id && num(l.quantity) > 0) && form.outputs.every((o) => o.key) && new Set(form.outputs.map((o) => o.key)).size === form.outputs.length;
  const sendable = draftValid && plannedTotal > 0 && form.lines.length > 0 && form.lines.every((l) => {
    const m = materialById.get(l.material_id);
    return m && num(l.quantity) <= m.stock + 0.0005;
  });

  // ── live estimate while editing a draft; server figures otherwise
  const est = (() => {
    if (!editable) return batch.cost;
    const materialsCost = form.lines.reduce((s, l) => s + Math.round(num(l.quantity) * (materialById.get(l.material_id)?.avg_cost ?? 0)), 0);
    const labor = whole(String(form.labor)) * plannedTotal;
    const total = materialsCost + labor + whole(String(form.extra));
    return {
      pieces: plannedTotal,
      good: plannedTotal,
      materials: materialsCost,
      labor,
      extra: whole(String(form.extra)),
      total,
      unit: plannedTotal > 0 ? Math.round(total / plannedTotal) : null,
      estimated: true,
    };
  })();

  // ── receive preview
  const rows = receiving?.rows ?? [];
  const good = rows.reduce((s, r) => s + whole(r.received), 0);
  const pieces = rows.reduce((s, r) => s + whole(r.received) + whole(r.defective), 0);
  const receiveTotal = batch.material_cost + batch.labor_cost_per_piece * pieces + batch.extra_cost;
  const receiveUnit = good > 0 ? Math.round(receiveTotal / good) : null;

  const setLine = (i: number, patch: Partial<DraftForm["lines"][number]>) =>
    setForm((f) => ({ ...f, lines: f.lines.map((l, k) => (k === i ? { ...l, ...patch } : l)) }));
  const setOutput = (i: number, patch: Partial<DraftForm["outputs"][number]>) =>
    setForm((f) => ({ ...f, outputs: f.outputs.map((o, k) => (k === i ? { ...o, ...patch } : o)) }));

  const sendAction = () => {
    if (!sendable) return;
    send.submit({ intent: "send", draft: draftPayload() });
  };

  return (
    <>
      <PageHeader
        back="/admin/production"
        title={
          <span className="flex flex-wrap items-center gap-3">
            <span className="tabular">#{batch.number}</span>
            <Badge tone={TONE[batch.status]}>{label(batch.status)}</Badge>
          </span>
        }
        description={batch.workshop_name ? `${t("prod.batch.workshop")}: ${batch.workshop_name}` : t("prod.batch.noWorkshop")}
        actions={
          <>
            {editable ? (
              <>
                <Button variant="secondary" loading={save.busy} disabled={busy || !draftValid} onClick={() => save.submit({ intent: "save", draft: draftPayload() })}>
                  {t("prod.batch.save")}
                </Button>
                <Button loading={send.busy} disabled={busy || !sendable} onClick={sendAction}>
                  <ArrowRight className="size-4 rtl:rotate-180" /> {t("prod.batch.send")}
                </Button>
              </>
            ) : null}
            {batch.status === "in_progress" ? (
              <Button
                disabled={busy}
                onClick={() =>
                  setReceiving({
                    received_day: today,
                    rows: outputs.map((o) => ({ id: o.id, label: o.label, planned: o.planned, received: String(o.planned), defective: "0" })),
                  })
                }
              >
                <PackageCheck className="size-4" /> {t("prod.batch.receive")}
              </Button>
            ) : null}
            {editable || batch.status === "in_progress" ? (
              <Button
                variant="secondary"
                loading={cancel.busy}
                disabled={busy}
                className="hover:text-red-600"
                onClick={() => confirm(t("prod.batch.confirmCancel")) && cancel.submit({ intent: "cancel" })}
              >
                {t("prod.batch.cancel")}
              </Button>
            ) : null}
          </>
        }
      />

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="grid min-w-0 gap-6 lg:col-span-2">
          {/* details */}
          <Card className="min-w-0">
            <CardHeader title={t("prod.batch.details")} />
            <div className="grid gap-4 p-5 sm:grid-cols-2">
              {editable ? (
                <>
                  <Field label={t("prod.batch.workshop")}>
                    <Select value={form.workshop_id} onChange={(e) => setForm({ ...form, workshop_id: e.target.value })}>
                      <option value="">{t("prod.batch.noWorkshop")}</option>
                      {workshops.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={t("prod.batch.dueDay")}>
                    <Input type="date" dir="ltr" value={form.due_day} onChange={(e) => setForm({ ...form, due_day: e.target.value })} />
                  </Field>
                  <Field label={t("prod.batch.laborPerPiece")} hint={t("prod.batch.laborHint")}>
                    <MoneyInput value={form.labor} onChange={(v) => setForm({ ...form, labor: v ?? 0 })} />
                  </Field>
                  <Field label={t("prod.batch.extraCost")} hint={t("prod.batch.extraHint")}>
                    <MoneyInput value={form.extra} onChange={(v) => setForm({ ...form, extra: v ?? 0 })} />
                  </Field>
                  <Field label={t("admin.note")} className="sm:col-span-2">
                    <Textarea rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
                  </Field>
                </>
              ) : (
                <dl className="grid gap-3 text-sm sm:col-span-2 sm:grid-cols-2">
                  <Info label={t("prod.batch.workshop")} value={batch.workshop_name ?? t("prod.batch.noWorkshop")} />
                  <Info label={t("prod.batch.dueDay")} value={batch.due_day ?? "—"} ltr />
                  <Info label={t("prod.batch.sentOn")} value={batch.sent_day ?? "—"} ltr />
                  <Info label={t("prod.batch.receivedOn")} value={batch.received_day ?? "—"} ltr />
                  <Info label={t("prod.batch.laborPerPiece")} value={money(batch.labor_cost_per_piece)} ltr />
                  <Info label={t("prod.batch.extraCost")} value={money(batch.extra_cost)} ltr />
                  {batch.note ? <Info label={t("admin.note")} value={batch.note} className="sm:col-span-2" /> : null}
                </dl>
              )}
            </div>
          </Card>

          {/* materials sent to the workshop */}
          <Card className="min-w-0 overflow-hidden">
            <CardHeader title={t("prod.batch.materials")} description={editable ? t("prod.batch.materialsHint") : undefined} />
            {editable ? (
              <div className="grid gap-2 p-4">
                {form.lines.length === 0 ? <p className="text-sm text-muted">{t("prod.batch.noMaterials")}</p> : null}
                {form.lines.map((l, i) => {
                  const m = materialById.get(l.material_id);
                  const short = !!m && num(l.quantity) > m.stock + 0.0005;
                  return (
                    <div key={i} className="grid min-w-0 grid-cols-[minmax(0,1fr)_6rem_auto] items-center gap-2">
                      <Select value={l.material_id} onChange={(e) => setLine(i, { material_id: e.target.value })}>
                        <option value="">{t("prod.purchases.pickMaterial")}</option>
                        {materials
                          .filter((x) => x.is_active || x.id === l.material_id)
                          .map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.name} ({x.unit})
                            </option>
                          ))}
                      </Select>
                      <div>
                        <Input
                          inputMode="decimal"
                          dir="ltr"
                          aria-label={t("prod.purchases.quantity")}
                          value={l.quantity}
                          onChange={(e) => setLine(i, { quantity: cleanNum(e.target.value) })}
                          className={cn("text-center tabular", short && "border-red-400")}
                        />
                        {m ? (
                          <p className={cn("mt-1 text-[11px] tabular", short ? "font-semibold text-red-600" : "text-muted")}>
                            {short ? t("prod.batch.short") : t("prod.batch.inStock")}: <span dir="ltr">{formatNumber(m.stock, 3)}</span> {m.unit}
                          </p>
                        ) : null}
                      </div>
                      <IconButton label={t("common.remove")} className="hover:text-red-600" onClick={() => setForm({ ...form, lines: form.lines.filter((_, k) => k !== i) })}>
                        <Trash2 className="size-4" />
                      </IconButton>
                    </div>
                  );
                })}
                <Button variant="secondary" size="sm" className="justify-self-start" onClick={() => setForm({ ...form, lines: [...form.lines, { material_id: "", quantity: "" }] })}>
                  <Plus className="size-3.5" /> {t("prod.batch.addMaterial")}
                </Button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-line bg-bg/60">
                    <tr>
                      <th className={th}>{t("prod.purchases.material")}</th>
                      <th className={cn(th, "text-end")}>{t("prod.purchases.quantity")}</th>
                      <th className={cn(th, "text-end")}>{t("prod.purchases.unitCost")}</th>
                      <th className={cn(th, "text-end")}>{t("prod.purchases.lineTotal")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {lines.map((l) => (
                      <tr key={l.id}>
                        <td className={td}>{l.label}</td>
                        <td className={cn(td, "text-end tabular")} dir="ltr">
                          {formatNumber(l.quantity, 3)} {l.material_id ? materialById.get(l.material_id)?.unit ?? "" : ""}
                        </td>
                        <td className={cn(td, "text-end tabular")}>{money(l.unit_cost)}</td>
                        <td className={cn(td, "text-end font-semibold tabular")}>{money(Math.round(l.quantity * l.unit_cost))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          {/* outputs */}
          <Card className="min-w-0 overflow-hidden">
            <CardHeader title={t("prod.batch.outputs")} description={editable ? t("prod.batch.outputsHint") : undefined} />
            {editable ? (
              <div className="grid gap-2 p-4">
                {form.outputs.length === 0 ? <p className="text-sm text-muted">{t("prod.batch.noOutputs")}</p> : null}
                {form.outputs.map((o, i) => (
                  <div key={i} className="grid min-w-0 grid-cols-[minmax(0,1fr)_6rem_auto] items-center gap-2">
                    <Select value={o.key} onChange={(e) => setOutput(i, { key: e.target.value })}>
                      <option value="">{t("prod.batch.pickProduct")}</option>
                      {choices.map((c) => (
                        <option key={c.key} value={c.key}>
                          {c.label}
                        </option>
                      ))}
                    </Select>
                    <Input
                      inputMode="numeric"
                      dir="ltr"
                      aria-label={t("prod.batch.planned")}
                      value={o.planned}
                      onChange={(e) => setOutput(i, { planned: e.target.value.replace(/\D/g, "") })}
                      className="text-center tabular"
                    />
                    <IconButton label={t("common.remove")} className="hover:text-red-600" onClick={() => setForm({ ...form, outputs: form.outputs.filter((_, k) => k !== i) })}>
                      <Trash2 className="size-4" />
                    </IconButton>
                  </div>
                ))}
                <Button variant="secondary" size="sm" className="justify-self-start" onClick={() => setForm({ ...form, outputs: [...form.outputs, { key: "", planned: "" }] })}>
                  <Plus className="size-3.5" /> {t("prod.batch.addOutput")}
                </Button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-line bg-bg/60">
                    <tr>
                      <th className={th}>{t("prod.batch.product")}</th>
                      <th className={cn(th, "text-end")}>{t("prod.batch.planned")}</th>
                      <th className={cn(th, "text-end")}>{t("prod.receive.received")}</th>
                      <th className={cn(th, "text-end")}>{t("prod.receive.defective")}</th>
                      <th className={cn(th, "text-end")}>{t("prod.batch.unitCost")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {outputs.map((o) => (
                      <tr key={o.id}>
                        <td className={td}>{o.label}</td>
                        <td className={cn(td, "text-end tabular")}>{o.planned}</td>
                        <td className={cn(td, "text-end tabular")}>{batch.status === "received" ? o.received : "—"}</td>
                        <td className={cn(td, "text-end tabular")}>{batch.status === "received" ? o.defective : "—"}</td>
                        <td className={cn(td, "text-end tabular")}>{batch.status === "received" ? money(o.unit_cost) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {editable && !sendable && form.lines.length + form.outputs.length > 0 ? (
              <p className="border-t border-line px-4 py-3 text-xs text-muted">{t("prod.batch.sendHint")}</p>
            ) : null}
          </Card>
        </div>

        {/* cost breakdown */}
        <Card className="min-w-0 self-start">
          <CardHeader title={t("prod.cost.title")} description={est.estimated ? t("prod.cost.estimate") : t("prod.cost.actual")} />
          <dl className="grid gap-2.5 p-5 text-sm">
            <CostRow label={t("prod.cost.materials")} value={money(est.materials)} />
            <CostRow label={t("prod.cost.labor")} value={money(est.labor)} />
            <CostRow label={t("prod.cost.extra")} value={money(est.extra)} />
            <div className="my-1 border-t border-line" />
            <CostRow label={t("prod.cost.total")} value={money(est.total)} strong />
            <CostRow label={t("prod.cost.pieces")} value={formatNumber(est.pieces)} />
            <CostRow label={t("prod.cost.good")} value={formatNumber(est.good)} />
            <CostRow label={t("prod.cost.unit")} value={est.unit != null ? money(est.unit) : "—"} strong />
          </dl>
        </Card>
      </div>

      {/* receive */}
      <Modal
        open={!!receiving}
        onClose={() => setReceiving(null)}
        size="lg"
        title={t("prod.receive.title")}
        footer={
          <>
            <p className="me-auto self-center text-sm tabular">
              {t("prod.receive.unit")}: <span className="font-semibold">{receiveUnit != null ? money(receiveUnit) : "—"}</span>
            </p>
            <Button variant="secondary" onClick={() => setReceiving(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              loading={receive.busy}
              disabled={good <= 0}
              onClick={() =>
                receiving &&
                receive.submit({
                  intent: "receive",
                  received_day: receiving.received_day,
                  outputs: receiving.rows.map((r) => ({ id: r.id, received: whole(r.received), defective: whole(r.defective) })),
                })
              }
            >
              {t("prod.receive.submit")}
            </Button>
          </>
        }
      >
        {receiving ? (
          <div className="grid gap-4">
            <Field label={t("prod.receive.day")}>
              <Input type="date" dir="ltr" className="sm:max-w-xs" value={receiving.received_day} onChange={(e) => setReceiving({ ...receiving, received_day: e.target.value })} />
            </Field>
            <div className="overflow-x-auto rounded-lg border border-line">
              <table className="w-full text-sm">
                <thead className="border-b border-line bg-bg/60">
                  <tr>
                    <th className={th}>{t("prod.batch.product")}</th>
                    <th className={cn(th, "text-end")}>{t("prod.batch.planned")}</th>
                    <th className={cn(th, "w-28 text-end")}>{t("prod.receive.received")}</th>
                    <th className={cn(th, "w-28 text-end")}>{t("prod.receive.defective")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {receiving.rows.map((r, i) => (
                    <tr key={r.id}>
                      <td className={td}>{r.label}</td>
                      <td className={cn(td, "text-end tabular")}>{r.planned}</td>
                      <td className="px-2 py-2">
                        <Input
                          inputMode="numeric"
                          dir="ltr"
                          aria-label={t("prod.receive.received")}
                          value={r.received}
                          onChange={(e) => setReceiving({ ...receiving, rows: receiving.rows.map((x, k) => (k === i ? { ...x, received: e.target.value.replace(/\D/g, "") } : x)) })}
                          className="text-center tabular"
                        />
                      </td>
                      <td className="px-2 py-2">
                        <Input
                          inputMode="numeric"
                          dir="ltr"
                          aria-label={t("prod.receive.defective")}
                          value={r.defective}
                          onChange={(e) => setReceiving({ ...receiving, rows: receiving.rows.map((x, k) => (k === i ? { ...x, defective: e.target.value.replace(/\D/g, "") } : x)) })}
                          className="text-center tabular"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <dl className="grid gap-1.5 rounded-lg bg-bg p-3 text-sm sm:grid-cols-2">
              <CostRow label={t("prod.receive.good")} value={formatNumber(good)} />
              <CostRow label={t("prod.cost.pieces")} value={formatNumber(pieces)} />
              <CostRow label={t("prod.cost.total")} value={money(receiveTotal)} />
            </dl>
            {good <= 0 ? <p className="text-xs font-medium text-red-600">{t("prod.receive.nothing")}</p> : null}
          </div>
        ) : null}
      </Modal>
    </>
  );
}

function Info({ label, value, ltr, className }: { label: string; value: string; ltr?: boolean; className?: string }) {
  return (
    <div className={className}>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={cn("mt-0.5 font-medium", ltr && "tabular")} dir={ltr ? "ltr" : undefined}>
        {value}
      </dd>
    </div>
  );
}

function CostRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className={cn("text-muted", strong && "font-semibold text-fg")}>{label}</dt>
      <dd className={cn("tabular", strong && "text-base font-bold")}>{value}</dd>
    </div>
  );
}
