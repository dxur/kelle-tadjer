import { Plus, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { ImageList, LocalizedInput, MoneyInput, PageHeader, td, th } from "~/components/admin/kit";
import { Button, Card, CardHeader, Field, IconButton, Input, Select, Switch } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { parseLocalized, pick, type Localized } from "~/lib/i18n";
import { formatPercent } from "~/lib/money";
import { requireAdmin } from "~/lib/server/auth.server";
import { bump } from "~/lib/server/cache.server";
import type { ProductRow, VariantRow } from "~/lib/server/catalog.server";
import { all, envOf, first, now, uid } from "~/lib/server/db.server";
import type { ProductOption } from "~/lib/types";
import { safeJson, slugify } from "~/lib/utils";
import type { Route } from "./+types/product";

type VariantData = { sku: string; price: number | null; cost_price: number | null; stock: number; is_active: boolean };

type ProductForm = {
  id?: string;
  slug: string;
  sku: string;
  category_id: string;
  name: Localized;
  description: Localized;
  price: number;
  compare_price: number | null;
  cost_price: number;
  is_active: boolean;
  is_featured: boolean;
  track_stock: boolean;
  stock: number;
  images: string[];
  options: ProductOption[];
  variants: Record<string, VariantData>;
};

export async function loader({ params, request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request);
  const categories = await all<{ id: string; name: string }>(env.DB, "SELECT id, name FROM categories ORDER BY sort_order");
  const cats = categories.map((c) => ({ id: c.id, name: parseLocalized(c.name) }));
  if (params.id === "new") return { product: null, categories: cats };

  const p = await first<ProductRow>(env.DB, "SELECT * FROM products WHERE id = ?", params.id);
  if (!p) throw new Response("Not found", { status: 404 });
  const [images, variants] = await Promise.all([
    all<{ url: string }>(env.DB, "SELECT url FROM product_images WHERE product_id = ? ORDER BY sort_order", p.id),
    all<VariantRow>(env.DB, "SELECT * FROM product_variants WHERE product_id = ?", p.id),
  ]);
  const product: ProductForm = {
    id: p.id,
    slug: p.slug,
    sku: p.sku ?? "",
    category_id: p.category_id ?? "",
    name: parseLocalized(p.name),
    description: parseLocalized(p.description),
    price: p.price,
    compare_price: p.compare_price,
    cost_price: p.cost_price,
    is_active: !!p.is_active,
    is_featured: !!p.is_featured,
    track_stock: !!p.track_stock,
    stock: p.stock,
    images: images.map((i) => i.url),
    options: safeJson<ProductOption[]>(p.options, []),
    variants: Object.fromEntries(
      variants.map((v) => [v.combo, { sku: v.sku ?? "", price: v.price, cost_price: v.cost_price, stock: v.stock, is_active: !!v.is_active }]),
    ),
  };
  return { product, categories: cats };
}

export async function action({ params, request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  await requireAdmin(env, request);
  const f = await readJson<ProductForm>(request);
  const db = env.DB;

  const slug = slugify(f.slug || pick(f.name, "fr") || pick(f.name, "ar"));
  if (!slug) return { ok: false, error: "slug_required" };
  if (!Object.values(f.name ?? {}).some((v) => v?.trim())) return { ok: false, error: "name_required" };
  const clash = await first<{ id: string }>(db, "SELECT id FROM products WHERE slug = ? AND id != ?", slug, params.id);
  if (clash) return { ok: false, error: "slug_taken" };

  const options = (f.options ?? [])
    .map((o) => ({ ...o, values: o.values.filter((v) => Object.values(v.label).some(Boolean)) }))
    .filter((o) => o.values.length);
  const combos = cartesian(options).map((c) => c.map((v) => v.id).join("|"));
  const id = params.id === "new" ? uid() : params.id;
  const t = now();
  const int = (n: unknown) => Math.max(0, Math.round(Number(n) || 0));
  const fields = [
    slug,
    f.sku?.trim() || null,
    f.category_id || null,
    JSON.stringify(f.name),
    JSON.stringify(f.description ?? {}),
    int(f.price),
    f.compare_price ? int(f.compare_price) : null,
    int(f.cost_price),
    JSON.stringify(options),
    f.track_stock ? 1 : 0,
    Math.round(Number(f.stock) || 0),
    f.is_active ? 1 : 0,
    f.is_featured ? 1 : 0,
  ];

  const statements: D1PreparedStatement[] = [
    params.id === "new"
      ? db
          .prepare(
            `INSERT INTO products (slug, sku, category_id, name, description, price, compare_price, cost_price, options, track_stock, stock, is_active, is_featured, id, created_at, updated_at, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MIN(sort_order), 1) - 1 FROM products))`,
          )
          .bind(...fields, id, t, t)
      : db
          .prepare(
            `UPDATE products SET slug = ?, sku = ?, category_id = ?, name = ?, description = ?, price = ?, compare_price = ?, cost_price = ?,
             options = ?, track_stock = ?, stock = ?, is_active = ?, is_featured = ?, updated_at = ? WHERE id = ?`,
          )
          .bind(...fields, t, id),
    db.prepare("DELETE FROM product_images WHERE product_id = ?").bind(id),
    ...(f.images ?? []).slice(0, 30).map((url, i) => db.prepare("INSERT INTO product_images (id, product_id, url, sort_order) VALUES (?, ?, ?, ?)").bind(uid(), id, url, i)),
  ];
  // variants: remove combos that no longer exist, upsert the rest
  if (combos.length) {
    statements.push(db.prepare(`DELETE FROM product_variants WHERE product_id = ? AND combo NOT IN (${combos.map(() => "?").join(",")})`).bind(id, ...combos));
    for (const combo of combos) {
      const v = f.variants?.[combo];
      statements.push(
        db
          .prepare(
            `INSERT INTO product_variants (id, product_id, combo, sku, price, cost_price, stock, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(product_id, combo) DO UPDATE SET sku = excluded.sku, price = excluded.price, cost_price = excluded.cost_price, stock = excluded.stock, is_active = excluded.is_active`,
          )
          .bind(
            uid(),
            id,
            combo,
            v?.sku?.trim() || null,
            v?.price != null ? int(v.price) : null,
            v?.cost_price != null ? int(v.cost_price) : null,
            Math.round(Number(v?.stock) || 0),
            v?.is_active === false ? 0 : 1,
          ),
      );
    }
  } else {
    statements.push(db.prepare("DELETE FROM product_variants WHERE product_id = ?").bind(id));
  }
  await db.batch(statements);
  await bump(env, "catalog");
  return { ok: true, id };
}

function cartesian(options: ProductOption[]) {
  let out: Array<Array<{ id: string; optionIndex: number }>> = [[]];
  options.forEach((o, i) => {
    out = out.flatMap((c) => o.values.map((v) => [...c, { id: v.id, optionIndex: i }]));
  });
  return options.length ? out : [];
}

const shortId = () => Math.random().toString(36).slice(2, 8);

const EMPTY: ProductForm = {
  slug: "",
  sku: "",
  category_id: "",
  name: {},
  description: {},
  price: 0,
  compare_price: null,
  cost_price: 0,
  is_active: true,
  is_featured: false,
  track_stock: false,
  stock: 0,
  images: [],
  options: [],
  variants: {},
};

export default function ProductEditor({ loaderData }: Route.ComponentProps) {
  const { t, tr, money, defaultLocale } = useAdmin();
  const navigate = useNavigate();
  const [f, setF] = useState<ProductForm>(loaderData.product ?? EMPTY);
  const [slugTouched, setSlugTouched] = useState(Boolean(loaderData.product));
  const set = (patch: Partial<ProductForm>) => setF((cur) => ({ ...cur, ...patch }));
  const save = useJsonAction({
    onSuccess: (d) => {
      if (!f.id && d.ok && d.id) navigate(`/admin/products/${d.id}`, { replace: true });
    },
  });

  const combos = useMemo(() => cartesian(f.options.filter((o) => o.values.length)), [f.options]);
  const margin = f.price > 0 && f.cost_price > 0 ? (f.price - f.cost_price) / f.price : null;

  const setOption = (i: number, o: ProductOption) => set({ options: f.options.map((x, k) => (k === i ? o : x)) });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        save.submit({ ...f });
      }}
    >
      <PageHeader
        back="/admin/products"
        title={f.id ? tr(f.name) || t("admin.product") : t("admin.products.new")}
        actions={
          <>
            {f.id && f.is_active ? (
              <a href={`/product/${f.slug}`} target="_blank" rel="noreferrer" className="inline-flex h-10 items-center rounded-lg border border-line bg-surface px-4 text-sm font-semibold">
                {t("admin.view")}
              </a>
            ) : null}
            <Button type="submit" loading={save.busy}>
              {t("common.save")}
            </Button>
          </>
        }
      />

      <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
        <div className="grid content-start gap-5">
          <Card className="grid gap-4 p-5">
            <Field label={t("admin.name")}>
              <LocalizedInput
                value={f.name}
                onChange={(name) => set({ name, ...(slugTouched ? {} : { slug: slugify(name.fr || name.en || name[defaultLocale] || "") }) })}
              />
            </Field>
            <Field label={t("store.description")}>
              <LocalizedInput value={f.description} onChange={(description) => set({ description })} multiline rows={6} />
            </Field>
          </Card>

          <Card>
            <CardHeader title={t("admin.images")} description={t("admin.imagesHint")} />
            <div className="p-5">
              <ImageList value={f.images} onChange={(images) => set({ images })} />
            </div>
          </Card>

          <Card>
            <CardHeader title={t("admin.pricing")} />
            <div className="grid gap-4 p-5 sm:grid-cols-3">
              <Field label={t("admin.price")}>
                <MoneyInput value={f.price} onChange={(v) => set({ price: v ?? 0 })} />
              </Field>
              <Field label={t("admin.comparePrice")} hint={t("admin.comparePriceHint")}>
                <MoneyInput value={f.compare_price} nullable onChange={(v) => set({ compare_price: v })} />
              </Field>
              <Field label={t("admin.costPrice")} hint={t("admin.costPriceHint")}>
                <MoneyInput value={f.cost_price} onChange={(v) => set({ cost_price: v ?? 0 })} />
              </Field>
              <p className="text-sm text-muted sm:col-span-3">
                {t("admin.profitPerUnit")}: <span className="font-semibold text-fg tabular">{money(f.price - f.cost_price)}</span> · {t("admin.margin")}:{" "}
                <span className="font-semibold text-fg tabular">{formatPercent(margin, 0)}</span>
              </p>
            </div>
          </Card>

          {/* options */}
          <Card>
            <CardHeader
              title={t("admin.options")}
              description={t("admin.optionsHint")}
              actions={
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={() => set({ options: [...f.options, { id: shortId(), name: {}, values: [] }] })}
                >
                  <Plus className="size-4" /> {t("admin.addOption")}
                </Button>
              }
            />
            <div className="grid gap-4 p-5">
              {f.options.length === 0 ? <p className="text-sm text-muted">{t("admin.noOptions")}</p> : null}
              {f.options.map((o, i) => (
                <div key={o.id} className="rounded-lg border border-line p-4">
                  <div className="flex items-start gap-2">
                    <div className="flex-1">
                      <Field label={t("admin.optionName")}>
                        <LocalizedInput value={o.name} onChange={(name) => setOption(i, { ...o, name })} placeholder={t("admin.optionNamePlaceholder")} />
                      </Field>
                    </div>
                    <IconButton label={t("common.remove")} onClick={() => set({ options: f.options.filter((_, k) => k !== i) })} className="mt-7 hover:text-red-600">
                      <Trash2 className="size-4" />
                    </IconButton>
                  </div>
                  <p className="mt-4 mb-2 text-sm font-medium">{t("admin.optionValues")}</p>
                  <div className="grid gap-2">
                    {o.values.map((v, k) => (
                      <div key={v.id} className="flex items-end gap-2">
                        <div className="flex-1">
                          <LocalizedInput
                            value={v.label}
                            onChange={(label) => setOption(i, { ...o, values: o.values.map((x, j) => (j === k ? { ...x, label } : x)) })}
                          />
                        </div>
                        <input
                          type="color"
                          title={t("admin.swatch")}
                          value={v.color ?? "#ffffff"}
                          onChange={(e) => setOption(i, { ...o, values: o.values.map((x, j) => (j === k ? { ...x, color: e.target.value } : x)) })}
                          className="h-11 w-11 cursor-pointer rounded-lg border border-line bg-surface p-1"
                        />
                        {v.color ? (
                          <IconButton label="no color" onClick={() => setOption(i, { ...o, values: o.values.map((x, j) => (j === k ? { ...x, color: undefined } : x)) })} className="mb-1">
                            <X className="size-4" />
                          </IconButton>
                        ) : null}
                        <IconButton label={t("common.remove")} onClick={() => setOption(i, { ...o, values: o.values.filter((_, j) => j !== k) })} className="mb-1 hover:text-red-600">
                          <Trash2 className="size-4" />
                        </IconButton>
                      </div>
                    ))}
                    <Button type="button" size="sm" variant="ghost" className="justify-self-start" onClick={() => setOption(i, { ...o, values: [...o.values, { id: shortId(), label: {} }] })}>
                      <Plus className="size-4" /> {t("admin.addValue")}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </Card>

          {combos.length ? (
            <Card>
              <CardHeader title={t("admin.variants")} description={t("admin.variantsHint")} />
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-line bg-bg/60">
                    <tr>
                      <th className={th}>{t("admin.variant")}</th>
                      <th className={th}>SKU</th>
                      <th className={th}>{t("admin.price")}</th>
                      <th className={th}>{t("admin.costPrice")}</th>
                      {f.track_stock ? <th className={th}>{t("admin.stock")}</th> : null}
                      <th className={th}>{t("admin.active")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {combos.map((c) => {
                      const key = c.map((x) => x.id).join("|");
                      const v = f.variants[key] ?? { sku: "", price: null, cost_price: null, stock: 0, is_active: true };
                      const setV = (patch: Partial<VariantData>) => set({ variants: { ...f.variants, [key]: { ...v, ...patch } } });
                      const label = c.map((x) => tr(f.options[x.optionIndex].values.find((val) => val.id === x.id)?.label)).join(" / ");
                      return (
                        <tr key={key}>
                          <td className={`${td} font-medium whitespace-nowrap`}>{label}</td>
                          <td className="px-2 py-2">
                            <Input dir="ltr" value={v.sku} placeholder={f.sku || f.slug.toUpperCase()} onChange={(e) => setV({ sku: e.target.value })} className="min-w-32" />
                          </td>
                          <td className="px-2 py-2">
                            <div className="min-w-32">
                              <MoneyInput value={v.price} nullable placeholder={String(f.price / 100)} onChange={(price) => setV({ price })} />
                            </div>
                          </td>
                          <td className="px-2 py-2">
                            <div className="min-w-32">
                              <MoneyInput value={v.cost_price} nullable placeholder={String(f.cost_price / 100)} onChange={(cost_price) => setV({ cost_price })} />
                            </div>
                          </td>
                          {f.track_stock ? (
                            <td className="px-2 py-2">
                              <Input type="number" value={v.stock} onChange={(e) => setV({ stock: Number(e.target.value) })} className="w-24" />
                            </td>
                          ) : null}
                          <td className="px-4">
                            <Switch checked={v.is_active} onChange={(is_active) => setV({ is_active })} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>
          ) : null}
        </div>

        <div className="grid content-start gap-5">
          <Card className="grid gap-4 p-5">
            <Switch checked={f.is_active} onChange={(is_active) => set({ is_active })} label={t("admin.active")} description={t("admin.activeHint")} />
            <Switch checked={f.is_featured} onChange={(is_featured) => set({ is_featured })} label={t("admin.featured")} description={t("admin.featuredHint")} />
          </Card>
          <Card className="grid gap-4 p-5">
            <Field label={t("admin.category")}>
              <Select value={f.category_id} onChange={(e) => set({ category_id: e.target.value })}>
                <option value="">—</option>
                {loaderData.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {tr(c.name)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={t("admin.slug")} hint={`/product/${f.slug || "…"}`}>
              <Input
                dir="ltr"
                value={f.slug}
                onChange={(e) => {
                  setSlugTouched(true);
                  set({ slug: e.target.value });
                }}
              />
            </Field>
            <Field label="SKU" hint={t("admin.skuHint")}>
              <Input dir="ltr" value={f.sku} onChange={(e) => set({ sku: e.target.value })} />
            </Field>
          </Card>
          <Card className="grid gap-4 p-5">
            <Switch checked={f.track_stock} onChange={(track_stock) => set({ track_stock })} label={t("admin.trackStock")} description={t("admin.trackStockHint")} />
            {f.track_stock && !combos.length ? (
              <Field label={t("admin.stock")}>
                <Input type="number" value={f.stock} onChange={(e) => set({ stock: Number(e.target.value) })} />
              </Field>
            ) : null}
          </Card>
        </div>
      </div>
    </form>
  );
}

