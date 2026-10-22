import { FolderTree, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { ImageField, LocalizedInput, PageHeader, SortButtons, td, th } from "~/components/admin/kit";
import { Badge, Button, EmptyState, Field, IconButton, Input, Modal, Switch } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { pick, type Localized } from "~/lib/i18n";
import { requireAdmin } from "~/lib/server/auth.server";
import { bump } from "~/lib/server/cache.server";
import { mapCategory, type CategoryRow } from "~/lib/server/catalog.server";
import { all, envOf, first, now, uid } from "~/lib/server/db.server";
import type { Category } from "~/lib/types";
import { slugify } from "~/lib/utils";
import type { Route } from "./+types/categories";

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request);
  const rows = await all<CategoryRow & { product_count: number }>(
    env.DB,
    "SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS product_count FROM categories c ORDER BY c.sort_order, c.created_at",
  );
  return { categories: rows.map((r) => ({ ...mapCategory(r), product_count: r.product_count })) };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  await requireAdmin(env, request);
  const body = await readJson<Partial<Category> & { ids: string[] }>(request);
  const db = env.DB;
  if (body.intent === "save") {
    const name = (body.name ?? {}) as Localized;
    const slug = slugify(body.slug || pick(name, "fr") || pick(name, "ar"));
    if (!slug) return { ok: false, error: "slug_required" };
    const clash = await first(db, "SELECT id FROM categories WHERE slug = ? AND id != ?", slug, body.id ?? "");
    if (clash) return { ok: false, error: "slug_taken" };
    if (body.id) {
      await db
        .prepare("UPDATE categories SET slug = ?, name = ?, image_url = ?, is_active = ? WHERE id = ?")
        .bind(slug, JSON.stringify(name), body.image_url ?? null, body.is_active === false ? 0 : 1, body.id)
        .run();
    } else {
      await db
        .prepare(
          "INSERT INTO categories (id, slug, name, image_url, is_active, sort_order, created_at) VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM categories), ?)",
        )
        .bind(uid(), slug, JSON.stringify(name), body.image_url ?? null, body.is_active === false ? 0 : 1, now())
        .run();
    }
  } else if (body.intent === "delete" && body.id) {
    await db.prepare("DELETE FROM categories WHERE id = ?").bind(body.id).run();
  } else if (body.intent === "reorder" && Array.isArray(body.ids)) {
    await db.batch(body.ids.map((id, i) => db.prepare("UPDATE categories SET sort_order = ? WHERE id = ?").bind(i + 1, id)));
  } else {
    return { ok: false, error: "unknown_intent" };
  }
  await bump(env, "catalog");
  return { ok: true };
}

type Editing = { id?: string; slug: string; name: Localized; image_url: string | null; is_active: boolean };

export default function Categories({ loaderData }: Route.ComponentProps) {
  const { categories } = loaderData;
  const { t, tr } = useAdmin();
  const [editing, setEditing] = useState<Editing | null>(null);
  const act = useJsonAction({ onSuccess: () => setEditing(null) });

  const move = (i: number, d: number) => {
    const ids = categories.map((c) => c.id);
    const [x] = ids.splice(i, 1);
    ids.splice(i + d, 0, x);
    act.submit({ intent: "reorder", ids });
  };

  return (
    <>
      <PageHeader
        title={t("admin.nav.categories")}
        actions={
          <Button onClick={() => setEditing({ slug: "", name: {}, image_url: null, is_active: true })}>
            <Plus className="size-4" /> {t("admin.categories.new")}
          </Button>
        }
      />
      <div className="card overflow-hidden">
        {categories.length === 0 ? (
          <EmptyState icon={<FolderTree />} title={t("admin.categories.empty")} />
        ) : (
          <table className="w-full text-sm">
            <thead className="border-b border-line bg-bg/60">
              <tr>
                <th className="w-16" />
                <th className={th}>{t("admin.name")}</th>
                <th className={th}>{t("admin.nav.products")}</th>
                <th className={th}>{t("admin.status")}</th>
                <th className="w-24" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {categories.map((c, i) => (
                <tr key={c.id}>
                  <td className="px-2">
                    <SortButtons first={i === 0} last={i === categories.length - 1} onUp={() => move(i, -1)} onDown={() => move(i, 1)} />
                  </td>
                  <td className={td}>
                    <div className="flex items-center gap-3">
                      <span className="size-10 shrink-0 overflow-hidden rounded-lg bg-bg">{c.image_url ? <img src={c.image_url} alt="" className="size-full object-cover" /> : null}</span>
                      <div>
                        <p className="font-semibold">{tr(c.name)}</p>
                        <p className="text-xs text-muted" dir="ltr">
                          /category/{c.slug}
                        </p>
                      </div>
                    </div>
                  </td>
                  <td className={`${td} tabular`}>{c.product_count}</td>
                  <td className={td}>
                    <Badge tone={c.is_active ? "green" : "gray"}>{c.is_active ? t("admin.active") : t("admin.hidden")}</Badge>
                  </td>
                  <td className="px-2">
                    <div className="flex justify-end">
                      <IconButton label={t("common.edit")} onClick={() => setEditing({ id: c.id, slug: c.slug, name: c.name, image_url: c.image_url, is_active: c.is_active })}>
                        <Pencil className="size-4" />
                      </IconButton>
                      <IconButton label={t("common.delete")} className="hover:text-red-600" onClick={() => confirm(t("admin.confirmDelete")) && act.submit({ intent: "delete", id: c.id })}>
                        <Trash2 className="size-4" />
                      </IconButton>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Modal
        open={!!editing}
        onClose={() => setEditing(null)}
        title={editing?.id ? t("common.edit") : t("admin.categories.new")}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)}>
              {t("common.cancel")}
            </Button>
            <Button loading={act.busy} onClick={() => editing && act.submit({ intent: "save", ...editing })}>
              {t("common.save")}
            </Button>
          </>
        }
      >
        {editing ? (
          <div className="grid gap-4">
            <Field label={t("admin.name")}>
              <LocalizedInput value={editing.name} onChange={(name) => setEditing({ ...editing, name, slug: editing.id ? editing.slug : slugify(name.fr || name.en || name.ar || "") })} />
            </Field>
            <Field label={t("admin.slug")}>
              <Input dir="ltr" value={editing.slug} onChange={(e) => setEditing({ ...editing, slug: e.target.value })} />
            </Field>
            <Field label={t("admin.image")}>
              <ImageField value={editing.image_url} onChange={(image_url) => setEditing({ ...editing, image_url })} aspect="aspect-square max-w-40" />
            </Field>
            <Switch checked={editing.is_active} onChange={(is_active) => setEditing({ ...editing, is_active })} label={t("admin.active")} />
          </div>
        ) : null}
      </Modal>
    </>
  );
}
