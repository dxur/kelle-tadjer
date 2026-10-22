import { Megaphone, Trash2 } from "lucide-react";
import { useState } from "react";
import { MoneyInput, PageHeader, td, th } from "~/components/admin/kit";
import { Button, Card, CardHeader, EmptyState, Field, IconButton, Input, Select } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { requireAdmin } from "~/lib/server/auth.server";
import { all, envOf, now, uid } from "~/lib/server/db.server";
import { getSettings } from "~/lib/server/settings.server";
import { dayKey, isDay } from "~/lib/utils";
import type { Route } from "./+types/marketing";

const PLATFORMS = ["meta", "tiktok", "google", "snapchat", "influencer", "other"] as const;

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request);
  const settings = await getSettings(env);
  const [entries, pages] = await Promise.all([
    all<{ id: string; day: string; scope: string; platform: string; amount: number; note: string | null }>(
      env.DB,
      "SELECT id, day, scope, platform, amount, note FROM ad_spend ORDER BY day DESC, created_at DESC LIMIT 200",
    ),
    all<{ id: string; title: string }>(env.DB, "SELECT id, title FROM pages ORDER BY updated_at DESC"),
  ]);
  return { entries, pages, today: dayKey(Date.now(), settings.timezone) };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  await requireAdmin(env, request);
  const b = await readJson<{ id: string; day: string; scope: string; platform: string; amount: number; note: string }>(request);
  if (b.intent === "add") {
    if (!isDay(b.day)) return { ok: false, error: "invalid_date" };
    if (!(b.scope === "store" || /^page:[\w-]+$/.test(b.scope))) return { ok: false, error: "invalid_scope" };
    const amount = Math.round(Number(b.amount) || 0);
    if (amount <= 0) return { ok: false, error: "invalid_amount" };
    await env.DB.prepare("INSERT INTO ad_spend (id, day, scope, platform, amount, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(uid(), b.day, b.scope, PLATFORMS.includes(b.platform as never) ? b.platform : "other", amount, b.note?.slice(0, 200) || null, now())
      .run();
    return { ok: true };
  }
  if (b.intent === "delete") {
    await env.DB.prepare("DELETE FROM ad_spend WHERE id = ?").bind(b.id).run();
    return { ok: true };
  }
  return { ok: false, error: "unknown_intent" };
}

export default function Marketing({ loaderData }: Route.ComponentProps) {
  const { entries, pages, today } = loaderData;
  const { t, money } = useAdmin();
  const [f, setF] = useState({ day: today, scope: pages[0] ? `page:${pages[0].id}` : "store", platform: "meta", amount: 0 as number | null, note: "" });
  const act = useJsonAction({ onSuccess: () => setF((x) => ({ ...x, amount: null, note: "" })) });
  const pageTitle = (scope: string) => (scope === "store" ? t("admin.source.store") : (pages.find((p) => `page:${p.id}` === scope)?.title ?? "—"));

  return (
    <>
      <PageHeader title={t("admin.nav.marketing")} description={t("admin.marketing.description")} />
      <Card className="mb-5">
        <CardHeader title={t("admin.marketing.add")} />
        <form
          className="grid gap-3 p-5 sm:grid-cols-2 lg:grid-cols-[150px_1fr_140px_160px_1fr_auto] lg:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            act.submit({ intent: "add", ...f });
          }}
        >
          <Field label={t("admin.date")}>
            <Input type="date" value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })} />
          </Field>
          <Field label={t("admin.marketing.target")}>
            <Select value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value })}>
              <option value="store">{t("admin.source.store")}</option>
              {pages.map((p) => (
                <option key={p.id} value={`page:${p.id}`}>
                  {p.title}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("admin.marketing.platform")}>
            <Select value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })}>
              {PLATFORMS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("admin.spend")}>
            <MoneyInput value={f.amount} nullable onChange={(amount) => setF({ ...f, amount })} />
          </Field>
          <Field label={t("admin.note")}>
            <Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
          </Field>
          <Button type="submit" loading={act.busy}>
            {t("common.add")}
          </Button>
        </form>
        <p className="px-5 pb-4 text-xs text-muted">{t("admin.marketing.currencyHint")}</p>
      </Card>

      <div className="card overflow-hidden">
        {entries.length === 0 ? (
          <EmptyState icon={<Megaphone />} title={t("admin.marketing.empty")} />
        ) : (
          <table className="w-full text-sm">
            <thead className="border-b border-line bg-bg/60">
              <tr>
                <th className={th}>{t("admin.date")}</th>
                <th className={th}>{t("admin.marketing.target")}</th>
                <th className={th}>{t("admin.marketing.platform")}</th>
                <th className={th}>{t("admin.spend")}</th>
                <th className={th}>{t("admin.note")}</th>
                <th className="w-12" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {entries.map((e) => (
                <tr key={e.id}>
                  <td className={`${td} tabular`}>{e.day}</td>
                  <td className={td}>{pageTitle(e.scope)}</td>
                  <td className={td}>{e.platform}</td>
                  <td className={`${td} font-semibold tabular`}>{money(e.amount)}</td>
                  <td className={`${td} text-muted`}>{e.note}</td>
                  <td className="px-2">
                    <IconButton label={t("common.delete")} className="hover:text-red-600" onClick={() => act.submit({ intent: "delete", id: e.id })}>
                      <Trash2 className="size-4" />
                    </IconButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
