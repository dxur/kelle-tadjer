import { Plus, Search, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ImportRates } from "~/components/admin/courier-settings";
import { LocalizedInput, MoneyInput, PageHeader, td, th } from "~/components/admin/kit";
import { Button, Card, Field, IconButton, Input, Modal, Switch } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import type { Localized } from "~/lib/i18n";
import { requireAdmin } from "~/lib/server/auth.server";
import { bump } from "~/lib/server/cache.server";
import { mapRegion, type RegionRow } from "~/lib/server/catalog.server";
import { courierView } from "~/lib/server/courier.server";
import { all, envOf, uid } from "~/lib/server/db.server";
import type { Region } from "~/lib/types";
import { cn } from "~/lib/utils";
import type { Route } from "./+types/shipping";

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, "shipping.manage");
  const since = Date.now() - 90 * 86_400_000;
  const [regions, stats, courier] = await Promise.all([
    all<RegionRow>(env.DB, "SELECT * FROM regions ORDER BY sort_order, CAST(code AS INTEGER)"),
    all<{ region_id: string; orders: number; delivered: number; returned: number }>(
      env.DB,
      `SELECT region_id, COUNT(*) AS orders, SUM(status = 'delivered') AS delivered, SUM(status = 'returned') AS returned
       FROM orders WHERE created_at >= ? GROUP BY region_id`,
      since,
    ),
    courierView(env),
  ]);
  return {
    regions: regions.map(mapRegion),
    stats: Object.fromEntries(stats.map((s) => [s.region_id, s])),
    courierConfigured: courier.configured,
  };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  await requireAdmin(env, request, "shipping.manage");
  const body = await readJson<{ regions: Region[]; region: Region; id: string }>(request);
  const db = env.DB;
  const int = (n: unknown) => Math.max(0, Math.round(Number(n) || 0));
  if (body.intent === "save-all" && Array.isArray(body.regions)) {
    await db.batch(
      body.regions.map((r) =>
        db
          .prepare("UPDATE regions SET home_price = ?, desk_price = ?, home_enabled = ?, desk_enabled = ?, is_active = ? WHERE id = ?")
          .bind(int(r.home_price), int(r.desk_price), r.home_enabled ? 1 : 0, r.desk_enabled ? 1 : 0, r.is_active ? 1 : 0, r.id),
      ),
    );
  } else if (body.intent === "create" && body.region) {
    const r = body.region;
    await db
      .prepare(
        "INSERT INTO regions (id, code, name, home_price, desk_price, sort_order) VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM regions))",
      )
      .bind(uid(), r.code || null, JSON.stringify(r.name), int(r.home_price), int(r.desk_price))
      .run();
  } else if (body.intent === "delete" && body.id) {
    await db.prepare("DELETE FROM regions WHERE id = ?").bind(body.id).run();
  } else {
    return { ok: false, error: "unknown_intent" };
  }
  await bump(env, "catalog");
  return { ok: true };
}

export default function Shipping({ loaderData }: Route.ComponentProps) {
  const { t, tr } = useAdmin();
  const [rows, setRows] = useState(loaderData.regions);
  const [dirty, setDirty] = useState(false);
  const [q, setQ] = useState("");
  const [bulk, setBulk] = useState<{ home: number | null; desk: number | null }>({ home: null, desk: null });
  const [creating, setCreating] = useState<{ code: string; name: Localized; home_price: number; desk_price: number } | null>(null);
  const save = useJsonAction({ onSuccess: () => setDirty(false) });
  const create = useJsonAction({ onSuccess: () => setCreating(null) });

  // pick up server changes (create/delete) when there are no unsaved edits
  useEffect(() => {
    if (!dirty) setRows(loaderData.regions);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaderData.regions]);

  const update = (id: string, patch: Partial<Region>) => {
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
    setDirty(true);
  };
  const visible = useMemo(
    () => rows.filter((r) => !q || Object.values(r.name).some((n) => n?.toLowerCase().includes(q.toLowerCase())) || r.code === q),
    [rows, q],
  );

  return (
    <>
      <PageHeader
        title={t("admin.nav.shipping")}
        description={t("admin.shipping.description")}
        actions={
          <>
            <Button variant="secondary" onClick={() => setCreating({ code: "", name: {}, home_price: 0, desk_price: 0 })}>
              <Plus className="size-4" /> {t("admin.shipping.add")}
            </Button>
            <Button disabled={!dirty} loading={save.busy} onClick={() => save.submit({ intent: "save-all", regions: rows })}>
              {t("common.save")}
            </Button>
          </>
        }
      />

      {loaderData.courierConfigured ? (
        <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 p-3">
          <p className="text-sm text-muted">{t("ship.importRatesHint")}</p>
          <ImportRates />
        </Card>
      ) : null}

      <Card className="mb-4 flex flex-wrap items-end gap-3 p-3">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 size-4 -translate-y-1/2 text-muted [inset-inline-start:0.75rem]" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("admin.search")} className="ps-9" />
        </div>
        <div className="w-36">
          <p className="mb-1 text-xs text-muted">{t("order.home")}</p>
          <MoneyInput value={bulk.home} nullable onChange={(home) => setBulk({ ...bulk, home })} />
        </div>
        <div className="w-36">
          <p className="mb-1 text-xs text-muted">{t("order.desk")}</p>
          <MoneyInput value={bulk.desk} nullable onChange={(desk) => setBulk({ ...bulk, desk })} />
        </div>
        <Button
          variant="secondary"
          disabled={bulk.home == null && bulk.desk == null}
          onClick={() => {
            const ids = new Set(visible.map((r) => r.id));
            setRows((rs) =>
              rs.map((r) => (ids.has(r.id) ? { ...r, home_price: bulk.home ?? r.home_price, desk_price: bulk.desk ?? r.desk_price } : r)),
            );
            setDirty(true);
          }}
        >
          {t("admin.shipping.applyToVisible", { count: visible.length })}
        </Button>
      </Card>

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-line bg-bg/60">
            <tr>
              <th className={th}>{t("order.region")}</th>
              <th className={th}>{t("order.home")}</th>
              <th className={th}>{t("order.desk")}</th>
              <th className={th}>{t("admin.active")}</th>
              <th className={cn(th, "hidden md:table-cell")}>{t("admin.shipping.stats90")}</th>
              <th className="w-12" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {visible.map((r) => {
              const s = loaderData.stats[r.id];
              const finished = (s?.delivered ?? 0) + (s?.returned ?? 0);
              return (
                <tr key={r.id} className={cn(!r.is_active && "opacity-50")}>
                  <td className={td}>
                    <span className="me-2 inline-block w-6 text-xs text-muted tabular">{r.code}</span>
                    <span className="font-medium">{tr(r.name)}</span>
                  </td>
                  <td className="px-2 py-2">
                    <div className="flex items-center gap-2">
                      <Switch checked={r.home_enabled} onChange={(home_enabled) => update(r.id, { home_enabled })} />
                      <div className="w-32">
                        <MoneyInput value={r.home_price} onChange={(v) => update(r.id, { home_price: v ?? 0 })} />
                      </div>
                    </div>
                  </td>
                  <td className="px-2 py-2">
                    <div className="flex items-center gap-2">
                      <Switch checked={r.desk_enabled} onChange={(desk_enabled) => update(r.id, { desk_enabled })} />
                      <div className="w-32">
                        <MoneyInput value={r.desk_price} onChange={(v) => update(r.id, { desk_price: v ?? 0 })} />
                      </div>
                    </div>
                  </td>
                  <td className="px-4">
                    <Switch checked={r.is_active} onChange={(is_active) => update(r.id, { is_active })} />
                  </td>
                  <td className={cn(td, "hidden text-xs text-muted md:table-cell")}>
                    {s ? (
                      <>
                        <span className="font-semibold text-fg tabular">{s.orders}</span> · {finished ? `${Math.round((s.delivered / finished) * 100)}% ${t("admin.deliveredShortLabel")}` : "—"}
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="px-2">
                    <IconButton label={t("common.delete")} className="hover:text-red-600" onClick={() => confirm(t("admin.confirmDelete")) && save.submit({ intent: "delete", id: r.id })}>
                      <Trash2 className="size-4" />
                    </IconButton>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {dirty ? <p className="mt-3 text-sm font-medium text-amber-700">{t("admin.unsaved")}</p> : null}

      <Modal
        open={!!creating}
        onClose={() => setCreating(null)}
        title={t("admin.shipping.add")}
        footer={
          <Button loading={create.busy} onClick={() => creating && create.submit({ intent: "create", region: creating })}>
            {t("common.save")}
          </Button>
        }
      >
        {creating ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("admin.code")}>
              <Input value={creating.code} onChange={(e) => setCreating({ ...creating, code: e.target.value })} />
            </Field>
            <Field label={t("admin.name")} className="sm:col-span-2">
              <LocalizedInput value={creating.name} onChange={(name) => setCreating({ ...creating, name })} />
            </Field>
            <Field label={t("order.home")}>
              <MoneyInput value={creating.home_price} onChange={(v) => setCreating({ ...creating, home_price: v ?? 0 })} />
            </Field>
            <Field label={t("order.desk")}>
              <MoneyInput value={creating.desk_price} onChange={(v) => setCreating({ ...creating, desk_price: v ?? 0 })} />
            </Field>
          </div>
        ) : null}
      </Modal>
    </>
  );
}
