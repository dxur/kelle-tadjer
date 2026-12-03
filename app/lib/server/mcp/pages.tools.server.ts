/**
 * MCP tools for landing pages (/p/:slug): list, read, create, edit (page fields and blocks),
 * duplicate, publish/unpublish (via status) and delete. All need marketing.manage, the same right
 * the page editor needs. Pages are written exactly as the editor writes them (pages table, JSON
 * columns), and every write bumps the "pages" cache version so the live page refreshes.
 *
 * Blocks go through `cleanBlock`: unknown types and keys are refused, missing fields are filled
 * from the editor's defaults (newBlock), and offer prices are DZD major units on the wire.
 */
import { isLocale, LOCALES, type Locale } from "../../i18n";
import { toMajor, toMinor } from "../../money";
import { BLOCK_TYPES, defaultBlocks, newBlock } from "../../page-templates";
import { FONTS } from "../../settings";
import type { Block, BlockType, LandingPage, Offer, PageSeo, PageTheme, PageTracking } from "../../types";
import { slugify } from "../../utils";
import { bump } from "../cache.server";
import { all, first, now, uid } from "../db.server";
import { loadPage, newBlockId } from "../pages.server";
import { localName, fail, iso, oneOf, required, str, type Args, type Tool, type ToolContext } from "./args.server";

const STATUSES = ["draft", "published", "archived"] as const;
const FEATURE_ICONS = ["cash", "truck", "heart", "shield", "gift", "star", "support", "sparkles"];
const MAX_BLOCKS = 60;

// ───────── block validation ─────────

const BLOCK_DOC = `Block types and their fields (every block also has "id" and "type"; omitted fields get the editor's defaults):
- hero: title, subtitle, imageUrl, ctaLabel
- image: url, alt
- gallery: images (array of image URLs)
- text: title, body, align ("start" | "center")
- features: title, items [{ icon (${FEATURE_ICONS.join("|")}), title, text }]
- reviews: title, items [{ name, text, rating (1-5), imageUrl? }]
- faq: title, items [{ q, a }]
- countdown: title, minutes
- video: url (YouTube/TikTok/mp4)
- order_form: title, buttonLabel, showOptions (bool), thankYou, offers [{ qty, price (DZD total for that qty), label, badge? }] — empty offers = product price × quantity
- cta: label, sticky (bool) — scrolls to the order form
- html: html (raw HTML, rendered as is)
- spacer: size (px)`;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function text(where: string, v: unknown, max = 5000): string {
  if (typeof v !== "string") fail(`${where} must be a string`);
  if ((v as string).length > max) fail(`${where} must be at most ${max} characters`);
  return v as string;
}

function num(where: string, v: unknown, min: number, max: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) fail(`${where} must be a number`);
  if ((v as number) < min || (v as number) > max) fail(`${where} must be between ${min} and ${max}`);
  return v as number;
}

function items<T>(where: string, v: unknown, max: number, each: (x: Record<string, unknown>, w: string) => T): T[] {
  if (!Array.isArray(v)) fail(`${where} must be an array`);
  if ((v as unknown[]).length > max) fail(`${where} can have at most ${max} entries`);
  return (v as unknown[]).map((x, i) => {
    if (!isObj(x)) fail(`${where}[${i}] must be an object`);
    return each(x as Record<string, unknown>, `${where}[${i}]`);
  });
}

/** Validate one item field-by-field against the keys it may have. */
function only(where: string, x: Record<string, unknown>, keys: string[]) {
  for (const k of Object.keys(x)) if (!keys.includes(k)) fail(`${where}: unknown field "${k}" (allowed: ${keys.join(", ")})`);
}

/**
 * A block from the model (offer prices in DZD major units) → a stored block (minor units).
 * `base` is the block being edited, or the editor default for a new block.
 */
function cleanBlock(input: unknown, where: string, locale: Locale, base?: Block): Block {
  if (!isObj(input)) fail(`${where} must be an object`);
  const raw = input as Record<string, unknown>;
  const type = (raw.type ?? base?.type) as BlockType;
  if (!BLOCK_TYPES.includes(type)) fail(`${where}.type must be one of: ${BLOCK_TYPES.join(", ")}`);
  if (base && raw.type !== undefined && raw.type !== base.type) fail(`${where}: a block's type cannot change; remove it and insert a new one`);
  const start = (base ?? newBlock(type, locale)) as Record<string, unknown>;
  const allowed = Object.keys(start);
  const out: Record<string, unknown> = { ...start, type, id: (base?.id ?? (typeof raw.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 40) : newBlockId())) };

  for (const [k, v] of Object.entries(raw)) {
    if (k === "id" || k === "type") continue;
    if (!allowed.includes(k)) fail(`${where} (${type}): unknown field "${k}" (allowed: ${allowed.filter((x) => x !== "id" && x !== "type").join(", ")})`);
    const w = `${where}.${k}`;
    switch (`${type}.${k}`) {
      case "text.align":
        if (v !== "start" && v !== "center") fail(`${w} must be "start" or "center"`);
        out[k] = v;
        break;
      case "gallery.images":
        if (!Array.isArray(v) || v.length > 30) fail(`${w} must be an array of at most 30 image URLs`);
        out[k] = (v as unknown[]).map((u, i) => text(`${w}[${i}]`, u, 2000));
        break;
      case "features.items":
        out[k] = items(w, v, 12, (x, iw) => {
          only(iw, x, ["icon", "title", "text"]);
          const icon = x.icon === undefined ? "sparkles" : text(`${iw}.icon`, x.icon, 20);
          if (!FEATURE_ICONS.includes(icon)) fail(`${iw}.icon must be one of: ${FEATURE_ICONS.join(", ")}`);
          return { icon, title: text(`${iw}.title`, x.title ?? "", 200), text: text(`${iw}.text`, x.text ?? "", 1000) };
        });
        break;
      case "reviews.items":
        out[k] = items(w, v, 30, (x, iw) => {
          only(iw, x, ["name", "text", "rating", "imageUrl"]);
          const r = { name: text(`${iw}.name`, x.name ?? "", 100), text: text(`${iw}.text`, x.text ?? "", 2000), rating: Math.round(num(`${iw}.rating`, x.rating ?? 5, 1, 5)) };
          return x.imageUrl ? { ...r, imageUrl: text(`${iw}.imageUrl`, x.imageUrl, 2000) } : r;
        });
        break;
      case "faq.items":
        out[k] = items(w, v, 30, (x, iw) => {
          only(iw, x, ["q", "a"]);
          return { q: text(`${iw}.q`, x.q ?? "", 500), a: text(`${iw}.a`, x.a ?? "", 3000) };
        });
        break;
      case "order_form.offers":
        out[k] = items(w, v, 6, (x, iw): Offer => {
          only(iw, x, ["qty", "price", "label", "badge"]);
          const o: Offer = {
            qty: Math.round(num(`${iw}.qty`, x.qty, 1, 100)),
            price: toMinor(num(`${iw}.price`, x.price, 0, 100_000_000)),
            label: text(`${iw}.label`, x.label ?? "", 120),
          };
          return x.badge ? { ...o, badge: text(`${iw}.badge`, x.badge, 40) } : o;
        });
        break;
      case "countdown.minutes":
        out[k] = Math.round(num(w, v, 1, 10_080));
        break;
      case "spacer.size":
        out[k] = Math.round(num(w, v, 0, 400));
        break;
      default: {
        const d = start[k];
        if (typeof d === "boolean") {
          if (typeof v !== "boolean") fail(`${w} must be true or false`);
          out[k] = v;
        } else {
          out[k] = text(w, v, k === "html" ? 100_000 : k === "body" ? 20_000 : 2000);
        }
      }
    }
  }
  return out as Block;
}

/** Stored block → what the model sees (offer prices in DZD major units). */
function showBlock(b: Block) {
  return b.type === "order_form" ? { ...b, offers: b.offers.map((o) => ({ ...o, price: toMajor(o.price) })) } : b;
}

// ───────── page fields ─────────

function cleanTheme(v: unknown, current: PageTheme): PageTheme {
  if (!isObj(v)) fail("theme must be an object");
  const out: PageTheme = { ...current };
  const colors = ["primary", "primaryText", "background", "surface", "text", "muted", "border"] as const;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (x === null) {
      delete (out as Record<string, unknown>)[k];
      continue;
    }
    if ((colors as readonly string[]).includes(k)) {
      if (typeof x !== "string" || !/^#[0-9a-f]{3,8}$/i.test(x)) fail(`theme.${k} must be a hex color like #b0305f`);
      (out as Record<string, unknown>)[k] = x;
    } else if (k === "radius") out.radius = Math.round(num("theme.radius", x, 0, 40));
    else if (k === "maxWidth") out.maxWidth = Math.round(num("theme.maxWidth", x, 320, 1600));
    else if (k === "font") {
      if (typeof x !== "string" || !(FONTS as readonly string[]).includes(x)) fail(`theme.font must be one of: ${FONTS.join(", ")}`);
      out.font = x;
    } else fail(`theme: unknown field "${k}" (allowed: ${[...colors, "radius", "font", "maxWidth"].join(", ")})`);
  }
  return out;
}

function cleanSeo(v: unknown, current: PageSeo): PageSeo {
  if (!isObj(v)) fail("seo must be an object");
  const out: PageSeo = { ...current };
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (!["title", "description", "imageUrl", "faviconUrl"].includes(k)) fail(`seo: unknown field "${k}" (allowed: title, description, imageUrl, faviconUrl)`);
    if (x === null || x === "") delete (out as Record<string, unknown>)[k];
    else (out as Record<string, unknown>)[k] = text(`seo.${k}`, x, k === "description" ? 500 : 2000);
  }
  return out;
}

function cleanTracking(v: unknown, current: PageTracking): PageTracking {
  if (!isObj(v)) fail("tracking must be an object");
  const out: PageTracking = { ...current };
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k === "useStorePixels") {
      if (typeof x !== "boolean") fail("tracking.useStorePixels must be true or false");
      out.useStorePixels = x;
    } else if (k === "metaPixelId" || k === "tiktokPixelId") {
      if (x === null || x === "") delete out[k];
      else if (typeof x !== "string" || !/^[A-Za-z0-9]{5,40}$/.test(x)) fail(`tracking.${k} must be a pixel id (letters and digits)`);
      else out[k] = x;
    } else fail(`tracking: unknown field "${k}" (allowed: useStorePixels, metaPixelId, tiktokPixelId)`);
  }
  return out;
}

async function productRef(ctx: ToolContext, v: unknown): Promise<{ id: string; price: number } | null> {
  if (v === null || v === "") return null;
  if (typeof v !== "string") fail("product must be a product id or slug, or null");
  const p = await first<{ id: string; price: number }>(ctx.env.DB, "SELECT id, price FROM products WHERE id = ? OR slug = ?", v, v);
  if (!p) fail(`product not found: ${v}`);
  return p;
}

async function pageOf(ctx: ToolContext, a: Args): Promise<LandingPage> {
  const ref = required(a, "page", 200);
  const p = (await loadPage(ctx.env, "id", ref)) ?? (await loadPage(ctx.env, "slug", ref.replace(/^\/?p\//, "")));
  if (!p) fail(`page not found: ${ref} (use list_pages to see ids and slugs)`);
  return p;
}

async function freeSlug(ctx: ToolContext, slug: string, exceptId = "") {
  if (await first(ctx.env.DB, "SELECT id FROM pages WHERE slug = ? AND id != ?", slug, exceptId)) fail(`slug "${slug}" is already used by another page`);
}

async function savePage(ctx: ToolContext, p: LandingPage) {
  if (p.blocks.length > MAX_BLOCKS) fail(`a page can have at most ${MAX_BLOCKS} blocks`);
  await ctx.env.DB.prepare(
    "UPDATE pages SET slug = ?, title = ?, locale = ?, status = ?, product_id = ?, theme = ?, blocks = ?, seo = ?, tracking = ?, updated_at = ? WHERE id = ?",
  )
    .bind(p.slug, p.title.slice(0, 120), p.locale, p.status, p.product_id, JSON.stringify(p.theme), JSON.stringify(p.blocks), JSON.stringify(p.seo), JSON.stringify(p.tracking), now(), p.id)
    .run();
  await bump(ctx.env, "pages");
}

async function showPage(ctx: ToolContext, p: LandingPage, full = true) {
  const product = p.product_id ? await first<{ id: string; name: string; slug: string }>(ctx.env.DB, "SELECT id, name, slug FROM products WHERE id = ?", p.product_id) : null;
  return {
    id: p.id,
    slug: p.slug,
    title: p.title,
    locale: p.locale,
    status: p.status,
    path: `/p/${p.slug}`,
    admin_path: `/admin/pages/${p.id}`,
    product: product ? { id: product.id, slug: product.slug, name: localName(product.name, ctx.settings.defaultLocale) } : null,
    updated_at: iso(p.updated_at),
    ...(full
      ? { theme: p.theme, seo: p.seo, tracking: p.tracking, blocks: p.blocks.map(showBlock) }
      : { block_count: p.blocks.length, block_types: p.blocks.map((b) => `${b.id}:${b.type}`) }),
  };
}

const PAGE_REF = { type: "string", description: "Page id or slug." };
const PAGE_FIELDS = {
  title: { type: "string", maxLength: 120, description: "Internal name of the page." },
  slug: { type: "string", description: "URL part: the page lives at /p/<slug>. Lowercase letters, digits and dashes." },
  locale: { type: "string", enum: [...LOCALES], description: "Language the page is written in (ar is right-to-left)." },
  product: { type: ["string", "null"], description: "Product id or slug the order form sells; null to detach." },
  theme: {
    type: "object",
    description: `Colors and look, merged into the current theme (null removes a key and falls back to the store theme). Keys: primary, primaryText, background, surface, text, muted, border (hex colors), radius (px), font (${FONTS.join(", ")}), maxWidth (px).`,
  },
  seo: { type: "object", description: "Merged into the current SEO: title, description, imageUrl (share image), faviconUrl. null or \"\" removes a key." },
  tracking: { type: "object", description: "Merged: useStorePixels (bool), metaPixelId, tiktokPixelId (page-specific pixels; null removes)." },
};

// ───────── tools ─────────

const list_pages: Tool = {
  name: "list_pages",
  description:
    "List landing pages (each is a one-product cash-on-delivery sales page at /p/<slug>), with status (draft, published, archived), the product it sells, and the last 30 days of views, orders and ad spend (DZD). Returns { pages }.",
  inputSchema: { type: "object", properties: { status: { type: "string", enum: [...STATUSES], description: "Only pages with this status." } } },
  need: "marketing.manage",
  annotations: { readOnlyHint: true },
  async run(ctx, a) {
    const status = oneOf(a, "status", STATUSES);
    const since = Date.now() - 30 * 86_400_000;
    const from = new Date(since).toISOString().slice(0, 10);
    const [pages, views, orders, spend] = await Promise.all([
      all<{ id: string; slug: string; title: string; locale: string; status: string; product_id: string | null; product_name: string | null; updated_at: number }>(
        ctx.env.DB,
        `SELECT pg.id, pg.slug, pg.title, pg.locale, pg.status, pg.product_id, pr.name AS product_name, pg.updated_at
         FROM pages pg LEFT JOIN products pr ON pr.id = pg.product_id ${status ? "WHERE pg.status = ?" : ""}
         ORDER BY pg.status = 'archived', pg.updated_at DESC LIMIT 200`,
        ...(status ? [status] : []),
      ),
      all<{ scope: string; views: number }>(ctx.env.DB, "SELECT scope, SUM(value) AS views FROM daily_stats WHERE scope LIKE 'page:%' AND day >= ? AND metric = 'views' GROUP BY scope", from),
      all<{ page_id: string; orders: number; delivered: number }>(
        ctx.env.DB,
        "SELECT page_id, COUNT(*) AS orders, SUM(status = 'delivered') AS delivered FROM orders WHERE page_id IS NOT NULL AND created_at >= ? GROUP BY page_id",
        since,
      ),
      all<{ scope: string; amount: number }>(ctx.env.DB, "SELECT scope, SUM(amount) AS amount FROM ad_spend WHERE scope LIKE 'page:%' AND day >= ? GROUP BY scope", from),
    ]);
    const v = new Map(views.map((x) => [x.scope.slice(5), x.views]));
    const o = new Map(orders.map((x) => [x.page_id, x]));
    const s = new Map(spend.map((x) => [x.scope.slice(5), x.amount]));
    return {
      currency: ctx.settings.currency,
      pages: pages.map((p) => ({
        id: p.id,
        slug: p.slug,
        title: p.title,
        locale: p.locale,
        status: p.status,
        path: `/p/${p.slug}`,
        product: p.product_id ? { id: p.product_id, name: localName(p.product_name, ctx.settings.defaultLocale) } : null,
        updated_at: iso(p.updated_at),
        last_30d: { views: v.get(p.id) ?? 0, orders: o.get(p.id)?.orders ?? 0, delivered: o.get(p.id)?.delivered ?? 0, ad_spend: toMajor(s.get(p.id) ?? 0) },
      })),
    };
  },
};

const get_page: Tool = {
  name: "get_page",
  description: `Read one landing page in full: settings, theme, SEO, tracking and its blocks in display order (offer prices in DZD). Use the block ids with edit_page_blocks.\n\n${BLOCK_DOC}`,
  inputSchema: { type: "object", properties: { page: PAGE_REF }, required: ["page"] },
  need: "marketing.manage",
  annotations: { readOnlyHint: true },
  async run(ctx, a) {
    return showPage(ctx, await pageOf(ctx, a));
  },
};

const create_page: Tool = {
  name: "create_page",
  description: `Create a landing page. It starts as a draft (not public) unless status is "published". Without blocks it gets the editor's default COD layout (hero, features, gallery, countdown, order form with 1/2/3-piece offers from the product price, reviews, FAQ, sticky button) in the page language; pass blocks to build your own. Returns the page like get_page.\n\n${BLOCK_DOC}`,
  inputSchema: {
    type: "object",
    properties: {
      ...PAGE_FIELDS,
      status: { type: "string", enum: [...STATUSES], description: "Default draft." },
      blocks: { type: "array", description: "Blocks in display order. Omit for the default layout." },
    },
    required: ["title"],
  },
  need: "marketing.manage",
  async run(ctx, a) {
    const title = required(a, "title", 120);
    const slug = slugify(str(a, "slug", 120) ?? title) || `offer-${Math.random().toString(36).slice(2, 7)}`;
    await freeSlug(ctx, slug);
    const locale: Locale = a.locale === undefined ? ctx.settings.defaultLocale : isLocale(a.locale) ? a.locale : fail(`locale must be one of: ${LOCALES.join(", ")}`);
    const product = await productRef(ctx, a.product ?? null);
    let blocks: Block[];
    if (a.blocks === undefined) blocks = defaultBlocks(locale, product?.price ?? 0);
    else {
      if (!Array.isArray(a.blocks)) fail("blocks must be an array");
      blocks = (a.blocks as unknown[]).map((b, i) => cleanBlock(b, `blocks[${i}]`, locale));
    }
    const t = now();
    const page: LandingPage = {
      id: uid(),
      slug,
      title,
      locale,
      status: oneOf(a, "status", STATUSES) ?? "draft",
      hostname: null,
      product_id: product?.id ?? null,
      theme: a.theme === undefined ? {} : cleanTheme(a.theme, {}),
      blocks,
      seo: a.seo === undefined ? {} : cleanSeo(a.seo, {}),
      tracking: a.tracking === undefined ? { useStorePixels: true } : cleanTracking(a.tracking, { useStorePixels: true }),
      created_at: t,
      updated_at: t,
    };
    if (page.blocks.length > MAX_BLOCKS) fail(`a page can have at most ${MAX_BLOCKS} blocks`);
    await ctx.env.DB.prepare(
      "INSERT INTO pages (id, slug, title, locale, status, product_id, theme, blocks, seo, tracking, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(page.id, page.slug, page.title, page.locale, page.status, page.product_id, JSON.stringify(page.theme), JSON.stringify(page.blocks), JSON.stringify(page.seo), JSON.stringify(page.tracking), t, t)
      .run();
    await bump(ctx.env, "pages");
    return showPage(ctx, page);
  },
};

const update_page: Tool = {
  name: "update_page",
  description:
    'Change a landing page\'s settings: title, slug, locale, status ("published" makes it live, "draft" takes it offline, "archived" hides it from the list), product, theme, SEO, tracking. Only the given fields change; theme/seo/tracking are merged. Passing blocks replaces ALL blocks (prefer edit_page_blocks for targeted changes). Returns the page like get_page.',
  inputSchema: {
    type: "object",
    properties: {
      page: PAGE_REF,
      ...PAGE_FIELDS,
      status: { type: "string", enum: [...STATUSES] },
      blocks: { type: "array", description: "Replaces every block, in display order. Blocks keeping an existing id are merged into that block." },
    },
    required: ["page"],
  },
  need: "marketing.manage",
  async run(ctx, a) {
    const p = await pageOf(ctx, a);
    const title = str(a, "title", 120);
    if (title) p.title = title;
    if (a.slug !== undefined) {
      const slug = slugify(required(a, "slug", 120));
      if (!slug) fail("slug must contain letters or digits");
      await freeSlug(ctx, slug, p.id);
      p.slug = slug;
    }
    if (a.locale !== undefined) p.locale = isLocale(a.locale) ? a.locale : fail(`locale must be one of: ${LOCALES.join(", ")}`);
    p.status = oneOf(a, "status", STATUSES) ?? p.status;
    if (a.product !== undefined) p.product_id = (await productRef(ctx, a.product))?.id ?? null;
    if (a.theme !== undefined) p.theme = cleanTheme(a.theme, p.theme);
    if (a.seo !== undefined) p.seo = cleanSeo(a.seo, p.seo);
    if (a.tracking !== undefined) p.tracking = cleanTracking(a.tracking, p.tracking);
    if (a.blocks !== undefined) {
      if (!Array.isArray(a.blocks)) fail("blocks must be an array");
      const byId = new Map(p.blocks.map((b) => [b.id, b]));
      p.blocks = (a.blocks as unknown[]).map((b, i) => {
        const base = isObj(b) && typeof b.id === "string" ? byId.get(b.id) : undefined;
        return cleanBlock(b, `blocks[${i}]`, p.locale, base);
      });
    }
    await savePage(ctx, p);
    return showPage(ctx, p);
  },
};

const edit_page_blocks: Tool = {
  name: "edit_page_blocks",
  description: `Targeted block edits on a landing page, applied in order, all-or-nothing. Operations:
- { "op": "update", "id": "<block id>", "fields": { … } } — merge fields into that block (arrays such as items/offers/images are replaced whole)
- { "op": "insert", "block": { "type": "…", … }, "after": "<block id>" | "start" } — default: at the end
- { "op": "remove", "id": "<block id>" }
- { "op": "move", "id": "<block id>", "after": "<block id>" | "start" }
Get block ids from get_page. Returns the page like get_page.\n\n${BLOCK_DOC}`,
  inputSchema: {
    type: "object",
    properties: {
      page: PAGE_REF,
      ops: {
        type: "array",
        maxItems: 60,
        items: {
          type: "object",
          properties: {
            op: { type: "string", enum: ["update", "insert", "remove", "move"] },
            id: { type: "string" },
            fields: { type: "object" },
            block: { type: "object" },
            after: { type: "string" },
          },
          required: ["op"],
        },
      },
    },
    required: ["page", "ops"],
  },
  need: "marketing.manage",
  async run(ctx, a) {
    const p = await pageOf(ctx, a);
    if (!Array.isArray(a.ops) || !a.ops.length) fail("ops must be a non-empty array");
    if ((a.ops as unknown[]).length > 60) fail("at most 60 operations per call");
    const blocks = [...p.blocks];
    const indexOf = (id: unknown, w: string) => {
      const i = blocks.findIndex((b) => b.id === id);
      if (i < 0) fail(`${w}: no block with id "${String(id)}" (use get_page to see ids)`);
      return i;
    };
    const position = (after: unknown, w: string) => (after === undefined ? blocks.length : after === "start" ? 0 : indexOf(after, `${w}.after`) + 1);
    (a.ops as unknown[]).forEach((raw, n) => {
      const w = `ops[${n}]`;
      if (!isObj(raw)) fail(`${w} must be an object`);
      const op = raw as Record<string, unknown>;
      switch (op.op) {
        case "update": {
          const i = indexOf(op.id, w);
          if (!isObj(op.fields)) fail(`${w}.fields must be an object`);
          blocks[i] = cleanBlock(op.fields, `${w}.fields`, p.locale, blocks[i]);
          break;
        }
        case "insert": {
          const b = cleanBlock(op.block, `${w}.block`, p.locale);
          if (blocks.some((x) => x.id === b.id)) (b as { id: string }).id = newBlockId();
          blocks.splice(position(op.after, w), 0, b);
          break;
        }
        case "remove":
          blocks.splice(indexOf(op.id, w), 1);
          break;
        case "move": {
          const [b] = blocks.splice(indexOf(op.id, w), 1);
          if (op.after === b.id) fail(`${w}: a block cannot move after itself`);
          blocks.splice(position(op.after, w), 0, b);
          break;
        }
        default:
          fail(`${w}.op must be update, insert, remove or move`);
      }
    });
    p.blocks = blocks;
    await savePage(ctx, p);
    return showPage(ctx, p);
  },
};

const duplicate_page: Tool = {
  name: "duplicate_page",
  description: "Copy a landing page (e.g. for an A/B test variant). The copy is a draft with a new slug (given, or the original's plus a suffix). Returns the new page like get_page.",
  inputSchema: { type: "object", properties: { page: PAGE_REF, title: PAGE_FIELDS.title, slug: PAGE_FIELDS.slug }, required: ["page"] },
  need: "marketing.manage",
  async run(ctx, a) {
    const src = await pageOf(ctx, a);
    const slug = slugify(str(a, "slug", 120) ?? `${src.slug}-${Math.random().toString(36).slice(2, 6)}`);
    if (!slug) fail("slug must contain letters or digits");
    await freeSlug(ctx, slug);
    const t = now();
    const copy: LandingPage = { ...src, id: uid(), slug, title: str(a, "title", 120) ?? `${src.title} (B)`, status: "draft", created_at: t, updated_at: t };
    await ctx.env.DB.prepare(
      "INSERT INTO pages (id, slug, title, locale, status, product_id, theme, blocks, seo, tracking, created_at, updated_at) VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?)",
    )
      .bind(copy.id, copy.slug, copy.title, copy.locale, copy.product_id, JSON.stringify(copy.theme), JSON.stringify(copy.blocks), JSON.stringify(copy.seo), JSON.stringify(copy.tracking), t, t)
      .run();
    return showPage(ctx, copy);
  },
};

const delete_page: Tool = {
  name: "delete_page",
  description:
    'Permanently delete a landing page. Its URL stops working at once; past orders keep their data. This cannot be undone — to take a page offline but keep it, use update_page with status "draft" or "archived". Pass confirm_slug equal to the page\'s slug.',
  inputSchema: { type: "object", properties: { page: PAGE_REF, confirm_slug: { type: "string", description: "Must equal the page's slug." } }, required: ["page", "confirm_slug"] },
  need: "marketing.manage",
  annotations: { destructiveHint: true },
  async run(ctx, a) {
    const p = await pageOf(ctx, a);
    if (str(a, "confirm_slug", 200) !== p.slug) fail(`confirm_slug must be "${p.slug}"`);
    await ctx.env.DB.prepare("DELETE FROM pages WHERE id = ?").bind(p.id).run();
    await bump(ctx.env, "pages");
    return { deleted: true, id: p.id, slug: p.slug };
  },
};

export const PAGE_TOOLS: Tool[] = [list_pages, get_page, create_page, update_page, edit_page_blocks, duplicate_page, delete_page];
