import { Copy, MessageCircle, Pencil, Phone, Truck } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { MoneyInput, PageHeader } from "~/components/admin/kit";
import { CourierPanel, StateBadge } from "~/components/admin/courier-panel";
import { newLine, OrderItemsEditor, priceLines, type EditorLine } from "~/components/admin/order-items-editor";
import { Badge, Button, Card, CardHeader, Field, Input, Modal, Select, Textarea, toast } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { parseLocalized, pick } from "~/lib/i18n";
import { getSettings } from "~/lib/server/settings.server";
import { requireAdmin } from "~/lib/server/auth.server";
import { all, envOf, first, now } from "~/lib/server/db.server";
import { addOrderNote, assignOrders, itemsLockReason, loadItemCatalog, OrderError, ownsOrder, setOrderStatus, updateOrderItems } from "~/lib/server/orders.server";
import { getOrderStatuses } from "~/lib/server/order-status.server";
import { orderShipments } from "~/lib/server/courier.server";
import { ORDER_STAGES, statusDef, statusLabel, type OrderStage } from "~/lib/order-status";
import { normalizePhone, waNumber } from "~/lib/utils";
import { allowedTargets, can, ORDERS_ACCESS } from "~/lib/permissions";
import type { Route } from "./+types/order";

type OrderRow = {
  id: string;
  number: number;
  status: OrderStage;
  status_key: string;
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
  creator_name: string | null;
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
  assigned_to: string | null;
  agent_name: string | null;
  courier_fee: number | null;
  return_fee: number | null;
};

export async function loader({ params, request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, ORDERS_ACCESS);
  const row = await first<OrderRow>(
    env.DB,
    `SELECT o.*, p.title AS page_title, ag.name AS agent_name, cr.name AS creator_name FROM orders o
     LEFT JOIN pages p ON p.id = o.page_id LEFT JOIN admins ag ON ag.id = o.assigned_to LEFT JOIN admins cr ON cr.id = o.created_by WHERE o.id = ?`,
    params.id,
  );
  if (!row || !ownsOrder(admin, row.assigned_to)) throw new Response("Not found", { status: 404 });
  // Costs and margins are finance data: agents without finance.view never receive them.
  const showCost = can(admin, "finance.view");
  const order = showCost ? row : { ...row, cost_total: 0, courier_fee: null, return_fee: null };
  const lock = can(admin, "orders.confirm") ? await itemsLockReason(env, order.id) : "forbidden";
  const [items, events, history, regions, agents, statuses, catalog, customer] = await Promise.all([
    all<{ id: string; product_id: string | null; variant_id: string | null; name: string; variant_label: string | null; sku: string | null; unit_price: number; unit_cost: number; quantity: number; line_total: number }>(
      env.DB,
      "SELECT * FROM order_items WHERE order_id = ?",
      order.id,
    ),
    all<{ id: string; type: string; from_status: string | null; to_status: string | null; note: string | null; admin_name: string | null; created_at: number }>(
      env.DB,
      "SELECT e.*, a.name AS admin_name FROM order_events e LEFT JOIN admins a ON a.id = e.admin_id WHERE e.order_id = ? ORDER BY e.created_at DESC",
      order.id,
    ),
    all<{ id: string; number: number; status: OrderStage; status_key: string; total: number; created_at: number }>(
      env.DB,
      "SELECT id, number, status, status_key, total, created_at FROM orders WHERE phone_normalized = ? AND id != ? ORDER BY created_at DESC LIMIT 20",
      order.phone_normalized,
      order.id,
    ),
    all<{ id: string; code: string | null; name: string; home_price: number; desk_price: number }>(
      env.DB,
      "SELECT id, code, name, home_price, desk_price FROM regions ORDER BY CAST(code AS INTEGER), sort_order",
    ),
    can(admin, "orders.assign") ? all<{ id: string; name: string }>(env.DB, "SELECT id, name FROM admins WHERE is_active = 1 ORDER BY name") : Promise.resolve([]),
    getOrderStatuses(env),
    lock === null ? loadItemCatalog(env, admin.locale) : Promise.resolve([]),
    // what the team wrote about this phone (Customers screen): shown to every agent, blocked first
    first<{ note: string | null; is_blocked: number }>(env.DB, "SELECT note, is_blocked FROM customers WHERE phone_normalized = ?", row.phone_normalized),
  ]);
  return {
    order,
    items: showCost ? items : items.map((i) => ({ ...i, unit_cost: 0 })),
    events,
    history,
    regions: regions.map((r) => ({ ...r, name: parseLocalized(r.name) })),
    agents,
    showCost,
    statuses,
    catalog,
    customer: customer ? { note: customer.note, blocked: customer.is_blocked === 1 } : null,
    canViewCustomer: can(admin, "orders.view_all"),
    /** null = items can be edited; otherwise why not */
    itemsLock: lock,
    shipments: await orderShipments(env, order.id),
  };
}

export async function action({ params, request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, ORDERS_ACCESS);
  const body = await readJson<Record<string, string | number | null>>(request);
  const id = params.id;
  const current = await first<{ assigned_to: string | null }>(env.DB, "SELECT assigned_to FROM orders WHERE id = ?", id);
  if (!current || !ownsOrder(admin, current.assigned_to)) return { ok: false, error: "not_found" };

  if (body.intent === "status") {
    if (typeof body.status !== "string") return { ok: false, error: "invalid" };
    try {
      const n = await setOrderStatus(env, [id], body.status, admin, typeof body.note === "string" ? body.note : undefined);
      return n ? { ok: true } : { ok: false, error: "forbidden" };
    } catch (e) {
      if (e instanceof OrderError) return { ok: false, error: e.code };
      throw e;
    }
  }
  if (body.intent === "items") {
    const raw = (body as unknown as { items?: unknown }).items;
    const list = Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
    try {
      await updateOrderItems(
        env,
        id,
        list.map((i) => ({
          productId: String(i.product_id ?? ""),
          variantId: i.variant_id ? String(i.variant_id) : null,
          quantity: Number(i.quantity),
          unitPrice: i.unit_price == null ? null : Number(i.unit_price),
        })),
        admin,
      );
      return { ok: true };
    } catch (e) {
      if (e instanceof OrderError) return { ok: false, error: e.code };
      throw e;
    }
  }
  if (body.intent === "assign") {
    if (!can(admin, "orders.assign")) return { ok: false, error: "forbidden" };
    await assignOrders(env, [id], body.agent ? String(body.agent) : null, admin.id);
    return { ok: true };
  }
  if (body.intent === "note") {
    const note = String(body.note ?? "").trim();
    if (!note) return { ok: false, error: "empty" };
    await addOrderNote(env, id, note, admin.id);
    return { ok: true };
  }
  if (body.intent === "edit") {
    if (!can(admin, "orders.confirm")) return { ok: false, error: "forbidden" };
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
  const { order, items, events, history, regions, agents, showCost, shipments, statuses, catalog, itemsLock, customer, canViewCustomer } = loaderData;
  const { t, money, date, tr, admin } = useAdmin();
  const targets = allowedTargets(admin, { stage: order.status, key: order.status_key }, statuses);
  const label = (key: string) => statusLabel(statusDef(statuses, key), key, t as (k: never) => string, tr);
  const tone = (key: string) => statusDef(statuses, key)?.tone ?? "gray";
  const parcel = shipments.find((s) => s.is_active && s.tracking);
  const [editingItems, setEditingItems] = useState(false);
  const [lines, setLines] = useState<EditorLine[]>([]);
  const startEditItems = () => {
    setLines(items.filter((i) => i.product_id).map((i) => newLine({ productId: i.product_id!, variantId: i.variant_id ?? "", quantity: i.quantity, unitPrice: i.unit_price })));
    setEditingItems(true);
  };
  const edited = priceLines(lines, catalog);
  // stock this order already holds: the editor gives it back before checking
  const held: Record<string, number> = {};
  for (const i of items) if (i.product_id) held[i.variant_id ?? `p:${i.product_id}`] = (held[i.variant_id ?? `p:${i.product_id}`] ?? 0) + i.quantity;
  const saveItems = useJsonAction({ onSuccess: () => setEditingItems(false) });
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
            <Badge tone={tone(order.status_key)}>{label(order.status_key)}</Badge>
            <span className="inline-flex items-center gap-1.5 text-sm font-medium text-muted">
              <Truck className="size-4" />
              {parcel ? <StateBadge state={parcel.state} /> : t("order.noParcelYet")}
            </span>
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
                {ORDER_STAGES.map((stage) => {
                  const opts = statuses.filter((x) => x.stage === stage && (x.key === order.status_key || targets.some((tg) => tg.key === x.key)));
                  return opts.length ? (
                    <div key={stage} className="flex flex-wrap items-center gap-1.5 rounded-lg border border-line px-2 py-1.5">
                      <span className="text-xs font-semibold text-muted">{t(`status.${stage}`)}</span>
                      {opts.map((x) => (
                        <Button
                          key={x.key}
                          size="sm"
                          variant={x.key === order.status_key ? "primary" : "secondary"}
                          disabled={act.busy || x.key === order.status_key}
                          onClick={() => {
                            act.submit({ intent: "status", status: x.key, note: statusNote });
                            setStatusNote("");
                          }}
                        >
                          {label(x.key)}
                        </Button>
                      ))}
                    </div>
                  ) : null;
                })}
              </div>
              <Input value={statusNote} onChange={(e) => setStatusNote(e.target.value)} placeholder={t("admin.order.statusNote")} />
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-muted">{t("admin.orders.agent")}:</span>
                {can(admin, "orders.assign") ? (
                  <Select
                    className="w-auto"
                    value={order.assigned_to ?? ""}
                    disabled={act.busy}
                    onChange={(e) => act.submit({ intent: "assign", agent: e.target.value || null })}
                  >
                    <option value="">{t("admin.orders.unassigned")}</option>
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <span className="font-medium">{order.agent_name ?? t("admin.orders.unassigned")}</span>
                )}
              </div>
            </div>
          </Card>

          {/* items */}
          <Card>
            <CardHeader
              title={t("admin.items")}
              actions={
                itemsLock === null && !editingItems ? (
                  <Button size="sm" variant="ghost" onClick={startEditItems}>
                    <Pencil className="size-3.5" /> {t("order.editItems")}
                  </Button>
                ) : null
              }
            />
            {itemsLock === "order_has_parcel" ? <p className="border-b border-line bg-amber-50 px-5 py-2 text-xs text-amber-800">{t("order.itemsLockedParcel")}</p> : null}
            {itemsLock === "order_not_editable" ? <p className="border-b border-line px-5 py-2 text-xs text-muted">{t("order.itemsLockedStage")}</p> : null}
            {editingItems ? (
              <>
                <OrderItemsEditor products={catalog} lines={lines} onChange={setLines} allowPrice extraStock={held} />
                <div className="flex items-center justify-between gap-2 border-t border-line px-5 py-3">
                  <span className="text-sm tabular">
                    {t("order.subtotal")}: <b>{money(edited.subtotal)}</b>
                  </span>
                  <div className="flex gap-2">
                    <Button variant="secondary" onClick={() => setEditingItems(false)}>
                      {t("common.cancel")}
                    </Button>
                    <Button
                      loading={saveItems.busy}
                      disabled={saveItems.busy || !edited.filled.length || edited.incomplete}
                      onClick={() =>
                        saveItems.submit({
                          intent: "items",
                          items: edited.filled.map((l) => ({ product_id: l.productId, variant_id: l.variantId || null, quantity: l.quantity, unit_price: l.unitPrice })),
                        })
                      }
                    >
                      {t("order.itemsSave")}
                    </Button>
                  </div>
                </div>
              </>
            ) : (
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
            )}
            <dl className="grid gap-1.5 border-t border-line px-5 py-4 text-sm">
              <Row label={t("order.subtotal")} value={money(order.subtotal)} />
              {order.discount ? <Row label={t("admin.discount")} value={`- ${money(order.discount)}`} /> : null}
              <Row label={`${t("order.shipping")} · ${t(order.shipping_type === "home" ? "order.home" : "order.desk")}`} value={money(order.shipping_price)} />
              <Row label={t("order.total")} value={money(order.total)} strong />
              {showCost ? (
                <>
                  <Row label={t("admin.productCost")} value={money(order.cost_total)} muted />
                  <Row label={t("admin.grossProfit")} value={money(profit)} muted />
                </>
              ) : null}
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
                          {t("admin.order.movedTo")} <Badge tone={tone(e.to_status)}>{label(e.to_status)}</Badge>
                        </>
                      ) : e.type === "created" ? (
                        t("admin.order.created")
                      ) : e.type === "items" ? (
                        t("order.itemsEdited")
                      ) : e.type === "edit" ? (
                        t("admin.order.edited")
                      ) : e.type === "assign" ? (
                        e.note ? t("admin.order.assignedTo", { name: e.note }) : t("admin.order.unassigned")
                      ) : e.type === "courier" ? (
                        t("admin.order.courierEvent")
                      ) : null}
                    </p>
                    {e.note && e.type !== "assign" ? <p className="mt-1 rounded-lg bg-bg px-3 py-2 whitespace-pre-line">{e.note}</p> : null}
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
          <CourierPanel orderId={order.id} status={order.status} shipments={shipments} />
          <Card>
            <CardHeader
              title={t("admin.customer")}
              actions={
                can(admin, "orders.confirm") && <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>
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
            <CardHeader
              title={t("admin.order.history")}
              description={t("admin.order.historyHint")}
              actions={
                canViewCustomer ? (
                  <Link to={`/admin/customers/${encodeURIComponent(order.phone_normalized)}`} className="text-sm font-semibold text-primary hover:underline">
                    {t("customers.viewCustomer")}
                  </Link>
                ) : null
              }
            />
            <div className="p-5">
              {customer?.blocked || customer?.note ? (
                <div className={`mb-3 rounded-lg px-3 py-2 text-sm ${customer.blocked ? "bg-red-50 text-red-800" : "bg-bg"}`}>
                  {customer.blocked ? <Badge tone="red">{t("customers.blocked")}</Badge> : null}
                  {customer.note ? <p className="mt-1 whitespace-pre-line">{customer.note}</p> : null}
                </div>
              ) : null}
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
                        <Badge tone={tone(h.status_key)}>{label(h.status_key)}</Badge>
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
                  ) : order.source === "manual" && order.creator_name ? (
                    `${t("admin.source.manual")} · ${order.creator_name}`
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
