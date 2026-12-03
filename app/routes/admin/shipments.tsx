import { AlertTriangle, RefreshCw, Send, Truck } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { PageHeader, td, th, TabStrip } from "~/components/admin/kit";
import { Copyable, errorLabel, StateBadge, useCourierSend } from "~/components/admin/courier-panel";
import { Button, EmptyState, toast } from "~/components/ui";
import { readJson, useAdmin, useJsonAction } from "~/lib/admin";
import { SEND_LIMIT, type ParcelFilter, type SendInfo } from "~/lib/couriers";
import { assertCan, requireAdmin } from "~/lib/server/auth.server";
import { envOf } from "~/lib/server/db.server";
import {
  cancelShipment,
  courierView,
  importRates,
  listParcels,
  parcelCounts,
  readyToShip,
  saveCourierConfig,
  sendInfo,
  sendOrders,
  ShipError,
  syncOne,
  syncShipments,
  syncTerritories,
  testConnection,
} from "~/lib/server/courier.server";
import type { SendFailure, SendResult } from "~/lib/server/courier.server";
import { can } from "~/lib/permissions";
import { cn } from "~/lib/utils";
import type { Route } from "./+types/shipments";

const GUARD = ["orders.fulfill", "shipping.manage"] as const;

/** Tabs: orders waiting to be sent, then parcels by state. */
const VIEWS = ["ready", "active", "issues", "delivered", "returned", "all"] as const;
type View = (typeof VIEWS)[number];

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, [...GUARD]);
  const asked = new URL(request.url).searchParams.get("view");
  const view: View = (VIEWS as readonly string[]).includes(asked ?? "") ? (asked as View) : "ready";
  const showFees = can(admin, "finance.view");
  const [courier, counts, ready, parcels] = await Promise.all([
    courierView(env),
    parcelCounts(env, admin),
    view === "ready" ? readyToShip(env, admin) : Promise.resolve([]),
    view === "ready" ? Promise.resolve([]) : listParcels(env, admin, view as ParcelFilter),
  ]);
  return {
    // Only whether the account works: credentials and settings stay in Settings.
    courier: { configured: courier.configured, enabled: courier.enabled },
    counts,
    view,
    ready,
    showFees,
    // Courier fees are cost data: only people who see finance get them.
    parcels: parcels.map((p) => (showFees ? p : { ...p, fee: null, return_fee: null })),
  };
}

type ShipResult = ({ ok: true } | { ok: false; error: string; detail?: string }) & Partial<SendResult> & { count?: number; warning?: string; info?: SendInfo };

export async function action({ request, context }: Route.ActionArgs): Promise<ShipResult> {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, [...GUARD]);
  const body = await readJson<{
    ids?: unknown;
    shipment?: unknown;
    order?: unknown;
    hubs?: unknown;
    api?: unknown;
    secretKey?: unknown;
    tenantId?: unknown;
    token?: unknown;
    key?: unknown;
    enabled?: unknown;
    autoSync?: unknown;
    readyToDispatch?: unknown;
    fillPrices?: unknown;
  }>(request);
  try {
    switch (body.intent) {
      case "config":
        assertCan(admin, "shipping.manage");
        await saveCourierConfig(env, body);
        return { ok: true };
      case "test":
        assertCan(admin, "shipping.manage");
        return testConnection(env);
      case "territories": {
        assertCan(admin, "shipping.manage");
        const r = await syncTerritories(env);
        return { ok: true, count: r.communes };
      }
      case "import-rates": {
        assertCan(admin, "shipping.manage");
        const r = await importRates(env, { fillPrices: body.fillPrices === true });
        return { ok: true, count: r.count };
      }
      case "send": {
        assertCan(admin, "orders.fulfill");
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
        if (!ids.length) return { ok: false, error: "invalid" };
        // Optional pickup point per order: { [orderId]: hubId }.
        const hubs: Record<string, string> = {};
        if (body.hubs && typeof body.hubs === "object") for (const [k, v] of Object.entries(body.hubs)) if (typeof v === "string") hubs[k] = v;
        return { ok: true, ...(await sendOrders(env, ids, admin, { hubs })) };
      }
      case "send-info": {
        // What the order screen's courier panel needs: platform and, for stop desk, the pickup points.
        assertCan(admin, [...GUARD]);
        if (typeof body.order !== "string" || !body.order) return { ok: false, error: "invalid" };
        return { ok: true, info: await sendInfo(env, body.order) };
      }
      case "cancel": {
        if (typeof body.shipment !== "string" || !body.shipment) return { ok: false, error: "invalid" };
        try {
          return { ok: true, ...(await cancelShipment(env, body.shipment, admin)) };
        } catch (e) {
          // ZR's own refusal ("too late to delete"...) is the message the screen shows.
          if (e instanceof ShipError && e.code === "ship_cancel_failed" && e.detail) return { ok: false, error: e.detail };
          throw e;
        }
      }
      case "sync": {
        if (typeof body.shipment === "string" && body.shipment) {
          assertCan(admin, [...GUARD]);
          const r = await syncOne(env, body.shipment);
          return r.ok ? { ok: true } : { ok: false, error: "ship_courier" };
        }
        assertCan(admin, [...GUARD]);
        const r = await syncShipments(env);
        return { ok: true, count: r.checked };
      }
      default:
        return { ok: false, error: "unknown_intent" };
    }
  } catch (e) {
    // Account not set up, or a courier failure: a message on screen, never a 500.
    if (e instanceof ShipError) return { ok: false, error: e.code, detail: e.detail };
    throw e;
  }
}

export default function Shipments({ loaderData }: Route.ComponentProps) {
  const { courier, counts, view, ready, showFees, parcels } = loaderData;
  const { t, money, date, admin } = useAdmin();
  const canSend = can(admin, "orders.fulfill");
  const live = courier.configured && courier.enabled;

  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [failures, setFailures] = useState<SendFailure[]>([]);
  const send = useCourierSend((r: SendResult) => {
      setPicked(new Set());
      setFailures(r.failed);
      const text = t("ship.sentSummary", { sent: r.sent.length, failed: r.failed.length });
      if (r.failed.length) toast.error(text);
      else toast.success(text);
  });
  const sync = useJsonAction({ success: t("ship.syncDone") });

  const togglePick = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };
  const allPicked = ready.length > 0 && ready.every((r) => picked.has(r.id));

  return (
    <>
      <PageHeader
        title={t("admin.nav.shipments")}
        description={t("ship.description")}
        actions={
          <Button variant="secondary" loading={sync.busy} disabled={!live} onClick={() => sync.submit({ intent: "sync" })}>
            <RefreshCw className="size-4" /> {t("ship.syncNow")}
          </Button>
        }
      />

      {!live ? (
        <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <AlertTriangle className="size-4 shrink-0" />
          <span className="flex-1">{t(courier.configured ? "ship.disabledBanner" : "ship.notSetUp")}</span>
          {admin.role === "owner" ? (
            <Link to="/admin/settings?tab=courier" className="font-semibold underline">
              {t("ship.openSettings")}
            </Link>
          ) : null}
        </div>
      ) : null}

      <TabStrip
        tabs={VIEWS.map((v) => ({
          key: v,
          to: v === "ready" ? "?" : `?view=${v}`,
          label: t(v === "ready" ? "ship.ready" : `ship.tab.${v}`),
          count: counts[v],
          active: view === v,
        }))}
      />

      {view === "ready" ? (
        <>
          {canSend && picked.size > 0 ? (
            <div className="sticky top-16 z-20 mb-3 flex flex-wrap items-center gap-2 rounded-xl bg-primary p-2 ps-4 text-on-primary shadow-lg lg:top-2">
              <span className="text-sm font-semibold">{t("admin.selected", { count: picked.size })}</span>
              <button
                disabled={send.busy || !live}
                onClick={() => send.send([...picked])}
                className="ms-auto inline-flex items-center gap-1.5 rounded-md bg-white/15 px-3 py-1.5 text-xs font-semibold hover:bg-white/25 disabled:opacity-50"
              >
                <Send className="size-3.5" /> {send.label ?? t("ship.sendSelected", { count: picked.size })}
              </button>
            </div>
          ) : null}

          {failures.length ? (
            <div className="card mb-4 border-red-200 p-4">
              <p className="mb-2 text-sm font-semibold text-red-700">{t("ship.failures")}</p>
              <ul className="grid gap-1.5 text-sm">
                {failures.map((f) => (
                  <li key={f.id} className="flex flex-wrap gap-x-2 gap-y-0.5">
                    <span className="font-bold tabular">{f.number ? `#${f.number}` : "—"}</span>
                    <span>{errorLabel(t, f.error)}</span>
                    {f.detail ? (
                      <span dir="ltr" className="text-xs break-all text-muted">
                        {f.detail}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="card overflow-hidden">
            {ready.length === 0 ? (
              <EmptyState icon={<Truck />} title={t("ship.readyEmpty")} />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-line bg-bg/60">
                    <tr>
                      {canSend ? (
                        <th className="w-10 px-4">
                          <input
                            type="checkbox"
                            aria-label="all"
                            title={t("ship.readyHint", { limit: SEND_LIMIT })}
                            checked={allPicked}
                            onChange={(e) => setPicked(e.target.checked ? new Set(ready.map((r) => r.id)) : new Set())}
                          />
                        </th>
                      ) : null}
                      <th className={th}>#</th>
                      <th className={th}>{t("admin.customer")}</th>
                      <th className={th}>{t("ship.wilaya")}</th>
                      <th className={th}>{t("ship.cod")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {ready.map((r) => {
                      const on = picked.has(r.id);
                      return (
                        <tr key={r.id} className={cn("transition hover:bg-bg/60", on && "bg-primary/5")}>
                          {canSend ? (
                            <td className="px-4">
                              <input
                                type="checkbox"
                                aria-label={`#${r.number}`}
                                checked={on}
                                disabled={send.busy}
                                onChange={(e) => togglePick(r.id, e.target.checked)}
                              />
                            </td>
                          ) : null}
                          <td className={td}>
                            <Link to={`/admin/orders/${r.id}`} className="font-bold text-[var(--accent)] tabular hover:underline">
                              #{r.number}
                            </Link>
                          </td>
                          <td className={td}>
                            <div className="font-semibold">{r.customer_name}</div>
                            <div dir="ltr" className="text-xs text-muted">
                              {r.customer_phone}
                            </div>
                          </td>
                          <td className={td}>
                            <div>
                              {r.wilaya_code ? `${r.wilaya_code} · ` : ""}
                              {r.region_name}
                            </div>
                            <div className="text-xs text-muted">
                              {r.commune ?? "—"} · {t(r.shipping_type === "desk" ? "ship.stopDesk" : "ship.home")}
                            </div>
                          </td>
                          <td className={cn(td, "font-semibold whitespace-nowrap tabular")}>{money(r.total)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : (
        <div className="card overflow-hidden">
          {parcels.length === 0 ? (
            <EmptyState icon={<Truck />} title={t("ship.parcelsEmpty")} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-line bg-bg/60">
                  <tr>
                    <th className={th}>#</th>
                    <th className={th}>{t("ship.tracking")}</th>
                    <th className={th}>{t("admin.customer")}</th>
                    <th className={th}>{t("ship.wilaya")}</th>
                    <th className={th}>{t("ship.cod")}</th>
                    {showFees ? <th className={th}>{t("ship.fee")}</th> : null}
                    <th className={th}>{t("ship.state")}</th>
                    <th className={th}>{t("ship.lastSync")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {parcels.map((p) => (
                    <tr key={p.id} className="align-top transition hover:bg-bg/60">
                      <td className={td}>
                        <Link to={`/admin/orders/${p.order_id}`} className="font-bold text-[var(--accent)] tabular hover:underline">
                          #{p.number}
                        </Link>
                      </td>
                      <td className={td}>{p.tracking ? <Copyable value={p.tracking} /> : <span className="text-muted">—</span>}</td>
                      <td className={td}>
                        <div className="font-semibold">{p.customer_name}</div>
                        <div dir="ltr" className="text-xs text-muted">
                          {p.customer_phone}
                        </div>
                      </td>
                      <td className={td}>
                        {p.wilaya_code ? `${p.wilaya_code} · ` : ""}
                        {p.region_name}
                      </td>
                      <td className={cn(td, "whitespace-nowrap tabular")}>{money(p.cod_amount)}</td>
                      {showFees ? <td className={cn(td, "whitespace-nowrap tabular")}>{p.fee != null ? money(p.fee) : "—"}</td> : null}
                      <td className={td}>
                        <StateBadge state={p.state} />
                        {p.raw_status && p.raw_status !== p.state ? <div className="mt-1 text-xs break-words text-muted">{p.raw_status}</div> : null}
                        {p.error ? <div className="mt-1 text-xs break-words text-red-600">{p.error}</div> : null}
                      </td>
                      <td className={cn(td, "text-xs whitespace-nowrap text-muted")}>{p.synced_at ? date(p.synced_at) : t("ship.neverSynced")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </>
  );
}
