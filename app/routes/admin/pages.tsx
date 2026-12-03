import { Copy, ExternalLink, FileStack, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { PageHeader, td, th } from "~/components/admin/kit";
import { Badge, Button, EmptyState, Field, IconButton, Input, Modal, Select } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { isLocale, LOCALE_LABELS, LOCALES, parseLocalized, type Locale } from "~/lib/i18n";
import { formatPercent } from "~/lib/money";
import { defaultBlocks } from "~/lib/page-templates";
import { requireAdmin } from "~/lib/server/auth.server";
import { bump } from "~/lib/server/cache.server";
import { all, envOf, first, now, uid } from "~/lib/server/db.server";
import { getSettings } from "~/lib/server/settings.server";
import { addDays, dayKey, slugify } from "~/lib/utils";
import type { Route } from "./+types/pages";

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, "marketing.manage");
  const settings = await getSettings(env);
  const today = dayKey(Date.now(), settings.timezone);
  const from = addDays(today, -29);
  const since = Date.now() - 30 * 86_400_000;
  const [pages, views, orders, spend, products] = await Promise.all([
    all<{ id: string; slug: string; title: string; locale: string; status: string; product_id: string | null; updated_at: number }>(
      env.DB,
      "SELECT id, slug, title, locale, status, product_id, updated_at FROM pages ORDER BY status = 'archived', updated_at DESC",
    ),
    all<{ scope: string; views: number; visitors: number }>(
      env.DB,
      `SELECT scope, SUM(CASE WHEN metric = 'views' THEN value ELSE 0 END) AS views, SUM(CASE WHEN metric = 'visitors' THEN value ELSE 0 END) AS visitors
       FROM daily_stats WHERE scope LIKE 'page:%' AND day >= ? AND metric IN ('views', 'visitors') GROUP BY scope`,
      from,
    ),
    all<{ page_id: string; orders: number; confirmed: number; delivered: number }>(
      env.DB,
      `SELECT page_id, COUNT(*) AS orders, SUM(status IN ('confirmed','shipped','delivered','returned')) AS confirmed, SUM(status = 'delivered') AS delivered
       FROM orders WHERE page_id IS NOT NULL AND created_at >= ? GROUP BY page_id`,
      since,
    ),
    all<{ scope: string; amount: number }>(env.DB, "SELECT scope, SUM(amount) AS amount FROM ad_spend WHERE scope LIKE 'page:%' AND day >= ? GROUP BY scope", from),
    all<{ id: string; name: string; price: number }>(env.DB, "SELECT id, name, price FROM products ORDER BY sort_order"),
  ]);
  const v = new Map(views.map((x) => [x.scope.slice(5), x]));
  const o = new Map(orders.map((x) => [x.page_id, x]));
  const s = new Map(spend.map((x) => [x.scope.slice(5), x.amount]));
  return {
    pages: pages.map((p) => ({ ...p, views: v.get(p.id)?.views ?? 0, visitors: v.get(p.id)?.visitors ?? 0, stats: o.get(p.id), spend: s.get(p.id) ?? 0 })),
    products: products.map((p) => ({ ...p, name: parseLocalized(p.name) })),
    defaultLocale: settings.defaultLocale,
  };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  await requireAdmin(env, request, "marketing.manage");
  const body = await readJson<{ id: string; title: string; slug: string; locale: string; product_id: string }>(request);
  const db = env.DB;
  const t = now();
  if (body.intent === "create") {
    const slug = slugify(body.slug || body.title) || `offer-${Math.random().toString(36).slice(2, 7)}`;
    if (await first(db, "SELECT id FROM pages WHERE slug = ?", slug)) return { ok: false, error: "slug_taken" };
    const locale: Locale = isLocale(body.locale) ? body.locale : "ar";
    const product = body.product_id ? await first<{ price: number }>(db, "SELECT price FROM products WHERE id = ?", body.product_id) : null;
    const id = uid();
    await db
      .prepare(
        "INSERT INTO pages (id, slug, title, locale, status, product_id, theme, blocks, seo, tracking, created_at, updated_at) VALUES (?, ?, ?, ?, 'draft', ?, '{}', ?, '{}', ?, ?, ?)",
      )
      .bind(id, slug, body.title?.trim() || slug, locale, body.product_id || null, JSON.stringify(defaultBlocks(locale, product?.price ?? 0)), JSON.stringify({ useStorePixels: true }), t, t)
      .run();
    return { ok: true, id };
  }
  if (body.intent === "duplicate") {
    const id = uid();
    const suffix = Math.random().toString(36).slice(2, 6);
    await db
      .prepare(
        `INSERT INTO pages (id, slug, title, locale, status, product_id, theme, blocks, seo, tracking, created_at, updated_at)
         SELECT ?, slug || '-' || ?, title || ' (B)', locale, 'draft', product_id, theme, blocks, seo, tracking, ?, ? FROM pages WHERE id = ?`,
      )
      .bind(id, suffix, t, t, body.id)
      .run();
    return { ok: true, id };
  }
  if (body.intent === "delete") {
    await db.prepare("DELETE FROM pages WHERE id = ?").bind(body.id).run();
    await bump(env, "pages");
    return { ok: true };
  }
  return { ok: false, error: "unknown_intent" };
}

const STATUS_TONE: Record<string, string> = { draft: "gray", published: "green", archived: "amber" };

export default function Pages({ loaderData }: Route.ComponentProps) {
  const { pages, products } = loaderData;
  const { t, tr, money } = useAdmin();
  const navigate = useNavigate();
  const [creating, setCreating] = useState<{ title: string; slug: string; locale: Locale; product_id: string } | null>(null);
  const act = useJsonAction({ onSuccess: (d) => d.ok && d.id && navigate(`/admin/pages/${d.id}`) });
  const del = useJsonAction();

  return (
    <>
      <PageHeader
        title={t("admin.nav.pages")}
        description={t("admin.pages.description")}
        actions={
          <Button onClick={() => setCreating({ title: "", slug: "", locale: loaderData.defaultLocale, product_id: products[0]?.id ?? "" })}>
            <Plus className="size-4" /> {t("admin.pages.new")}
          </Button>
        }
      />
      <div className="card overflow-hidden">
        {pages.length === 0 ? (
          <EmptyState icon={<FileStack />} title={t("admin.pages.empty")} description={t("admin.pages.emptyHint")} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg/60">
                <tr>
                  <th className={th}>{t("admin.page")}</th>
                  <th className={th}>{t("admin.status")}</th>
                  <th className={th}>{t("admin.kpi.visitors")}</th>
                  <th className={th}>{t("admin.nav.orders")}</th>
                  <th className={th}>{t("admin.kpi.conversion")}</th>
                  <th className={th}>{t("admin.kpi.confirmation")}</th>
                  <th className={th}>{t("admin.kpi.cpa")}</th>
                  <th className="w-28" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {pages.map((p) => {
                  const orders = p.stats?.orders ?? 0;
                  const confirmed = p.stats?.confirmed ?? 0;
                  return (
                    <tr key={p.id} className="hover:bg-bg/60">
                      <td className={td}>
                        <Link to={`/admin/pages/${p.id}`} className="font-semibold hover:underline">
                          {p.title}
                        </Link>
                        <p className="text-xs text-muted" dir="ltr">
                          /p/{p.slug} · {p.locale.toUpperCase()}
                        </p>
                      </td>
                      <td className={td}>
                        <Badge tone={STATUS_TONE[p.status]}>{t(`admin.pageStatus.${p.status as "draft"}`)}</Badge>
                      </td>
                      <td className={`${td} tabular`}>
                        {p.visitors}
                        <span className="block text-xs text-muted">{t("admin.kpi.views", { count: p.views })}</span>
                      </td>
                      <td className={`${td} tabular`}>{orders}</td>
                      <td className={`${td} tabular`}>{formatPercent(p.visitors ? orders / p.visitors : p.views ? orders / p.views : null)}</td>
                      <td className={`${td} tabular`}>{formatPercent(orders ? confirmed / orders : null)}</td>
                      <td className={`${td} tabular`}>{p.spend && confirmed ? money(p.spend / confirmed) : "—"}</td>
                      <td className="px-2">
                        <div className="flex justify-end">
                          {p.status === "published" ? (
                            <a href={`/p/${p.slug}`} target="_blank" rel="noreferrer" className="grid size-9 place-items-center rounded-lg text-muted hover:bg-black/5 hover:text-fg" title={t("admin.view")}>
                              <ExternalLink className="size-4" />
                            </a>
                          ) : null}
                          <IconButton label={t("admin.duplicateAb")} onClick={() => act.submit({ intent: "duplicate", id: p.id })}>
                            <Copy className="size-4" />
                          </IconButton>
                          <IconButton label={t("common.delete")} className="hover:text-red-600" onClick={() => confirm(t("admin.confirmDelete")) && del.submit({ intent: "delete", id: p.id })}>
                            <Trash2 className="size-4" />
                          </IconButton>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <p className="mt-2 text-xs text-muted">{t("admin.last30")}</p>

      <Modal
        open={!!creating}
        onClose={() => setCreating(null)}
        title={t("admin.pages.new")}
        footer={
          <Button loading={act.busy} onClick={() => creating && act.submit({ intent: "create", ...creating })}>
            {t("admin.create")}
          </Button>
        }
      >
        {creating ? (
          <div className="grid gap-4">
            <Field label={t("admin.pages.internalName")} hint={t("admin.pages.internalNameHint")}>
              <Input value={creating.title} onChange={(e) => setCreating({ ...creating, title: e.target.value, slug: slugify(e.target.value) })} />
            </Field>
            <Field label={t("admin.slug")} hint={`/p/${creating.slug || "…"}`}>
              <Input dir="ltr" value={creating.slug} onChange={(e) => setCreating({ ...creating, slug: e.target.value })} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={t("admin.language")}>
                <Select value={creating.locale} onChange={(e) => setCreating({ ...creating, locale: e.target.value as Locale })}>
                  {LOCALES.map((l) => (
                    <option key={l} value={l}>
                      {LOCALE_LABELS[l]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={t("admin.product")}>
                <Select value={creating.product_id} onChange={(e) => setCreating({ ...creating, product_id: e.target.value })}>
                  <option value="">—</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      {tr(p.name)}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          </div>
        ) : null}
      </Modal>
    </>
  );
}
