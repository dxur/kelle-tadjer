import { Plus, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { ImageList, LocalizedInput, MoneyInput, PageHeader, td, th } from "~/components/admin/kit";
import { Button, Card, CardHeader, Field, IconButton, Input, Select, Switch } from "~/components/ui";
import { readJson, useAdmin, useJsonAction, type ActionResult } from "~/lib/admin";
import { parseLocalized } from "~/lib/i18n";
import { formatPercent } from "~/lib/money";
import { requireAdmin } from "~/lib/server/auth.server";
import { loadProductForm, saveProduct, type ProductForm, type VariantData } from "~/lib/server/catalog.server";
import { all, envOf } from "~/lib/server/db.server";
import type { ProductOption } from "~/lib/types";
import { slugify } from "~/lib/utils";
import type { Route } from "./+types/product";

export async function loader({ params, request, context }: Route.LoaderArgs) {
  const env = envOf(context);
  await requireAdmin(env, request, "catalog.manage");
  const categories = await all<{ id: string; name: string }>(env.DB, "SELECT id, name FROM categories ORDER BY sort_order");
  const cats = categories.map((c) => ({ id: c.id, name: parseLocalized(c.name) }));
  if (params.id === "new") return { product: null, categories: cats };

  const product = await loadProductForm(env, params.id);
  if (!product) throw new Response("Not found", { status: 404 });
  return { product, categories: cats };
}

export async function action({ params, request, context }: Route.ActionArgs): Promise<ActionResult> {
  const env = envOf(context);
  await requireAdmin(env, request, "catalog.manage");
  const f = await readJson<ProductForm>(request);
  return saveProduct(env, params.id, f);
}

/** Option-value combinations for the variant table (same grouping as cartesian in catalog.server.ts). */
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

