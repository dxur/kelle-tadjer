import { parseLocalized, pick, type Locale } from "../i18n";
import type { Category, ProductCard, ProductOption, PublicProduct, Region, Variant } from "../types";
import { safeJson } from "../utils";
import { cached } from "./cache.server";
import { bool, type AppEnv } from "./db.server";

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
