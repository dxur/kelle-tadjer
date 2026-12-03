import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { MoneyInput, PageHeader } from "~/components/admin/kit";
import { Button, Card, CardHeader, Field, Input, Select, Textarea } from "~/components/ui";
import { newLine, OrderItemsEditor, priceLines, type EditorLine } from "~/components/admin/order-items-editor";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { parseLocalized } from "~/lib/i18n";
import { requireAdmin } from "~/lib/server/auth.server";
import { all, envOf, first } from "~/lib/server/db.server";
import { can } from "~/lib/permissions";
import { normalizePhone } from "~/lib/utils";
import { createOrder, loadItemCatalog, OrderError, setOrderStatus } from "~/lib/server/orders.server";
import { getSettings } from "~/lib/server/settings.server";
import type { ShippingType } from "~/lib/types";
import type { Route } from "./+types/order-new";

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, "orders.confirm");
  const [regionRows, products, communeRows] = await Promise.all([
    all<{ id: string; code: string | null; name: string; home_price: number; desk_price: number; home_enabled: number; desk_enabled: number }>(
      env.DB,
      "SELECT id, code, name, home_price, desk_price, home_enabled, desk_enabled FROM regions WHERE is_active = 1 ORDER BY CAST(code AS INTEGER), sort_order",
    ),
    loadItemCatalog(env, admin.locale),
    all<{ wilaya_code: number; name: string; name_ar: string | null }>(env.DB, "SELECT wilaya_code, name, name_ar FROM communes ORDER BY wilaya_code, name"),
  ]);

  // "New order" from a customer's page: start from their last order's details. Only for members who
  // may see every order (otherwise a typed-in ?phone= would reveal someone else's address).
  const phone = new URL(request.url).searchParams.get("phone");
  const prefill =
    phone && can(admin, "orders.view_all")
      ? await first<{ customer_name: string; customer_phone: string; region_id: string | null; commune: string | null; address: string | null; shipping_type: ShippingType }>(
          env.DB,
          "SELECT customer_name, customer_phone, region_id, commune, address, shipping_type FROM orders WHERE phone_normalized = ? ORDER BY created_at DESC LIMIT 1",
          normalizePhone(phone),
        )
      : null;

  const communes: Record<string, Array<[string, string | null]>> = {};
  for (const c of communeRows) (communes[String(c.wilaya_code)] ??= []).push([c.name, c.name_ar]);

  return {
    prefill,
    regions: regionRows.map((r) => ({
      id: r.id,
      code: r.code,
      name: parseLocalized(r.name),
      homePrice: r.home_price,
      deskPrice: r.desk_price,
      homeEnabled: Boolean(r.home_enabled),
      deskEnabled: Boolean(r.desk_enabled),
    })),
    products,
    communes,
  };
}

type CreateBody = {
  customer_name?: string;
  customer_phone?: string;
  region_id?: string;
  shipping_type?: string;
  commune?: string;
  address?: string;
  note?: string;
  items?: Array<{ product_id?: string; variant_id?: string | null; quantity?: number }>;
  shipping_price?: number | string | null;
  discount?: number | string | null;
  status?: string;
};

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, "orders.confirm");
  const body = await readJson<CreateBody>(request);
  if (body.intent !== "create") return { ok: false, error: "unknown_intent" };
  const settings = await getSettings(env);
  const items = Array.isArray(body.items) ? body.items : [];
  try {
    // prices and stock come from createOrder (fresh from D1); only the shipping/discount overrides are taken here
    const order = await createOrder(env, settings, {
      locale: settings.defaultLocale,
      customerName: String(body.customer_name ?? ""),
      customerPhone: String(body.customer_phone ?? ""),
      regionId: String(body.region_id ?? ""),
      shippingType: body.shipping_type === "desk" ? "desk" : "home",
      commune: String(body.commune ?? ""),
      address: String(body.address ?? ""),
      note: String(body.note ?? ""),
      items: items.map((i) => ({
        productId: String(i.product_id ?? ""),
        variantId: i.variant_id ? String(i.variant_id) : null,
        quantity: Number(i.quantity),
      })),
      source: "manual",
      manual: {
        adminId: admin.id,
        shippingPrice: body.shipping_price == null ? null : Number(body.shipping_price),
        discount: Number(body.discount ?? 0),
      },
    });
    // the customer is usually on the phone: confirmed by default, so the order goes straight to the courier queue
    if (body.status !== "new") await setOrderStatus(env, [order.id], "confirmed", admin);
    return { ok: true, id: order.id };
  } catch (e) {
    if (e instanceof OrderError) return { ok: false, error: e.code };
    throw e;
  }
}

type Region = Awaited<ReturnType<typeof loader>>["regions"][number];

const enabledFor = (r: Region, type: ShippingType) => (type === "home" ? r.homeEnabled : r.deskEnabled);
const priceFor = (r: Region, type: ShippingType) => (type === "home" ? r.homePrice : r.deskPrice);

export default function NewOrder({ loaderData }: Route.ComponentProps) {
  const { regions, products, communes, prefill } = loaderData;
  const { t, money, tr } = useAdmin();
  const navigate = useNavigate();
  const act = useJsonAction({ onSuccess: (d) => d.ok && d.id && navigate(`/admin/orders/${d.id}`) });

  const [form, setForm] = useState({
    customerName: prefill?.customer_name ?? "",
    phone: prefill?.customer_phone ?? "",
    regionId: prefill?.region_id ?? "",
    commune: prefill?.commune ?? "",
    address: prefill?.address ?? "",
    shippingType: (prefill?.shipping_type ?? "home") as ShippingType,
    note: "",
    status: "confirmed" as "new" | "confirmed",
  });
  const [shipping, setShipping] = useState(0);
  const [discount, setDiscount] = useState(0);
  const [lines, setLines] = useState<EditorLine[]>([newLine()]);

  const region = regions.find((r) => r.id === form.regionId) ?? null;
  const communeList = region?.code ? (communes[String(Number(region.code))] ?? []) : [];

  // choosing a wilaya or a delivery type refreshes the prefilled shipping price
  const applyRegion = (regionId: string, type: ShippingType) => {
    const r = regions.find((x) => x.id === regionId);
    let nextType = type;
    if (r && !enabledFor(r, nextType)) nextType = r.homeEnabled ? "home" : "desk";
    setForm({ ...form, regionId, shippingType: nextType });
    setShipping(r ? priceFor(r, nextType) : 0);
  };

  // display only: the server recomputes every price
  const { subtotal, incomplete, filled: validLines } = priceLines(lines, products);
  const total = Math.max(0, subtotal - discount + shipping);
  const regionReady = !!region && enabledFor(region, form.shippingType);

  const submit = () =>
    act.submit({
      intent: "create",
      customer_name: form.customerName,
      customer_phone: form.phone,
      region_id: form.regionId,
      shipping_type: form.shippingType,
      commune: form.commune,
      address: form.address,
      note: form.note,
      items: validLines.map((l) => ({ product_id: l.productId, variant_id: l.variantId || null, quantity: l.quantity })),
      shipping_price: shipping,
      discount,
      status: form.status,
    });

  const canSubmit = !act.busy && validLines.length > 0 && !incomplete && regionReady;

  return (
    <>
      <PageHeader back="/admin/orders" title={t("neworder.title")} description={t("neworder.description")} />

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="grid content-start gap-5">
          <Card className="min-w-0">
            <CardHeader title={t("neworder.customer")} />
            <div className="grid gap-3 p-5 sm:grid-cols-2">
              <Field label={t("order.name")}>
                <Input value={form.customerName} autoComplete="off" onChange={(e) => setForm({ ...form, customerName: e.target.value })} />
              </Field>
              <Field label={t("order.phone")}>
                <Input dir="ltr" inputMode="tel" autoComplete="off" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
              </Field>
              <Field label={t("order.region")}>
                <Select value={form.regionId} onChange={(e) => applyRegion(e.target.value, form.shippingType)}>
                  <option value="">—</option>
                  {regions.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.code ? `${r.code} - ` : ""}
                      {tr(r.name)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t("order.commune")} hint={t("neworder.communeHint")}>
                <Input
                  list="neworder-communes"
                  autoComplete="off"
                  value={form.commune}
                  onChange={(e) => setForm({ ...form, commune: e.target.value })}
                />
                <datalist id="neworder-communes">
                  {communeList.map(([name, nameAr], i) => (
                    <option key={`${name}-${i}`} value={name} label={nameAr ?? undefined} />
                  ))}
                </datalist>
              </Field>
              <Field label={t("order.address")} className="sm:col-span-2">
                <Input value={form.address} autoComplete="off" onChange={(e) => setForm({ ...form, address: e.target.value })} />
              </Field>
              <Field label={t("order.delivery")} className="sm:col-span-2">
                <div className="grid grid-cols-2 gap-2">
                  {(["home", "desk"] as const).map((type) => (
                    <Button
                      key={type}
                      type="button"
                      variant={form.shippingType === type ? "primary" : "secondary"}
                      disabled={region ? !enabledFor(region, type) : false}
                      onClick={() => applyRegion(form.regionId, type)}
                    >
                      {t(type === "home" ? "order.home" : "order.desk")}
                    </Button>
                  ))}
                </div>
                {region && !regionReady ? <p className="mt-2 text-xs font-medium text-red-600">{t("neworder.noDelivery")}</p> : null}
              </Field>
              <Field label={t("order.note")} className="sm:col-span-2">
                <Textarea rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
              </Field>
            </div>
          </Card>

          <Card className="min-w-0">
            <CardHeader title={t("admin.items")} />
            <OrderItemsEditor products={products} lines={lines} onChange={setLines} />
          </Card>
        </div>

        <Card className="min-w-0 content-start lg:sticky lg:top-4">
          <CardHeader title={t("neworder.summary")} />
          <div className="grid gap-4 p-5 text-sm">
            <Row label={t("order.subtotal")} value={money(subtotal)} />
            <Field label={t("order.shipping")} hint={region ? t("neworder.shippingHint") : undefined}>
              <MoneyInput value={shipping} onChange={(v) => setShipping(v ?? 0)} />
            </Field>
            <Field label={t("admin.discount")}>
              <MoneyInput value={discount} onChange={(v) => setDiscount(v ?? 0)} />
            </Field>
            <div className="border-t border-line pt-3">
              <Row label={t("order.total")} value={money(total)} strong />
            </div>
            <Field label={t("neworder.statusAfter")} hint={t("neworder.statusHint")}>
              <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as "new" | "confirmed" })}>
                <option value="confirmed">{t("status.confirmed")}</option>
                <option value="new">{t("status.new")}</option>
              </Select>
            </Field>
            {incomplete ? <p className="text-xs font-medium text-red-600">{t("neworder.incompleteItems")}</p> : null}
            <Button className="w-full" loading={act.busy} disabled={!canSubmit} onClick={submit}>
              {t("neworder.create")}
            </Button>
          </div>
        </Card>
      </div>
    </>
  );
}

function Row({ label, value, strong }: { label: ReactNode; value: ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className={strong ? "font-bold" : "text-muted"}>{label}</dt>
      <dd className={`tabular ${strong ? "text-base font-bold" : "font-medium"}`}>{value}</dd>
    </div>
  );
}
