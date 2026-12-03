import { Plus, ShoppingCart } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { PageHeader, StatCard, th, td } from "~/components/admin/kit";
import { Badge, Button, Card, CardHeader, Switch, Textarea } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { requireAdmin } from "~/lib/server/auth.server";
import { customerSummary, getCustomer, saveCustomer, type CustomerOrderStatus } from "~/lib/server/customers.server";
import { envOf, notFound } from "~/lib/server/db.server";
import { can } from "~/lib/permissions";
import { cn, normalizePhone } from "~/lib/utils";
import type { Route } from "./+types/customer";

/** Order list tone, same palette as the orders screen (orders.tsx / STATUS_TONE). */
const TONE: Record<CustomerOrderStatus, string> = {
  new: "blue",
  confirmed: "violet",
  shipped: "cyan",
  delivered: "green",
  returned: "orange",
  cancelled: "red",
};

export async function loader({ params, request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, "orders.view_all");
  const phone = normalizePhone(params.phone ?? "");
  const customer = phone ? await getCustomer(env, phone) : null;
  if (!customer) notFound();
  return { customer };
}

export async function action({ params, request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, "orders.view_all");
  const phone = normalizePhone(params.phone ?? "");
  const body = await readJson<{ note?: string; is_blocked?: boolean }>(request);
  if (body.intent !== "save") return { ok: false, error: "unknown_intent" };
  if (!phone || (await customerSummary(env, phone)).orders === 0) return { ok: false, error: "not_found" };
  await saveCustomer(env, phone, { note: typeof body.note === "string" ? body.note : null, is_blocked: body.is_blocked === true }, admin.id);
  return { ok: true };
}

export default function Customer({ loaderData }: Route.ComponentProps) {
  const { customer: c } = loaderData;
  const { t, money, date, admin } = useAdmin();
  const [note, setNote] = useState(c.note ?? "");
  const [blocked, setBlocked] = useState(c.is_blocked);
  const save = useJsonAction();
  const rate = c.delivered + c.returned > 0 ? Math.round((c.delivered / (c.delivered + c.returned)) * 100) : null;

  return (
    <>
      <PageHeader
        back="/admin/customers"
        title={
          <span className="flex flex-wrap items-center gap-2">
            {c.name || "—"}
            {blocked ? <Badge tone="red">{t("customers.blocked")}</Badge> : null}
          </span>
        }
        description={
          <span dir="ltr" className="tabular">
            {c.phone}
          </span>
        }
        actions={
          can(admin, "orders.confirm") ? (
            <Link
              to={`/admin/orders/new?phone=${encodeURIComponent(c.phone_normalized)}`}
              className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-on-primary shadow-sm hover:brightness-110"
            >
              <Plus className="size-4" /> {t("neworder.button")}
            </Link>
          ) : null
        }
      />

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label={t("customers.stat.orders")} value={c.orders} sub={c.open ? t("customers.open", { count: c.open }) : undefined} />
        <StatCard label={t("customers.stat.rate")} value={rate == null ? "—" : `${rate}%`} hint={t("customers.stat.rateHint")} />
        <StatCard label={t("customers.stat.spent")} value={money(c.spent)} />
        <StatCard label={t("customers.stat.returned")} value={c.returned} sub={c.cancelled ? t("customers.cancelled", { count: c.cancelled }) : undefined} />
      </div>

      <Card className="mb-6 min-w-0 p-5">
        <CardHeader title={t("customers.notes")} />
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save.submit({ intent: "save", note, is_blocked: blocked });
          }}
        >
          <Textarea
            name="note"
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t("customers.notePlaceholder")}
            aria-label={t("customers.note")}
            maxLength={2000}
          />
          <Switch checked={blocked} onChange={setBlocked} label={t("customers.blockedLabel")} description={t("customers.blockedHint")} />
          <div>
            <Button type="submit" loading={save.busy} disabled={save.busy}>
              {t("common.save")}
            </Button>
          </div>
        </form>
      </Card>

      <Card className="min-w-0 overflow-hidden">
        <div className="flex items-center gap-2 border-b border-line px-4 py-3 text-sm font-semibold">
          <ShoppingCart className="size-4 text-muted" /> {t("customers.ordersTitle")}
          <span className="tabular text-muted">{c.orders_list.length}</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-line bg-bg/60">
              <tr>
                <th className={th}>#</th>
                <th className={th}>{t("admin.date")}</th>
                <th className={th}>{t("order.region")}</th>
                <th className={th}>{t("admin.status")}</th>
                <th className={cn(th, "text-end")}>{t("order.total")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {c.orders_list.map((o) => (
                <tr key={o.id} className="transition hover:bg-bg/60">
                  <td className={td}>
                    <Link to={`/admin/orders/${o.id}`} className="font-bold text-[var(--accent)] tabular hover:underline">
                      #{o.number}
                    </Link>
                  </td>
                  <td className={cn(td, "text-muted whitespace-nowrap")}>{date(o.created_at)}</td>
                  <td className={td}>
                    {o.region_name}
                    {o.commune ? <span className="text-muted"> · {o.commune}</span> : null}
                  </td>
                  <td className={td}>
                    <Badge tone={TONE[o.status]}>{t(`status.${o.status}`)}</Badge>
                  </td>
                  <td className={cn(td, "text-end tabular")}>{money(o.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
