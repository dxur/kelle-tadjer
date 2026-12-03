import { Copy, RefreshCw, Send, Truck, XCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useFetcher } from "react-router";
import { Badge, Button, Card, CardHeader, Select, toast } from "~/components/ui";
import { useAdmin, useJsonAction } from "~/lib/admin";
import type { TFunction, MessageKey } from "~/lib/i18n";
import { SEND_LIMIT, type CourierStatus, type SendInfo, type ShipmentView } from "~/lib/couriers";
import type { OrderStatus } from "~/lib/types";
import { cn } from "~/lib/utils";
import { can } from "~/lib/permissions";
import type { SendResult } from "~/lib/server/courier.server";

export const STATE_TONE: Record<CourierStatus, string> = {
  created: "gray",
  pending_pickup: "gray",
  picked_up: "blue",
  in_transit: "blue",
  at_hub: "violet",
  out_for_delivery: "cyan",
  delivery_attempted: "amber",
  delivered: "green",
  on_hold: "amber",
  return_in_transit: "orange",
  returned: "orange",
  cancelled: "gray",
  lost: "red",
  unknown: "gray",
};

export function StateBadge({ state }: { state: CourierStatus }) {
  const { t } = useAdmin();
  return <Badge tone={STATE_TONE[state]}>{t(`courier.${state}`)}</Badge>;
}

/** An error code from the courier actions, in words (the code itself when there is no translation). */
export function errorLabel(t: TFunction, code: string) {
  const key = `error.${code}` as MessageKey;
  const text = t(key, { limit: SEND_LIMIT });
  return text !== key ? text : code;
}

/**
 * Send any number of orders to the courier: the ids go out SEND_LIMIT at a time, one request
 * after the other (a Worker request can only make so many courier calls), and `onDone` gets
 * the results of every batch together. A refused batch stops the run; what was sent stays sent.
 */
export function useCourierSend(onDone: (r: SendResult) => void) {
  const { t } = useAdmin();
  const fetcher = useFetcher<{ ok: boolean; error?: string } & Partial<SendResult>>();
  const queue = useRef<string[][]>([]);
  const extra = useRef<Record<string, unknown>>({});
  const acc = useRef<SendResult>({ sent: [], failed: [] });
  const handled = useRef<unknown>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const post = (ids: string[]) => fetcher.submit({ intent: "send", ids, ...extra.current } as never, { method: "post", encType: "application/json", action: "/admin/shipments" });

  useEffect(() => {
    const d = fetcher.data;
    if (fetcher.state !== "idle" || !d || handled.current === d || !progress) return;
    handled.current = d;
    if (d.ok) {
      acc.current.sent.push(...(d.sent ?? []));
      acc.current.failed.push(...(d.failed ?? []));
    } else {
      queue.current = [];
      toast.error(d.error ? errorLabel(t, d.error) : t("admin.error"));
    }
    const next = queue.current.shift();
    if (next) {
      setProgress({ done: acc.current.sent.length + acc.current.failed.length, total: progress.total });
      post(next);
    } else {
      setProgress(null);
      if (d.ok || acc.current.sent.length || acc.current.failed.length) onDone(acc.current);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetcher.state, fetcher.data]);

  return {
    send(ids: string[], opts: Record<string, unknown> = {}) {
      if (progress || !ids.length) return;
      const chunks: string[][] = [];
      for (let i = 0; i < ids.length; i += SEND_LIMIT) chunks.push(ids.slice(i, i + SEND_LIMIT));
      queue.current = chunks.slice(1);
      extra.current = opts;
      acc.current = { sent: [], failed: [] };
      setProgress({ done: 0, total: ids.length });
      post(chunks[0]);
    },
    busy: progress !== null,
    /** "Sending 15/40…" while a run is going, else null. */
    label: progress && progress.total > SEND_LIMIT ? t("ship.sending", progress) : null,
  };
}

/** A tracking number that copies on click. Always left to right. */
export function Copyable({ value }: { value: string }) {
  const { t } = useAdmin();
  return (
    <button
      type="button"
      dir="ltr"
      title={t("admin.copy")}
      onClick={() => navigator.clipboard.writeText(value).then(() => toast.success(t("admin.copied")))}
      className="inline-flex items-center gap-1 rounded bg-bg px-1.5 py-0.5 font-mono text-[11px] text-fg hover:bg-black/5"
    >
      {value} <Copy className="size-3 text-muted" />
    </button>
  );
}

/** The parcel(s) of one order: tracking, state, history, and the send / refresh actions. */
export function CourierPanel({ orderId, status, shipments }: { orderId: string; status: OrderStatus; shipments: ShipmentView[] }) {
  const { t, date, admin } = useAdmin();
  const canSend = can(admin, "orders.fulfill");
  const canRefresh = canSend || can(admin, "shipping.manage");
  const canCancel = canSend || can(admin, "orders.confirm");
  const active = shipments.find((s) => s.is_active && s.tracking);
  const [info, setInfo] = useState<SendInfo | null>(null);
  const [hub, setHub] = useState("");
  const [confirming, setConfirming] = useState(false);

  const send = useJsonAction({
    success: "",
    onSuccess: (d) => {
      const r = d as unknown as Partial<SendResult>;
      if (r.sent?.length) toast.success(t("ship.sent"));
      else if (r.failed?.length) {
        const f = r.failed[0];
        toast.error(f.detail ? `${errorLabel(t, f.error)}: ${f.detail}` : errorLabel(t, f.error));
      }
    },
  });
  const sync = useJsonAction({ success: t("ship.syncDone") });
  // Platform and pickup points for this order (stop desk on the new ZR platform needs a hub).
  const infoAction = useJsonAction({ success: "", onSuccess: (d) => setInfo((d as unknown as { info?: SendInfo }).info ?? null) });
  const cancel = useJsonAction({
    success: "",
    onSuccess: (d) => {
      setConfirming(false);
      toast.success(t((d as unknown as { warning?: string }).warning ? "ship.cancelledLocal" : "ship.cancelled"));
    },
  });

  const canSendNow = status === "confirmed" && !active && canSend;
  useEffect(() => {
    if (canSendNow) infoAction.submit({ intent: "send-info", order: orderId }, "/admin/shipments");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderId, canSendNow]);
  useEffect(() => {
    if (info?.suggested) setHub(info.suggested);
  }, [info]);
  const needsHub = !!info?.desk && info.api === "zr" && info.hubs.length > 0;

  return (
    <Card className="min-w-0">
      <CardHeader
        title={
          <span className="flex items-center gap-2">
            <Truck className="size-4 text-muted" />
            {t("ship.panelTitle")}
          </span>
        }
        actions={
          active && canRefresh ? (
            <Button size="sm" variant="ghost" loading={sync.busy} onClick={() => sync.submit({ intent: "sync", shipment: active.id }, "/admin/shipments")}>
              <RefreshCw className="size-3.5" /> {t("ship.sync")}
            </Button>
          ) : null
        }
      />
      <div className="grid gap-3 p-5 text-sm">
        {shipments.length === 0 ? <p className="text-muted">{t("ship.panelEmpty")}</p> : null}
        {shipments.map((s) => (
          <div key={s.id} className={cn("grid min-w-0 gap-2 rounded-xl border border-line p-3", !s.is_active && "opacity-60")}>
            <div className="flex flex-wrap items-center gap-2">
              {s.tracking ? <Copyable value={s.tracking} /> : null}
              <StateBadge state={s.state} />
              {!s.is_active ? <Badge tone="gray">{t("ship.inactive")}</Badge> : null}
            </div>
            <p className="text-xs text-muted">
              {t("ship.lastSync")}: {s.synced_at ? date(s.synced_at) : t("ship.neverSynced")}
              {s.stop_desk ? ` · ${t("ship.stopDesk")}` : ""}
            </p>
            {s.error ? <p className="text-xs font-medium break-words text-red-600">{s.error}</p> : null}
            {s.events.length ? (
              <div>
                <p className="mb-1 text-xs font-semibold text-muted">{t("ship.history")}</p>
                <ol className="grid gap-1.5 border-s border-line ps-3">
                  {s.events.slice(0, 8).map((e) => (
                    <li key={e.id} className="min-w-0 text-xs">
                      <span className="font-medium break-words">{e.raw}</span> <span className="text-muted">{date(e.at)}</span>
                    </li>
                  ))}
                </ol>
              </div>
            ) : null}
          </div>
        ))}
        {canSendNow ? (
          <div className="grid gap-2">
            {needsHub ? (
              <label className="grid gap-1 text-xs font-medium text-muted">
                {t("ship.hub")}
                <Select value={hub} onChange={(e) => setHub(e.target.value)}>
                  <option value="">{t("ship.pickHub")}</option>
                  {info?.hubs.map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
                </Select>
              </label>
            ) : null}
            <div>
              <Button
                loading={send.busy}
                disabled={needsHub && !hub}
                onClick={() => send.submit({ intent: "send", ids: [orderId], ...(needsHub && hub ? { hubs: { [orderId]: hub } } : {}) }, "/admin/shipments")}
              >
                <Send className="size-4" /> {t("ship.panelSend")}
              </Button>
            </div>
          </div>
        ) : null}
        {active && canCancel ? (
          confirming ? (
            <div className="grid gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
              <p>{t("ship.cancelConfirm")}</p>
              <div className="flex gap-2">
                <Button size="sm" variant="danger" loading={cancel.busy} onClick={() => cancel.submit({ intent: "cancel", shipment: active.id }, "/admin/shipments")}>
                  {t("ship.cancelYes")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                  {t("common.cancel")}
                </Button>
              </div>
            </div>
          ) : (
            <div>
              <Button size="sm" variant="secondary" onClick={() => setConfirming(true)}>
                <XCircle className="size-3.5" /> {t("ship.cancel")}
              </Button>
            </div>
          )
        ) : null}
      </div>
    </Card>
  );
}
