import { Copy, MessageCircle, Pencil, Phone } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { MoneyInput, PageHeader } from "~/components/admin/kit";
import { Badge, Button, Card, CardHeader, Field, Input, Modal, Select, Textarea, toast } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { parseLocalized, pick } from "~/lib/i18n";
import { getSettings } from "~/lib/server/settings.server";
import { requireAdmin } from "~/lib/server/auth.server";
import { all, envOf, first, now } from "~/lib/server/db.server";
import { addOrderNote, isStatus, setOrderStatus } from "~/lib/server/orders.server";
import { ORDER_STATUSES, STATUS_TONE, type OrderStatus } from "~/lib/types";
import { normalizePhone, waNumber } from "~/lib/utils";
import type { Route } from "./+types/order";

type OrderRow = {
  id: string;
  number: number;
  status: OrderStatus;
  customer_name: string;
  customer_phone: string;
  phone_normalized: string;
  region_id: string | null;
  region_name: string;
  commune: string | null;
  address: string | null;
  shipping_type: "home" | "desk";
  subtotal: number;
  shipping_price: number;
  discount: number;
  total: number;
  cost_total: number;
  customer_note: string | null;
  admin_note: string | null;
  locale: string;
  source: string;
  page_id: string | null;
  page_title: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  utm_content: string | null;
  referrer: string | null;
  ip: string | null;
  country: string | null;
  user_agent: string | null;
  created_at: number;
};

export async function loader({ params, request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request);
  const order = await first<OrderRow>(
    env.DB,
    "SELECT o.*, p.title AS page_title FROM orders o LEFT JOIN pages p ON p.id = o.page_id WHERE o.id = ?",
    params.id,
  );
  if (!order) throw new Response("Not found", { status: 404 });
  const [items, events, history, regions] = await Promise.all([
    all<{ id: string; product_id: string | null; name: string; variant_label: string | null; sku: string | null; unit_price: number; unit_cost: number; quantity: number; line_total: number }>(
      env.DB,
      "SELECT * FROM order_items WHERE order_id = ?",
      order.id,
    ),
    all<{ id: string; type: string; from_status: string | null; to_status: string | null; note: string | null; admin_name: string | null; created_at: number }>(
      env.DB,
      "SELECT e.*, a.name AS admin_name FROM order_events e LEFT JOIN admins a ON a.id = e.admin_id WHERE e.order_id = ? ORDER BY e.created_at DESC",
      order.id,
    ),
    all<{ id: string; number: number; status: OrderStatus; total: number; created_at: number }>(
      env.DB,
      "SELECT id, number, status, total, created_at FROM orders WHERE phone_normalized = ? AND id != ? ORDER BY created_at DESC LIMIT 20",
      order.phone_normalized,
      order.id,
    ),
    all<{ id: string; code: string | null; name: string; home_price: number; desk_price: number }>(
      env.DB,
      "SELECT id, code, name, home_price, desk_price FROM regions ORDER BY CAST(code AS INTEGER), sort_order",
    ),
  ]);
  return { order, items, events, history, regions: regions.map((r) => ({ ...r, name: parseLocalized(r.name) })) };
}

export async function action({ params, request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  const admin = await requireAdmin(env, request);
  const body = await readJson<Record<string, string | number | null>>(request);
  const id = params.id;

  if (body.intent === "status") {
    if (!isStatus(body.status)) return { ok: false, error: "invalid" };
    await setOrderStatus(env, [id], body.status, admin.id, typeof body.note === "string" ? body.note : undefined);
    return { ok: true };
  }
  if (body.intent === "note") {
    const note = String(body.note ?? "").trim();
    if (!note) return { ok: false, error: "empty" };
    await addOrderNote(env, id, note, admin.id);
    return { ok: true };
  }
  if (body.intent === "edit") {
    const order = await first<{ subtotal: number }>(env.DB, "SELECT subtotal FROM orders WHERE id = ?", id);
    if (!order) return { ok: false, error: "not_found" };
    const region = body.region_id
      ? await first<{ id: string; name: string }>(env.DB, "SELECT id, name FROM regions WHERE id = ?", String(body.region_id))
      : null;
    const shippingType = body.shipping_type === "desk" ? "desk" : "home";
    const shippingPrice = Math.max(0, Math.round(Number(body.shipping_price) || 0));
    const discount = Math.max(0, Math.round(Number(body.discount) || 0));
    const phone = String(body.customer_phone ?? "").trim();
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE orders SET customer_name = ?, customer_phone = ?, phone_normalized = ?, region_id = COALESCE(?, region_id),
           region_name = COALESCE(?, region_name), commune = ?, address = ?, shipping_type = ?, shipping_price = ?, discount = ?,
           total = subtotal - ? + ?, admin_note = ?, updated_at = ? WHERE id = ?`,
      ).bind(
        String(body.customer_name ?? "").trim(),
        phone,
        normalizePhone(phone),
        region?.id ?? null,
        region ? pick(parseLocalized(region.name), (await getSettings(env)).defaultLocale) : null,
        String(body.commune ?? "") || null,
        String(body.address ?? "") || null,
        shippingType,
        shippingPrice,
        discount,
        discount,
        shippingPrice,
        String(body.admin_note ?? "") || null,
        now(),
        id,
      ),
      env.DB.prepare("INSERT INTO order_events (id, order_id, type, admin_id, created_at) VALUES (?, ?, 'edit', ?, ?)").bind(
        crypto.randomUUID(),
        id,
        admin.id,
        now(),
      ),
    ]);
    return { ok: true };
  }
  return { ok: false, error: "unknown_intent" };
}

export default function OrderDetail({ loaderData }: Route.ComponentProps) {
  const { order, items, events, history, regions } = loaderData;
  const { t, money, date, tr } = useAdmin();
  const act = useJsonAction();
  const [note, setNote] = useState("");
  const [statusNote, setStatusNote] = useState("");
  const [editing, setEditing] = useState(false);

  const profit = order.status === "cancelled" ? 0 : order.subtotal - order.discount - order.cost_total;
  const customerWa = waNumber(order.customer_phone);
  const waText = encodeURIComponent(
    t("admin.order.waTemplate", { name: order.customer_name, number: order.number, total: money(order.total) }),
  );
  const stats = {
    delivered: history.filter((h) => h.status === "delivered").length,
    returned: history.filter((h) => h.status === "returned").length,
    cancelled: history.filter((h) => h.status === "cancelled").length,
  };

  const copyShipping = () => {
    const text = [
      order.customer_name,
      order.customer_phone,
      `${order.region_name}${order.commune ? ` - ${order.commune}` : ""}`,
      order.address ?? "",
      t(order.shipping_type === "home" ? "order.home" : "order.desk"),
      items.map((i) => `${i.quantity}x ${i.name}${i.variant_label ? ` (${i.variant_label})` : ""}`).join(", "),
      money(order.total),
    ]
      .filter(Boolean)
      .join("\n");
    navigator.clipboard.writeText(text).then(() => toast.success(t("admin.copied")));
  };

  return (
    <>
      <PageHeader
        back="/admin/orders"
        title={
          <span className="flex items-center gap-3">
            {t("admin.order.title", { number: order.number })}
            <Badge tone={STATUS_TONE[order.status]}>{t(`status.${order.status}`)}</Badge>
          </span>
        }
        description={date(order.created_at)}
        actions={
          <>
            <a href={`tel:${order.customer_phone}`} className="inline-flex h-10 items-center gap-2 rounded-lg border border-line bg-surface px-3 text-sm font-semibold hover:bg-bg">
              <Phone className="size-4" /> {t("admin.call")}
            </a>
            <a
              href={`https://wa.me/${customerWa}?text=${waText}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-[#25D366] px-3 text-sm font-semibold text-white hover:brightness-105"
            >
              <MessageCircle className="size-4" /> WhatsApp
            </a>
            <Button variant="secondary" onClick={copyShipping}>
              <Copy className="size-4" /> {t("admin.order.copyShipping")}
            </Button>
          </>
        }
      />

      <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
        <div className="grid content-start gap-5">
          {/* status */}
          <Card>
            <CardHeader title={t("admin.status")} />
            <div className="grid gap-3 p-5">
              <div className="flex flex-wrap gap-2">
                {ORDER_STATUSES.map((s) => (
                  <Button
                    key={s}
                    size="sm"
                    variant={s === order.status ? "primary" : "secondary"}
                    disabled={act.busy || s === order.status}
                    onClick={() => {
                      act.submit({ intent: "status", status: s, note: statusNote });
                      setStatusNote("");
                    }}
                  >
                    {t(`status.${s}`)}
                  </Button>
                ))}
              </div>
              <Input value={statusNote} onChange={(e) => setStatusNote(e.target.value)} placeholder={t("admin.order.statusNote")} />
            </div>
          </Card>

          {/* items */}
          <Card>
            <CardHeader title={t("admin.items")} />
            <ul className="divide-y divide-line">
              {items.map((i) => (
                <li key={i.id} className="flex items-start justify-between gap-4 px-5 py-3 text-sm">
                  <div className="min-w-0">
                    {i.product_id ? (
                      <Link to={`/admin/products/${i.product_id}`} className="font-semibold hover:underline">
                        {i.name}
                      </Link>
                    ) : (
                      <span className="font-semibold">{i.name}</span>
                    )}
                    {i.variant_label ? <p className="text-xs text-muted">{i.variant_label}</p> : null}
                    {i.sku ? (
                      <button
                        onClick={() => navigator.clipboard.writeText(i.sku!).then(() => toast.success(t("admin.copied")))}
                        className="mt-1 inline-flex items-center gap-1 rounded bg-bg px-1.5 py-0.5 font-mono text-[11px] text-muted hover:text-fg"
                        dir="ltr"
                      >
                        {i.sku} <Copy className="size-3" />
                      </button>
                    ) : null}
                  </div>
                  <div className="text-end whitespace-nowrap tabular">
                    <p>
                      {i.quantity} × {money(i.unit_price)}
                    </p>
                    <p className="font-semibold">{money(i.line_total)}</p>
                  </div>
                </li>
              ))}
            </ul>
            <dl className="grid gap-1.5 border-t border-line px-5 py-4 text-sm">
              <Row label={t("order.subtotal")} value={money(order.subtotal)} />
              {order.discount ? <Row label={t("admin.discount")} value={`- ${money(order.discount)}`} /> : null}
              <Row label={`${t("order.shipping")} · ${t(order.shipping_type === "home" ? "order.home" : "order.desk")}`} value={money(order.shipping_price)} />
              <Row label={t("order.total")} value={money(order.total)} strong />
              <Row label={t("admin.productCost")} value={money(order.cost_total)} muted />
              <Row label={t("admin.grossProfit")} value={money(profit)} muted />
            </dl>
          </Card>

          {/* timeline */}
          <Card>
            <CardHeader title={t("admin.order.timeline")} />
            <div className="p-5">
              <div className="mb-4 flex gap-2">
                <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("admin.order.addNote")} />
                <Button
                  variant="secondary"
                  disabled={!note.trim() || act.busy}
                  onClick={() => {
                    act.submit({ intent: "note", note });
                    setNote("");
                  }}
                >
                  {t("common.add")}
                </Button>
              </div>
              <ol className="relative grid gap-4 border-s border-line ps-5">
                {events.map((e) => (
                  <li key={e.id} className="relative text-sm">
                    <span className="absolute top-1.5 size-2.5 rounded-full bg-line ring-4 ring-surface [inset-inline-start:-1.6rem]" />
                    <p>
                      {e.type === "status" && e.to_status ? (
                        <>
                          {t("admin.order.movedTo")} <Badge tone={STATUS_TONE[e.to_status as OrderStatus]}>{t(`status.${e.to_status as OrderStatus}`)}</Badge>
                        </>
                      ) : e.type === "created" ? (
                        t("admin.order.created")
                      ) : e.type === "edit" ? (
                        t("admin.order.edited")
                      ) : null}
                    </p>
                    {e.note ? <p className="mt-1 rounded-lg bg-bg px-3 py-2 whitespace-pre-line">{e.note}</p> : null}
                    <p className="mt-1 text-xs text-muted">
                      {date(e.created_at)}
                      {e.admin_name ? ` · ${e.admin_name}` : ""}
                    </p>
                  </li>
                ))}
              </ol>
            </div>
          </Card>
        </div>

        <div className="grid content-start gap-5">
          <Card>
            <CardHeader
              title={t("admin.customer")}
              actions={
                <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
                  <Pencil className="size-3.5" /> {t("common.edit")}
                </Button>
              }
            />
            <dl className="grid gap-3 p-5 text-sm">
              <Info label={t("order.name")} value={order.customer_name} />
              <Info label={t("order.phone")} value={<span dir="ltr">{order.customer_phone}</span>} />
              <Info label={t("order.region")} value={order.region_name} />
              <Info label={t("order.commune")} value={order.commune} />
              <Info label={t("order.address")} value={order.address} />
              <Info label={t("order.note")} value={order.customer_note} />
              <Info label={t("admin.adminNote")} value={order.admin_note} />
            </dl>
          </Card>

          <Card>
            <CardHeader title={t("admin.order.history")} description={t("admin.order.historyHint")} />
            <div className="p-5">
              {history.length === 0 ? (
                <p className="text-sm text-muted">{t("admin.order.firstOrder")}</p>
              ) : (
                <>
                  <div className="mb-3 flex flex-wrap gap-1.5">
                    <Badge tone="green">{t("admin.flag.deliveredCount", { count: stats.delivered })}</Badge>
                    <Badge tone="red">{t("admin.flag.returnedCount", { count: stats.returned })}</Badge>
                    <Badge tone="gray">{t("admin.flag.cancelledCount", { count: stats.cancelled })}</Badge>
                  </div>
                  <ul className="grid gap-2 text-sm">
                    {history.map((h) => (
                      <li key={h.id} className="flex items-center justify-between gap-2">
                        <Link to={`/admin/orders/${h.id}`} className="font-semibold text-[var(--accent)] hover:underline">
                          #{h.number}
                        </Link>
                        <span className="text-xs text-muted">{date(h.created_at, false)}</span>
                        <Badge tone={STATUS_TONE[h.status]}>{t(`status.${h.status}`)}</Badge>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader title={t("admin.order.attribution")} />
            <dl className="grid gap-3 p-5 text-sm">
              <Info
                label={t("admin.source")}
                value={
                  order.page_id ? (
                    <Link to={`/admin/pages/${order.page_id}`} className="text-[var(--accent)] hover:underline">
                      {order.page_title}
                    </Link>
                  ) : (
                    t(`admin.source.${order.source as "store"}`)
                  )
                }
              />
              <Info label="UTM" value={[order.utm_source, order.utm_medium, order.utm_campaign, order.utm_content].filter(Boolean).join(" / ") || null} />
              <Info label={t("admin.referrer")} value={order.referrer} />
              <Info label={t("admin.language")} value={order.locale} />
              <Info label="IP" value={order.ip ? `${order.ip}${order.country ? ` (${order.country})` : ""}` : null} />
              <Info label={t("admin.device")} value={order.user_agent ? <span className="text-xs break-all">{order.user_agent}</span> : null} />
            </dl>
          </Card>
        </div>
      </div>

      <EditCustomer open={editing} onClose={() => setEditing(false)} order={order} regions={regions} tr={tr} onSave={(data) => {
        act.submit({ intent: "edit", ...data });
        setEditing(false);
      }} />
    </>
  );
}

function Row({ label, value, strong, muted }: { label: string; value: string; strong?: boolean; muted?: boolean }) {
  return (
    <div className={`flex justify-between ${strong ? "pt-1 text-base font-bold" : ""} ${muted ? "text-xs text-muted" : ""}`}>
      <dt className={strong ? "" : "text-muted"}>{label}</dt>
      <dd className="tabular">{value}</dd>
    </div>
  );
}

function Info({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[110px_1fr] gap-2">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 font-medium break-words">{value || <span className="text-muted">—</span>}</dd>
    </div>
  );
}

function EditCustomer({
  open,
  onClose,
  order,
  regions,
  tr,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  order: OrderRow;
  regions: Array<{ id: string; code: string | null; name: Record<string, string>; home_price: number; desk_price: number }>;
  tr: (v: Record<string, string>) => string;
  onSave: (d: Record<string, unknown>) => void;
}) {
  const { t } = useAdmin();
  const [f, setF] = useState({
    customer_name: order.customer_name,
    customer_phone: order.customer_phone,
    region_id: order.region_id ?? "",
    commune: order.commune ?? "",
    address: order.address ?? "",
    shipping_type: order.shipping_type,
    shipping_price: order.shipping_price,
    discount: order.discount,
    admin_note: order.admin_note ?? "",
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("common.edit")}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button onClick={() => onSave(f)}>{t("common.save")}</Button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("order.name")}>
          <Input value={f.customer_name} onChange={(e) => setF({ ...f, customer_name: e.target.value })} />
        </Field>
        <Field label={t("order.phone")}>
          <Input dir="ltr" value={f.customer_phone} onChange={(e) => setF({ ...f, customer_phone: e.target.value })} />
        </Field>
        <Field label={t("order.region")}>
          <Select value={f.region_id} onChange={(e) => setF({ ...f, region_id: e.target.value })}>
            {regions.map((r) => (
              <option key={r.id} value={r.id}>
                {r.code ? `${r.code} - ` : ""}
                {tr(r.name)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("order.commune")}>
          <Input value={f.commune} onChange={(e) => setF({ ...f, commune: e.target.value })} />
        </Field>
        <Field label={t("order.address")} className="sm:col-span-2">
          <Input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />
        </Field>
        <Field label={t("order.delivery")}>
          <Select value={f.shipping_type} onChange={(e) => setF({ ...f, shipping_type: e.target.value as "home" | "desk" })}>
            <option value="home">{t("order.home")}</option>
            <option value="desk">{t("order.desk")}</option>
          </Select>
        </Field>
        <Field label={t("order.shipping")}>
          <MoneyInput value={f.shipping_price} onChange={(v) => setF({ ...f, shipping_price: v ?? 0 })} />
        </Field>
        <Field label={t("admin.discount")}>
          <MoneyInput value={f.discount} onChange={(v) => setF({ ...f, discount: v ?? 0 })} />
        </Field>
        <Field label={t("admin.adminNote")} className="sm:col-span-2">
          <Textarea value={f.admin_note} onChange={(e) => setF({ ...f, admin_note: e.target.value })} />
        </Field>
      </div>
    </Modal>
  );
}
