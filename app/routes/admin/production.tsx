import { Factory, Plus } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { PageHeader, td, th, TabStrip } from "~/components/admin/kit";
import { Badge, Button, EmptyState } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { requireAdmin } from "~/lib/server/auth.server";
import { batchCounts, createBatch, listBatches, type BatchStatus } from "~/lib/server/production.server";
import { envOf } from "~/lib/server/db.server";
import { cn } from "~/lib/utils";
import type { Route } from "./+types/production";

// Mirrors BatchStatus in production.server.ts (kept here so the component never imports a server module).
const STATUSES = ["draft", "in_progress", "received", "cancelled"] as const;
const TONE: Record<BatchStatus, string> = { draft: "gray", in_progress: "amber", received: "green", cancelled: "red" };

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, "production.manage");
  const param = new URL(request.url).searchParams.get("status");
  const status = (STATUSES as readonly string[]).includes(param ?? "") ? (param as BatchStatus) : "draft";
  const [batches, counts] = await Promise.all([listBatches(env, status), batchCounts(env)]);
  return { status, batches, counts };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  const admin = await requireAdmin(env, request, "production.manage");
  const body = await readJson(request);
  if (body.intent === "create") return createBatch(env, admin.id);
  return { ok: false, error: "unknown_intent" };
}

export default function Production({ loaderData }: Route.ComponentProps) {
  const { status, batches, counts } = loaderData;
  const { t, money, date } = useAdmin();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const create = useJsonAction({
    success: "",
    onSuccess: (d) => {
      if (d.ok && d.id) navigate(`/admin/production/${d.id}`);
    },
  });

  const label = (s: BatchStatus) => t(`prod.status.${s}` as const);

  return (
    <>
      <PageHeader
        title={t("admin.nav.production")}
        description={t("prod.production.description")}
        actions={
          <Button loading={create.busy} onClick={() => create.submit({ intent: "create" })}>
            <Plus className="size-4" /> {t("prod.batch.new")}
          </Button>
        }
      />

      <TabStrip
        tabs={STATUSES.map((s) => {
          const next = new URLSearchParams(params);
          next.set("status", s);
          return { key: s, to: `?${next}`, label: label(s), count: counts[s], active: s === status };
        })}
      />

      <div className="card min-w-0 overflow-hidden">
        {batches.length === 0 ? (
          <EmptyState icon={<Factory />} title={t("prod.batch.empty")} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg/60">
                <tr>
                  <th className={th}>{t("prod.number")}</th>
                  <th className={th}>{t("prod.batch.workshop")}</th>
                  <th className={th}>{t("admin.status")}</th>
                  <th className={cn(th, "text-end")}>{t("prod.batch.planned")}</th>
                  <th className={cn(th, "text-end")}>{t("prod.batch.received")}</th>
                  <th className={cn(th, "text-end")}>{t("prod.batch.total")}</th>
                  <th className={cn(th, "text-end")}>{t("prod.batch.unitCost")}</th>
                  <th className={cn(th, "hidden md:table-cell")}>{t("prod.batch.dates")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {batches.map((b) => (
                  <tr key={b.id} className="hover:bg-bg/50">
                    <td className={td}>
                      <Link to={`/admin/production/${b.id}`} className="font-semibold text-primary tabular hover:underline">
                        #{b.number}
                      </Link>
                    </td>
                    <td className={td}>{b.workshop_name ?? <span className="text-muted">{t("prod.batch.noWorkshop")}</span>}</td>
                    <td className={td}>
                      <Badge tone={TONE[b.status]}>{label(b.status)}</Badge>
                    </td>
                    <td className={cn(td, "text-end tabular")}>{b.planned}</td>
                    <td className={cn(td, "text-end tabular")}>{b.status === "received" ? b.received : "—"}</td>
                    <td className={cn(td, "text-end font-semibold tabular")}>
                      {b.status === "cancelled" ? "—" : `${b.cost.estimated ? "≈ " : ""}${money(b.cost.total)}`}
                    </td>
                    <td className={cn(td, "text-end tabular")}>
                      {b.cost.unit != null ? `${b.cost.estimated ? "≈ " : ""}${money(b.cost.unit)}` : "—"}
                    </td>
                    <td className={cn(td, "hidden text-xs text-muted md:table-cell")}>
                      {b.sent_day ? (
                        <span>
                          {t("prod.batch.sentOn")} <span dir="ltr" className="tabular">{b.sent_day}</span>
                        </span>
                      ) : b.due_day ? (
                        <span>
                          {t("prod.batch.dueOn")} <span dir="ltr" className="tabular">{b.due_day}</span>
                        </span>
                      ) : (
                        date(b.created_at, false)
                      )}
                      {b.received_day ? (
                        <span className="block">
                          {t("prod.batch.receivedOn")} <span dir="ltr" className="tabular">{b.received_day}</span>
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
