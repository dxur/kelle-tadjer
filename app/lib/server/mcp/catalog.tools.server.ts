/**
 * MCP tools for the product catalog: categories, products and their variants.
 * Money is in DZD major units on the way in and out (3900 = 3,900 DZD); D1 keeps minor units.
 * Writes go through the same functions as the admin screens (saveProduct, saveCategory), so the
 * slug, variant and cache rules are the same. Every tool needs catalog.manage.
 */
import { can } from "../../permissions";
import { parseLocalized, pick, type Locale, type Localized } from "../../i18n";
import { all, first } from "../db.server";
import { bump } from "../cache.server";
import {
  loadProductForm,
  saveCategory,
  saveProduct,
  variantLabel,
  type CategoryRow,
  type ProductForm,
  type ProductRow,
  type VariantRow,
} from "../catalog.server";
import type { ProductOption } from "../../types";
import { safeJson } from "../../utils";
import {
  bool,
  fail,
  int,
  localName,
  localized,
  LOCALIZED_SCHEMA,
  maj,
  moneyMinor,
  required,
  str,
  type Args,
  type Tool,
  type ToolContext,
} from "./args.server";

// ───────── helpers ─────────

const hasText = (l: Localized | undefined): l is Localized => !!l && Object.values(l).some((t) => t?.trim());

/** Option and value ids: the same generator the product editor uses. */
const newId = () => Math.random().toString(36).slice(2, 8);

/** Absent → undefined (leave as is); null or "" → null (clear); otherwise the trimmed text. */
function textArg(a: Args, k: string, max: number): string | null | undefined {
  if (a[k] === null || a[k] === "") return null;
  return str(a, k, max);
}

function urlArg(a: Args, k: string): string | null | undefined {
  const s = textArg(a, k, 2000);
  if (s && !/^(https?:\/\/|\/)/.test(s)) fail(`${k} must be an http(s) URL or a path starting with /`);
  return s;
}

function imagesArg(v: unknown): string[] {
  if (!Array.isArray(v)) fail("images must be an array of URLs");
  if (v.length > 30) fail("at most 30 images per product");
  return v.map((u, i) => {
    const s = typeof u === "string" ? u.trim() : "";
    if (!s || s.length > 2000 || !/^(https?:\/\/|\/)/.test(s)) fail(`images[${i}] must be an http(s) URL or a path starting with /`);
    return s;
  });
}

type OptionIn = { name: Localized; values: Localized[] };

function optionsArg(a: Args, locale: Locale): OptionIn[] | undefined {
  const v = a.options;
  if (v === undefined) return undefined;
  if (v === null) return [];
  if (!Array.isArray(v)) fail("options must be an array");
  if (v.length > 10) fail("at most 10 options per product");
  return v.map((o, i) => {
    if (!o || typeof o !== "object" || Array.isArray(o)) fail(`options[${i}] must be an object with name and values`);
    const row = o as Args;
    const name = localized(row, "name", locale, 100);
    if (!hasText(name)) fail(`options[${i}].name is required`);
    if (!Array.isArray(row.values)) fail(`options[${i}].values must be an array`);
    if (row.values.length > 50) fail(`options[${i}]: at most 50 values`);
    const values = row.values.map((x: unknown, k: number) => {
      const label = localized({ label: x }, "label", locale, 100);
      if (!hasText(label)) fail(`options[${i}].values[${k}] needs a label`);
      return label;
    });
    return { name, values };
  });
}

/**
 * Builds the option list for a save. An option or value whose text matches a stored one (any
 * language, case-insensitive) keeps its id and colour, so existing variant rows survive.
 */
function mergeOptions(existing: ProductOption[], wanted: OptionIn[]): ProductOption[] {
  const words = (l: Localized) => Object.values(l).flatMap((t) => (t?.trim() ? [t.trim().toLowerCase()] : []));
  const same = (x: Localized, y: Localized) => {
    const wy = words(y);
    return words(x).some((t) => wy.includes(t));
  };
  const used = new Set<string>();
  return wanted.map((o) => {
    const old = existing.find((e) => !used.has(e.id) && same(e.name, o.name));
    if (old) used.add(old.id);
    const oldValues = old ? [...old.values] : [];
    return {
      id: old?.id ?? newId(),
      name: o.name,
      values: o.values.map((label) => {
        const hit = oldValues.findIndex((v) => same(v.label, label));
        const prev = hit >= 0 ? oldValues.splice(hit, 1)[0] : undefined;
        return { id: prev?.id ?? newId(), label, ...(prev?.color ? { color: prev.color } : {}) };
      }),
    };
  });
}

async function productIdOf(ctx: ToolContext, ref: string): Promise<string> {
  const row = await first<{ id: string }>(ctx.env.DB, "SELECT id FROM products WHERE id = ? OR slug = ? ORDER BY (id = ?) DESC LIMIT 1", ref, ref, ref);
  if (!row) fail("product not found");
  return row.id;
}

function categoryOut(r: CategoryRow & { product_count: number }, locale: Locale) {
  const name = parseLocalized(r.name);
  return {
    id: r.id,
    slug: r.slug,
    name: pick(name, locale),
    name_i18n: name,
    image_url: r.image_url,
    active: r.is_active === 1,
    sort_order: r.sort_order,
    product_count: r.product_count,
  };
}

/** One product in full, as get_product returns it. Cost fields only with finance.view. */
async function productDetail(ctx: ToolContext, id: string) {
  const { env, admin, settings } = ctx;
  const locale = settings.defaultLocale;
  const p = await first<ProductRow & { cat_name: string | null }>(
    env.DB,
    "SELECT p.*, c.name AS cat_name FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ?",
    id,
  );
  if (!p) fail("product not found");
  const [images, variants] = await Promise.all([
    all<{ url: string }>(env.DB, "SELECT url FROM product_images WHERE product_id = ? ORDER BY sort_order", id),
    all<VariantRow>(env.DB, "SELECT * FROM product_variants WHERE product_id = ? ORDER BY rowid", id),
  ]);
  const finance = can(admin, "finance.view");
  const options = safeJson<ProductOption[]>(p.options, []);
  return {
    id: p.id,
    slug: p.slug,
    sku: p.sku,
    category: p.category_id ? { id: p.category_id, name: localName(p.cat_name, locale) || null } : null,
    name: localName(p.name, locale),
    name_i18n: parseLocalized(p.name),
    description_i18n: parseLocalized(p.description),
    price: maj(p.price),
    compare_price: maj(p.compare_price),
    ...(finance ? { cost: maj(p.cost_price) } : {}),
    track_stock: p.track_stock === 1,
    stock: p.stock,
    active: p.is_active === 1,
    featured: p.is_featured === 1,
    images: images.map((i) => i.url),
    options,
    variants: variants.map((v) => ({
      id: v.id,
      combo: v.combo,
      label: variantLabel({ options }, v.combo.split("|"), locale),
      sku: v.sku,
      // null means the product's own price (or cost) applies
      price: maj(v.price),
      ...(finance ? { cost: maj(v.cost_price) } : {}),
      stock: v.stock,
      active: v.is_active === 1,
    })),
  };
}

const PRODUCT_ERRORS: Record<string, string> = {
  slug_required: "slug is required: give a name (French or Arabic) or a slug",
  name_required: "name needs text in at least one language",
  slug_taken: "slug is already used by another product",
};

// ───────── categories ─────────

const list_categories: Tool = {
  name: "list_categories",
  description:
    "All product categories in store order. Returns { categories: [{ id, slug, name (in the store's default language), name_i18n: { ar, fr, en }, image_url, active, sort_order, product_count }] }.",
  inputSchema: { type: "object", properties: {} },
  need: "catalog.manage",
  annotations: { readOnlyHint: true },
  async run({ env, settings }) {
    const rows = await all<CategoryRow & { product_count: number }>(
      env.DB,
      "SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS product_count FROM categories c ORDER BY c.sort_order, c.created_at",
    );
    return { categories: rows.map((r) => categoryOut(r, settings.defaultLocale)) };
  },
};

const save_category: Tool = {
  name: "save_category",
  description:
    "Create a category (omit id) or update one (give id). On update, fields you leave out keep their stored value; name languages you leave out keep their text (send \"\" to clear one). Slug: leave out to keep it (or derive it from the name on create); null or \"\" re-derives it from the name. Returns { category } as list_categories shows it.",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "Category id to update. Omit to create." },
      name: LOCALIZED_SCHEMA("Category name. Required on create."),
      slug: { type: ["string", "null"], maxLength: 120, description: "URL slug, e.g. bijoux. Must be unique." },
      image_url: { type: ["string", "null"], maxLength: 2000, description: "Image URL (http(s) or a path starting with /). null removes it." },
      active: { type: "boolean", description: "Shown in the store. New categories are active by default." },
    },
  },
  need: "catalog.manage",
  async run({ env, settings }, a) {
    const locale = settings.defaultLocale;
    const id = a.id == null ? undefined : required(a, "id", 64);
    const current = id ? await first<CategoryRow>(env.DB, "SELECT * FROM categories WHERE id = ?", id) : null;
    if (id && !current) fail("category not found");
    const name = localized(a, "name", locale, 300);
    if (!current && !hasText(name)) fail("name is required");
    const img = urlArg(a, "image_url");
    const r = await saveCategory(env, {
      id,
      name: name ? { ...parseLocalized(current?.name), ...name } : parseLocalized(current?.name),
      slug: a.slug === undefined ? current?.slug : (textArg(a, "slug", 120) ?? ""),
      image_url: img === undefined ? (current?.image_url ?? null) : img,
      is_active: bool(a, "active") ?? (current ? current.is_active === 1 : true),
    });
    if (!r.ok) fail(r.error === "slug_taken" ? "slug is already used by another category" : "slug is required: give a name (French or Arabic) or a slug");
    const row = await first<CategoryRow & { product_count: number }>(
      env.DB,
      "SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS product_count FROM categories c WHERE c.id = ?",
      r.id,
    );
    return { category: row ? categoryOut(row, locale) : null };
  },
};

// ───────── products ─────────

const get_product: Tool = {
  name: "get_product",
  description:
    "One product in full, by id or slug. Money in DZD (major units). Returns id, slug, sku, category {id, name}, name / name_i18n, description_i18n, price, compare_price, cost (finance.view only), track_stock, stock, active, featured, images, options (with ids, as stored) and variants [{ id, combo, label, sku, price, cost (finance.view only), stock, active }]. A variant price or cost of null means the product's price or cost applies.",
  inputSchema: {
    type: "object",
    properties: { product: { type: "string", description: "Product id or slug." } },
    required: ["product"],
  },
  need: "catalog.manage",
  annotations: { readOnlyHint: true },
  async run(ctx, a) {
    return productDetail(ctx, await productIdOf(ctx, required(a, "product", 100)));
  },
};

const save_product: Tool = {
  name: "save_product",
  description: `Create a product (omit id) or partially update one (give id). New products are drafts: active is false until you set it. On update, only the fields you give change; name and description languages you leave out keep their text (send "" to clear one); options keep their ids when a name or value label matches a stored one (any language, case-insensitive), so variant settings survive. Money in DZD (major units, e.g. 3900). Variants are created for every combination of option values; use update_variants for their price, cost, stock and sku. Returns the saved product as get_product shows it.`,
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "Product id or slug to update. Omit to create." },
      name: LOCALIZED_SCHEMA("Product name. Required on create."),
      description: LOCALIZED_SCHEMA("Product description."),
      slug: { type: ["string", "null"], maxLength: 120, description: "URL slug. Must be unique. null or \"\" re-derives it from the name." },
      sku: { type: ["string", "null"], maxLength: 64, description: "SKU. null clears it." },
      category_id: { type: ["string", "null"], description: "Category id (see list_categories). null clears it." },
      price: { type: "number", minimum: 0, description: "Selling price in DZD. Required on create." },
      compare_price: { type: ["number", "null"], minimum: 0, description: "Crossed-out price in DZD. null clears it." },
      cost_price: { type: "number", minimum: 0, description: "Cost per unit in DZD (finance only in outputs)." },
      track_stock: { type: "boolean" },
      stock: { type: "integer", minimum: 0, maximum: 1000000, description: "Stock when the product has no variants." },
      active: { type: "boolean", description: "Shown in the store. Default false on create." },
      featured: { type: "boolean" },
      images: {
        type: "array",
        maxItems: 30,
        items: { type: "string", maxLength: 2000 },
        description: "Image URLs in display order. Replaces the whole list.",
      },
      options: {
        type: "array",
        maxItems: 10,
        description: "Option groups, e.g. Size and Colour. Replaces the list. Each value's combinations become variants.",
        items: {
          type: "object",
          required: ["name", "values"],
          properties: {
            name: LOCALIZED_SCHEMA("Option name."),
            values: {
              type: "array",
              maxItems: 50,
              items: LOCALIZED_SCHEMA("Value label, e.g. M or Rouge."),
            },
          },
          additionalProperties: false,
        },
      },
    },
  },
  need: "catalog.manage",
  async run(ctx, a) {
    const { env, settings } = ctx;
    const locale = settings.defaultLocale;
    const idArg = a.id == null ? undefined : await productIdOf(ctx, required(a, "id", 200));
    const current = idArg ? await loadProductForm(env, idArg) : null;
    if (idArg && !current) fail("product not found");

    const base: ProductForm = current ?? {
      slug: "",
      sku: "",
      category_id: "",
      name: {},
      description: {},
      price: 0,
      compare_price: null,
      cost_price: 0,
      is_active: false,
      is_featured: false,
      track_stock: false,
      stock: 0,
      images: [],
      options: [],
      variants: {},
    };

    const name = localized(a, "name", locale, 300);
    if (!current && !hasText(name)) fail("name is required");
    const description = localized(a, "description", locale, 5000);
    const price = moneyMinor(a, "price");
    if (!current && price === undefined) fail("price is required");
    let compare = base.compare_price;
    if (a.compare_price === null) compare = null;
    else if (a.compare_price !== undefined) compare = moneyMinor(a, "compare_price") ?? null;

    const categoryArg = textArg(a, "category_id", 64);
    const category_id = categoryArg === undefined ? base.category_id : (categoryArg ?? "");
    if (category_id && !(await first(env.DB, "SELECT id FROM categories WHERE id = ?", category_id))) fail("category not found");

    const slugArg = textArg(a, "slug", 120);
    const skuArg = textArg(a, "sku", 64);
    const wantedOptions = optionsArg(a, locale);

    const input: ProductForm = {
      slug: slugArg === undefined ? base.slug : (slugArg ?? ""),
      sku: skuArg === undefined ? base.sku : (skuArg ?? ""),
      category_id,
      name: name ? { ...base.name, ...name } : base.name,
      description: description ? { ...base.description, ...description } : base.description,
      price: price ?? base.price,
      compare_price: compare,
      cost_price: moneyMinor(a, "cost_price") ?? base.cost_price,
      is_active: bool(a, "active") ?? base.is_active,
      is_featured: bool(a, "featured") ?? base.is_featured,
      track_stock: bool(a, "track_stock") ?? base.track_stock,
      stock: int(a, "stock", 0, 1_000_000) ?? base.stock,
      images: a.images === undefined ? base.images : imagesArg(a.images),
      options: wantedOptions === undefined ? base.options : mergeOptions(base.options, wantedOptions),
      variants: base.variants,
    };

    const r = await saveProduct(env, idArg ?? "new", input);
    if (!r.ok) fail(PRODUCT_ERRORS[r.error] ?? "the product could not be saved");
    return productDetail(ctx, r.id);
  },
};

const update_variants: Tool = {
  name: "update_variants",
  description:
    "Change the price, cost, stock, SKU or active flag of some variants of one product. Only the fields you give change. price and cost_price of null mean the product's own price or cost applies; sku null clears it. Variant ids come from get_product. Returns { updated, not_found } where not_found lists ids that are not variants of this product. Money in DZD (major units).",
  inputSchema: {
    type: "object",
    properties: {
      product: { type: "string", description: "Product id or slug." },
      variants: {
        type: "array",
        minItems: 1,
        maxItems: 200,
        items: {
          type: "object",
          required: ["id"],
          properties: {
            id: { type: "string", description: "Variant id from get_product." },
            price: { type: ["number", "null"], minimum: 0, description: "DZD. null = product price." },
            cost_price: { type: ["number", "null"], minimum: 0, description: "DZD. null = product cost. Finance only in outputs." },
            stock: { type: "integer", minimum: 0, maximum: 1000000 },
            sku: { type: ["string", "null"], maxLength: 64 },
            active: { type: "boolean" },
          },
          additionalProperties: false,
        },
      },
    },
    required: ["product", "variants"],
  },
  need: "catalog.manage",
  async run(ctx, a) {
    const { env } = ctx;
    const pid = await productIdOf(ctx, required(a, "product", 100));
    if (!Array.isArray(a.variants) || !a.variants.length) fail("variants must be a non-empty array");
    if (a.variants.length > 200) fail("at most 200 variants per call");

    const ops: Array<{ id: string; sets: string[]; vals: Array<string | number | null> }> = [];
    for (const raw of a.variants as unknown[]) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("each variant must be an object with an id");
      const v = raw as Args;
      const id = required(v, "id", 64);
      const sets: string[] = [];
      const vals: Array<string | number | null> = [];
      if (v.price !== undefined) {
        sets.push("price = ?");
        vals.push(v.price === null ? null : (moneyMinor(v, "price") ?? null));
      }
      if (v.cost_price !== undefined) {
        sets.push("cost_price = ?");
        vals.push(v.cost_price === null ? null : (moneyMinor(v, "cost_price") ?? null));
      }
      const stock = int(v, "stock", 0, 1_000_000);
      if (stock !== undefined) {
        sets.push("stock = ?");
        vals.push(stock);
      }
      if (v.sku !== undefined) {
        sets.push("sku = ?");
        vals.push(v.sku === null ? null : (str(v, "sku", 64) ?? null));
      }
      const active = bool(v, "active");
      if (active !== undefined) {
        sets.push("is_active = ?");
        vals.push(active ? 1 : 0);
      }
      if (!sets.length) fail(`variant ${id} has nothing to change`);
      ops.push({ id, sets, vals });
    }

    const owned = new Set((await all<{ id: string }>(env.DB, "SELECT id FROM product_variants WHERE product_id = ?", pid)).map((r) => r.id));
    const notFound = new Set<string>();
    const applied = new Set<string>();
    const stmts: D1PreparedStatement[] = [];
    for (const op of ops) {
      if (!owned.has(op.id)) {
        notFound.add(op.id);
        continue;
      }
      applied.add(op.id);
      stmts.push(env.DB.prepare(`UPDATE product_variants SET ${op.sets.join(", ")} WHERE id = ? AND product_id = ?`).bind(...op.vals, op.id, pid));
    }
    if (stmts.length) {
      await env.DB.batch(stmts);
      await bump(env, "catalog");
    }
    return { updated: applied.size, not_found: [...notFound] };
  },
};

export const CATALOG_TOOLS: Tool[] = [list_categories, save_category, get_product, save_product, update_variants];
