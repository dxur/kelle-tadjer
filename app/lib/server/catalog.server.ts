import { parseLocalized, pick, type Locale, type Localized } from "../i18n";
import type { Category, ProductCard, ProductOption, PublicProduct, Region, Variant } from "../types";
import { safeJson, slugify } from "../utils";
import { bump, cached } from "./cache.server";
import { all, bool, first, now, uid, type AppEnv } from "./db.server";

export type ProductRow = {
  id: string;
  slug: string;
  sku: string | null;
  category_id: string | null;
  name: string;
  description: string;
  price: number;
  compare_price: number | null;
  cost_price: number;
  options: string;
  track_stock: number;
  stock: number;
  is_active: number;
  is_featured: number;
  sort_order: number;
  created_at: number;
  updated_at: number;
};

export type CategoryRow = Omit<Category, "name" | "is_active"> & { name: string; is_active: number; created_at: number };
export type RegionRow = Omit<Region, "name" | "home_enabled" | "desk_enabled" | "is_active"> & {
  name: string;
  home_enabled: number;
  desk_enabled: number;
  is_active: number;
};
export type VariantRow = Omit<Variant, "is_active"> & { product_id: string; is_active: number };

export const mapCategory = (r: CategoryRow): Category => ({
  id: r.id,
  slug: r.slug,
  name: parseLocalized(r.name),
  image_url: r.image_url,
  sort_order: r.sort_order,
  is_active: bool(r.is_active),
});

export const mapRegion = (r: RegionRow): Region => ({
  ...r,
  name: parseLocalized(r.name),
  home_enabled: bool(r.home_enabled),
  desk_enabled: bool(r.desk_enabled),
  is_active: bool(r.is_active),
});

export const mapVariant = (r: VariantRow): Variant => ({
  id: r.id,
  combo: r.combo,
  sku: r.sku,
  price: r.price,
  cost_price: r.cost_price,
  stock: r.stock,
  is_active: bool(r.is_active),
});

// ───────── public (cached) ─────────

export function getCatalog(env: AppEnv) {
  return cached(env, "catalog", "home", async () => {
    const db = env.DB;
    const [cats, prods, imgs, stock] = await db.batch([
      db.prepare("SELECT * FROM categories WHERE is_active = 1 ORDER BY sort_order, created_at"),
      db.prepare(
        `SELECT id, slug, name, price, compare_price, category_id, is_featured, track_stock, stock
         FROM products WHERE is_active = 1 ORDER BY sort_order, created_at DESC`,
      ),
      db.prepare(
        `SELECT product_id, url FROM (
           SELECT product_id, url, ROW_NUMBER() OVER (PARTITION BY product_id ORDER BY sort_order) AS rn
           FROM product_images) WHERE rn <= 2`,
      ),
      db.prepare(
        "SELECT product_id, SUM(stock) AS s, COUNT(*) AS n FROM product_variants WHERE is_active = 1 GROUP BY product_id",
      ),
    ]);
    const images = new Map<string, string[]>();
    for (const r of imgs.results as Array<{ product_id: string; url: string }>) {
      const list = images.get(r.product_id) ?? [];
      list.push(r.url);
      images.set(r.product_id, list);
    }
    const variantStock = new Map(
      (stock.results as Array<{ product_id: string; s: number; n: number }>).map((r) => [r.product_id, r]),
    );
    const products: ProductCard[] = (prods.results as ProductRow[]).map((p) => {
      const v = variantStock.get(p.id);
      const inStock = !p.track_stock || (v && v.n > 0 ? v.s > 0 : p.stock > 0);
      const [image = null, image2 = null] = images.get(p.id) ?? [];
      return {
        id: p.id,
        slug: p.slug,
        name: parseLocalized(p.name),
        price: p.price,
        compare_price: p.compare_price,
        category_id: p.category_id,
        is_featured: bool(p.is_featured),
        image,
        image2,
        in_stock: inStock,
      };
    });
    return { categories: (cats.results as CategoryRow[]).map(mapCategory), products };
  });
}

async function loadProduct(env: AppEnv, where: "slug" | "id", value: string, includeInactive = false) {
  const p = await env.DB.prepare(
    `SELECT * FROM products WHERE ${where} = ? ${includeInactive ? "" : "AND is_active = 1"}`,
  )
    .bind(value)
    .first<ProductRow>();
  if (!p) return null;
  const [imgs, vars] = await env.DB.batch([
    env.DB.prepare("SELECT url FROM product_images WHERE product_id = ? ORDER BY sort_order").bind(p.id),
    env.DB.prepare("SELECT * FROM product_variants WHERE product_id = ?").bind(p.id),
  ]);
  return { row: p, images: (imgs.results as Array<{ url: string }>).map((i) => i.url), variants: vars.results as VariantRow[] };
}

export function toPublicProduct(data: NonNullable<Awaited<ReturnType<typeof loadProduct>>>): PublicProduct {
  const p = data.row;
  return {
    id: p.id,
    slug: p.slug,
    sku: p.sku,
    category_id: p.category_id,
    name: parseLocalized(p.name),
    description: parseLocalized(p.description),
    price: p.price,
    compare_price: p.compare_price,
    options: safeJson<ProductOption[]>(p.options, []),
    variants: data.variants.map(mapVariant).map(({ cost_price: _c, ...v }) => v),
    track_stock: bool(p.track_stock),
    stock: p.stock,
    is_featured: bool(p.is_featured),
    images: data.images,
  };
}

export function getProductBySlug(env: AppEnv, slug: string) {
  return cached(env, "catalog", `product:${slug}`, async () => {
    const data = await loadProduct(env, "slug", slug);
    return data ? toPublicProduct(data) : null;
  });
}

export function getProductById(env: AppEnv, id: string) {
  return cached(env, "catalog", `product-id:${id}`, async () => {
    const data = await loadProduct(env, "id", id);
    return data ? toPublicProduct(data) : null;
  });
}

export function getRegions(env: AppEnv) {
  return cached(env, "catalog", "regions", async () => {
    const r = await env.DB.prepare("SELECT * FROM regions WHERE is_active = 1 ORDER BY sort_order, code").all<RegionRow>();
    return r.results.map(mapRegion);
  });
}

// ───────── pricing helpers shared with order creation ─────────

export function variantLabel(product: Pick<PublicProduct, "options">, combo: string[], locale: Locale) {
  const labels: string[] = [];
  product.options.forEach((opt, i) => {
    const value = opt.values.find((v) => v.id === combo[i]);
    if (value) labels.push(`${pick(opt.name, locale)}: ${pick(value.label, locale)}`);
  });
  return labels.join(" | ") || null;
}

// ───────── admin writes: products and categories (used by the admin screens and MCP tools) ─────────

export type VariantData = { sku: string; price: number | null; cost_price: number | null; stock: number; is_active: boolean };

/** The product editor's form. Money is in minor units; variants are keyed by option-value combo. */
export type ProductForm = {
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

export type SaveResult = { ok: true; id: string } | { ok: false; error: string };

/** A product loaded the way the editor shows it, or null when it does not exist. */
export async function loadProductForm(env: AppEnv, id: string): Promise<ProductForm | null> {
  const p = await first<ProductRow>(env.DB, "SELECT * FROM products WHERE id = ?", id);
  if (!p) return null;
  const [images, variants] = await Promise.all([
    all<{ url: string }>(env.DB, "SELECT url FROM product_images WHERE product_id = ? ORDER BY sort_order", p.id),
    all<VariantRow>(env.DB, "SELECT * FROM product_variants WHERE product_id = ?", p.id),
  ]);
  return {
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
}

/** Create (id "new") or replace a product from the editor's form, with its variant rows. Bumps the catalog cache. */
export async function saveProduct(env: AppEnv, id: string, f: ProductForm): Promise<SaveResult> {
  const db = env.DB;
  const isNew = id === "new";

  const slug = slugify(f.slug || pick(f.name, "fr") || pick(f.name, "ar"));
  if (!slug) return { ok: false, error: "slug_required" };
  if (!Object.values(f.name ?? {}).some((v) => v?.trim())) return { ok: false, error: "name_required" };
  const clash = await first<{ id: string }>(db, "SELECT id FROM products WHERE slug = ? AND id != ?", slug, id);
  if (clash) return { ok: false, error: "slug_taken" };

  const options = (f.options ?? [])
    .map((o) => ({ ...o, values: o.values.filter((v) => Object.values(v.label).some(Boolean)) }))
    .filter((o) => o.values.length);
  const combos = cartesian(options).map((c) => c.map((v) => v.id).join("|"));
  const pid = isNew ? uid() : id;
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
    isNew
      ? db
          .prepare(
            `INSERT INTO products (slug, sku, category_id, name, description, price, compare_price, cost_price, options, track_stock, stock, is_active, is_featured, id, created_at, updated_at, sort_order)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MIN(sort_order), 1) - 1 FROM products))`,
          )
          .bind(...fields, pid, t, t)
      : db
          .prepare(
            `UPDATE products SET slug = ?, sku = ?, category_id = ?, name = ?, description = ?, price = ?, compare_price = ?, cost_price = ?,
             options = ?, track_stock = ?, stock = ?, is_active = ?, is_featured = ?, updated_at = ? WHERE id = ?`,
          )
          .bind(...fields, t, pid),
    db.prepare("DELETE FROM product_images WHERE product_id = ?").bind(pid),
    ...(f.images ?? []).slice(0, 30).map((url, i) => db.prepare("INSERT INTO product_images (id, product_id, url, sort_order) VALUES (?, ?, ?, ?)").bind(uid(), pid, url, i)),
  ];
  // variants: remove combos that no longer exist, upsert the rest
  if (combos.length) {
    statements.push(db.prepare(`DELETE FROM product_variants WHERE product_id = ? AND combo NOT IN (${combos.map(() => "?").join(",")})`).bind(pid, ...combos));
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
            pid,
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
    statements.push(db.prepare("DELETE FROM product_variants WHERE product_id = ?").bind(pid));
  }
  await db.batch(statements);
  await bump(env, "catalog");
  return { ok: true, id: pid };
}

/** Every combination of option values, as arrays of { id, optionIndex }. */
export function cartesian(options: ProductOption[]) {
  let out: Array<Array<{ id: string; optionIndex: number }>> = [[]];
  options.forEach((o, i) => {
    out = out.flatMap((c) => o.values.map((v) => [...c, { id: v.id, optionIndex: i }]));
  });
  return options.length ? out : [];
}

export type CategoryInput = { id?: string; name?: Localized; slug?: string; image_url?: string | null; is_active?: boolean };

/** Create (no id) or update a category. Bumps the catalog cache. */
export async function saveCategory(env: AppEnv, input: CategoryInput): Promise<SaveResult> {
  const db = env.DB;
  const name = (input.name ?? {}) as Localized;
  const slug = slugify(input.slug || pick(name, "fr") || pick(name, "ar"));
  if (!slug) return { ok: false, error: "slug_required" };
  const clash = await first(db, "SELECT id FROM categories WHERE slug = ? AND id != ?", slug, input.id ?? "");
  if (clash) return { ok: false, error: "slug_taken" };
  let id = input.id;
  if (id) {
    await db
      .prepare("UPDATE categories SET slug = ?, name = ?, image_url = ?, is_active = ? WHERE id = ?")
      .bind(slug, JSON.stringify(name), input.image_url ?? null, input.is_active === false ? 0 : 1, id)
      .run();
  } else {
    id = uid();
    await db
      .prepare(
        "INSERT INTO categories (id, slug, name, image_url, is_active, sort_order, created_at) VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM categories), ?)",
      )
      .bind(id, slug, JSON.stringify(name), input.image_url ?? null, input.is_active === false ? 0 : 1, now())
      .run();
  }
  await bump(env, "catalog");
  return { ok: true, id };
}
