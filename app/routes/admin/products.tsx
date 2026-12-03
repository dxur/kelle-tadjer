import { Copy, Eye, EyeOff, Package, Plus, Search, Star, Trash2 } from "lucide-react";
import { Form, Link, useSubmit } from "react-router";
import { PageHeader, SortButtons, td, th } from "~/components/admin/kit";
import { Badge, EmptyState, IconButton, Input, Select } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { parseLocalized } from "~/lib/i18n";
import { formatPercent } from "~/lib/money";
import { requireAdmin } from "~/lib/server/auth.server";
import { bump } from "~/lib/server/cache.server";
import { all, envOf, first, now, uid } from "~/lib/server/db.server";
import { thumbUrl } from "~/lib/images";
import { getSettings } from "~/lib/server/settings.server";
import { addDays, cn, dayKey } from "~/lib/utils";
import type { Route } from "./+types/products";

type Row = {
  id: string;
  slug: string;
  sku: string | null;
  name: string;
  price: number;
  compare_price: number | null;
  cost_price: number;
  is_active: number;
  is_featured: number;
  track_stock: number;
  stock: number;
  category_name: string | null;
  image: string | null;
  variant_count: number;
  variant_stock: number | null;
  sold_30d: number;
  delivered_30d: number;
  orders_30d: number;
  visitors_30d: number;
  carts_30d: number;
};

export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, "catalog.manage");
  const url = new URL(request.url);
  const q = url.searchParams.get("q")?.trim() ?? "";
  const category = url.searchParams.get("category") ?? "";
  const status = url.searchParams.get("status") ?? "";
  const where: string[] = [];
  const args: string[] = [];
  if (q) {
    where.push("(p.name LIKE ? OR p.slug LIKE ? OR p.sku LIKE ?)");
    args.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (category) {
    where.push("p.category_id = ?");
    args.push(category);
  }
  if (status === "active") where.push("p.is_active = 1");
  if (status === "hidden") where.push("p.is_active = 0");
  if (status === "featured") where.push("p.is_featured = 1");
  if (status === "low") where.push("p.track_stock = 1 AND COALESCE((SELECT SUM(stock) FROM product_variants v WHERE v.product_id = p.id), p.stock) <= 5");
  const since = Date.now() - 30 * 86_400_000;
  const sinceDay = addDays(dayKey(Date.now(), (await getSettings(env)).timezone), -29);

  const [rows, categories] = await Promise.all([
    all<Row>(
      env.DB,
      `SELECT p.id, p.slug, p.sku, p.name, p.price, p.compare_price, p.cost_price, p.is_active, p.is_featured, p.track_stock, p.stock,
         c.name AS category_name,
         (SELECT url FROM product_images i WHERE i.product_id = p.id ORDER BY sort_order LIMIT 1) AS image,
         (SELECT COUNT(*) FROM product_variants v WHERE v.product_id = p.id) AS variant_count,
         (SELECT SUM(stock) FROM product_variants v WHERE v.product_id = p.id) AS variant_stock,
         (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id
            WHERE oi.product_id = p.id AND o.created_at >= ${since} AND o.status != 'cancelled') AS sold_30d,
         (SELECT COALESCE(SUM(oi.quantity), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id
            WHERE oi.product_id = p.id AND o.created_at >= ${since} AND o.status = 'delivered') AS delivered_30d,
         (SELECT COUNT(DISTINCT oi.order_id) FROM order_items oi JOIN orders o ON o.id = oi.order_id
            WHERE oi.product_id = p.id AND o.created_at >= ${since} AND o.source = 'store') AS orders_30d,
         (SELECT COALESCE(SUM(value), 0) FROM daily_stats s WHERE s.scope = 'product:' || p.id AND s.metric = 'visitors' AND s.day >= ?) AS visitors_30d,
         (SELECT COALESCE(SUM(value), 0) FROM daily_stats s WHERE s.scope = 'product:' || p.id AND s.metric = 'add_to_cart' AND s.day >= ?) AS carts_30d
       FROM products p LEFT JOIN categories c ON c.id = p.category_id
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY p.sort_order, p.created_at DESC`,
      sinceDay,
      sinceDay,
      ...args,
    ),
    all<{ id: string; name: string }>(env.DB, "SELECT id, name FROM categories ORDER BY sort_order"),
  ]);
  return {
    rows: rows.map((r) => ({ ...r, name: parseLocalized(r.name), category_name: r.category_name ? parseLocalized(r.category_name) : null })),
    categories: categories.map((c) => ({ id: c.id, name: parseLocalized(c.name) })),
    filters: { q, category, status },
    canReorder: !q && !category && !status,
  };
}

export async function action({ request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  await requireAdmin(env, request, "catalog.manage");
  const body = await readJson<{ id: string; ids: string[]; value: boolean }>(request);
  const db = env.DB;
  switch (body.intent) {
    case "reorder": {
      const ids = Array.isArray(body.ids) ? body.ids : [];
      await db.batch(ids.map((id, i) => db.prepare("UPDATE products SET sort_order = ? WHERE id = ?").bind(i + 1, id)));
      break;
    }
    case "toggle-active":
      await db.prepare("UPDATE products SET is_active = ?, updated_at = ? WHERE id = ?").bind(body.value ? 1 : 0, now(), body.id).run();
      break;
    case "toggle-featured":
      await db.prepare("UPDATE products SET is_featured = ?, updated_at = ? WHERE id = ?").bind(body.value ? 1 : 0, now(), body.id).run();
      break;
    case "delete":
      await db.prepare("DELETE FROM products WHERE id = ?").bind(body.id).run();
      break;
    case "duplicate": {
      const p = await first<Record<string, unknown>>(db, "SELECT * FROM products WHERE id = ?", body.id);
      if (!p) return { ok: false, error: "not_found" };
      const id = uid();
      const t = now();
      const slug = `${p.slug}-copy-${Math.random().toString(36).slice(2, 6)}`;
      await db.batch([
        db
          .prepare(
            `INSERT INTO products (id, slug, sku, category_id, name, description, price, compare_price, cost_price, options, track_stock, stock, is_active, is_featured, sort_order, created_at, updated_at)
             SELECT ?, ?, sku, category_id, name, description, price, compare_price, cost_price, options, track_stock, stock, 0, 0, sort_order, ?, ? FROM products WHERE id = ?`,
          )
          .bind(id, slug, t, t, body.id),
        db.prepare("INSERT INTO product_images (id, product_id, url, sort_order) SELECT lower(hex(randomblob(16))), ?, url, sort_order FROM product_images WHERE product_id = ?").bind(id, body.id),
        db
          .prepare(
            "INSERT INTO product_variants (id, product_id, combo, sku, price, cost_price, stock, is_active) SELECT lower(hex(randomblob(16))), ?, combo, sku, price, cost_price, stock, is_active FROM product_variants WHERE product_id = ?",
          )
          .bind(id, body.id),
      ]);
      await bump(env, "catalog");
      return { ok: true, id };
    }
    default:
      return { ok: false, error: "unknown_intent" };
  }
  await bump(env, "catalog");
  return { ok: true };
}

export default function Products({ loaderData }: Route.ComponentProps) {
  const { rows, categories, filters, canReorder } = loaderData;
  const { t, money, tr } = useAdmin();
  const act = useJsonAction({ success: "" });
  const submit = useSubmit();

  const move = (i: number, d: number) => {
    const ids = rows.map((r) => r.id);
    const [x] = ids.splice(i, 1);
    ids.splice(i + d, 0, x);
    act.submit({ intent: "reorder", ids });
  };

  return (
    <>
      <PageHeader
        title={t("admin.nav.products")}
        description={t("admin.results", { count: rows.length })}
        actions={
          <Link to="/admin/products/new" className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-on-primary">
            <Plus className="size-4" /> {t("admin.products.new")}
          </Link>
        }
      />
      <Form method="get" className="card mb-4 flex flex-wrap gap-2 p-3" onChange={(e) => (e.target as HTMLElement).tagName === "SELECT" && submit(e.currentTarget, { replace: true })}>
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 size-4 -translate-y-1/2 text-muted [inset-inline-start:0.75rem]" />
          <Input name="q" type="search" defaultValue={filters.q} placeholder={t("admin.products.search")} className="ps-9" />
        </div>
        <Select name="category" defaultValue={filters.category} className="w-auto">
          <option value="">{t("admin.allCategories")}</option>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {tr(c.name)}
            </option>
          ))}
        </Select>
        <Select name="status" defaultValue={filters.status} className="w-auto">
          <option value="">{t("admin.all")}</option>
          <option value="active">{t("admin.active")}</option>
          <option value="hidden">{t("admin.hidden")}</option>
          <option value="featured">{t("admin.featured")}</option>
          <option value="low">{t("admin.lowStock")}</option>
        </Select>
      </Form>

      <div className="card overflow-hidden">
        {rows.length === 0 ? (
          <EmptyState icon={<Package />} title={t("admin.products.empty")} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-line bg-bg/60">
                <tr>
                  {canReorder ? <th className="w-16" /> : null}
                  <th className={th}>{t("admin.product")}</th>
                  <th className={th}>{t("admin.price")}</th>
                  <th className={cn(th, "hidden md:table-cell")}>{t("admin.margin")}</th>
                  <th className={th}>{t("admin.stock")}</th>
                  <th className={cn(th, "hidden lg:table-cell")}>{t("admin.products.visitors30")}</th>
                  <th className={cn(th, "hidden lg:table-cell")}>{t("admin.sold30")}</th>
                  <th className={th}>{t("admin.status")}</th>
                  <th className="w-32" />
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((p, i) => {
                  const stock = p.variant_count ? (p.variant_stock ?? 0) : p.stock;
                  const margin = p.price > 0 && p.cost_price > 0 ? (p.price - p.cost_price) / p.price : null;
                  return (
                    <tr key={p.id} className="hover:bg-bg/60">
                      {canReorder ? (
                        <td className="px-2">
                          <SortButtons first={i === 0} last={i === rows.length - 1} onUp={() => move(i, -1)} onDown={() => move(i, 1)} />
                        </td>
                      ) : null}
                      <td className={td}>
                        <Link to={`/admin/products/${p.id}`} className="flex items-center gap-3">
                          <span className="size-11 shrink-0 overflow-hidden rounded-lg bg-bg">{p.image ? <img src={thumbUrl(p.image)!} alt="" className="size-full object-cover" loading="lazy" /> : null}</span>
                          <span className="min-w-0">
                            <span className="block font-semibold hover:underline">{tr(p.name)}</span>
                            <span className="text-xs text-muted">
                              {p.category_name ? tr(p.category_name) : "—"}
                              {p.variant_count ? ` · ${t("admin.variantsCount", { count: p.variant_count })}` : ""}
                            </span>
                          </span>
                        </Link>
                      </td>
                      <td className={cn(td, "whitespace-nowrap tabular")}>
                        <span className="font-semibold">{money(p.price)}</span>
                        {p.compare_price ? <span className="ms-1 text-xs text-muted line-through">{money(p.compare_price)}</span> : null}
                      </td>
                      <td className={cn(td, "hidden text-xs md:table-cell tabular")}>{margin == null ? "—" : `${(margin * 100).toFixed(0)}%`}</td>
                      <td className={cn(td, "tabular")}>
                        {p.track_stock ? <Badge tone={stock <= 0 ? "red" : stock <= 5 ? "amber" : "gray"}>{stock}</Badge> : <span className="text-muted">∞</span>}
                      </td>
                      <td className={cn(td, "hidden text-xs lg:table-cell tabular")}>
                        <span className="font-semibold">{p.visitors_30d}</span>
                        {p.visitors_30d ? <span className="text-muted"> · {formatPercent(p.orders_30d / p.visitors_30d)}</span> : null}
                        {p.carts_30d ? <span className="block text-muted">{t("admin.products.cartAdds", { count: p.carts_30d })}</span> : null}
                      </td>
                      <td className={cn(td, "hidden text-xs lg:table-cell tabular")}>
                        <span className="font-semibold">{p.sold_30d}</span>
                        <span className="text-muted"> · {t("admin.deliveredShort", { count: p.delivered_30d })}</span>
                      </td>
                      <td className={td}>
                        <div className="flex flex-wrap gap-1">
                          <Badge tone={p.is_active ? "green" : "gray"}>{p.is_active ? t("admin.active") : t("admin.hidden")}</Badge>
                          {p.is_featured ? <Badge tone="violet">{t("admin.featured")}</Badge> : null}
                        </div>
                      </td>
                      <td className="px-2">
                        <div className="flex justify-end">
                          <IconButton label={t("admin.featured")} onClick={() => act.submit({ intent: "toggle-featured", id: p.id, value: !p.is_featured })}>
                            <Star className={cn("size-4", p.is_featured && "fill-amber-400 text-amber-500")} />
                          </IconButton>
                          <IconButton label={p.is_active ? t("admin.hide") : t("admin.show")} onClick={() => act.submit({ intent: "toggle-active", id: p.id, value: !p.is_active })}>
                            {p.is_active ? <Eye className="size-4" /> : <EyeOff className="size-4" />}
                          </IconButton>
                          <IconButton label={t("admin.duplicate")} onClick={() => act.submit({ intent: "duplicate", id: p.id })}>
                            <Copy className="size-4" />
                          </IconButton>
                          <IconButton label={t("common.delete")} onClick={() => confirm(t("admin.confirmDelete")) && act.submit({ intent: "delete", id: p.id })} className="hover:text-red-600">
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
      {!canReorder && rows.length > 1 ? <p className="mt-2 text-xs text-muted">{t("admin.products.reorderHint")}</p> : null}
    </>
  );
}
