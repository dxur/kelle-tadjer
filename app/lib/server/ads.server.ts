/**
 * Marketing spend: one ledger for every platform and influencer, attributed to a product (or to
 * nothing = general brand spend). Money is minor units. `amount` is the store-currency figure the
 * reports use; `amount_foreign` + `currency` + `fx_rate` keep what the ad account really billed.
 * Imported Meta rows (source 'meta') come from meta-ads.server.ts and are never edited by hand.
 */
import { parseLocalized, type Localized } from "../i18n";
import { addDays, isDay } from "../utils";
import { all, first, now, uid, type AppEnv } from "./db.server";
import { getSettings } from "./settings.server";

export const PLATFORMS = ["meta", "tiktok", "google", "snapchat", "influencer", "other"] as const;
export type AdPlatform = (typeof PLATFORMS)[number];

/** A failure shown on screen as `error.<code>`. */
export class AdsError extends Error {
  constructor(public code: string) {
    super(code);
  }
}

const MAX_ROWS = 500;

export type SpendRow = {
  id: string;
  day: string;
  platform: string;
  product_id: string | null;
  product_name: Localized | null;
  page_id: string | null;
  page_title: string | null;
  amount: number;
  amount_foreign: number | null;
  currency: string | null;
  fx_rate: number | null;
  source: "manual" | "meta" | string;
  campaign_id: string | null;
  note: string | null;
};

type RawSpendRow = Omit<SpendRow, "product_name"> & { product_name_json: string | null };

/** Spend entries in a day range, newest first. `productId: null` = general spend only. */
export async function listSpend(
  env: AppEnv,
  opts: { from: string; to: string; productId?: string | null; platform?: string },
): Promise<SpendRow[]> {
  const where = ["s.day >= ?", "s.day <= ?"];
  const params: (string | number | null)[] = [opts.from, opts.to];
  if (opts.productId === null) where.push("s.product_id IS NULL");
  else if (opts.productId) {
    where.push("s.product_id = ?");
    params.push(opts.productId);
  }
  if (opts.platform) {
    where.push("s.platform = ?");
    params.push(opts.platform);
  }
  const rows = await all<RawSpendRow>(
    env.DB,
    `SELECT s.id, s.day, s.platform, s.product_id, p.name AS product_name_json, pg.id AS page_id, pg.title AS page_title,
            s.amount, s.amount_foreign, s.currency, s.fx_rate, s.source, s.campaign_id, s.note
       FROM ad_spend s
       LEFT JOIN products p ON p.id = s.product_id
       LEFT JOIN pages pg ON 'page:' || pg.id = s.scope
      WHERE ${where.join(" AND ")}
      ORDER BY s.day DESC, s.created_at DESC
      LIMIT ${MAX_ROWS}`,
    ...params,
  );
  return rows.map(({ product_name_json, ...r }) => ({ ...r, product_name: product_name_json ? parseLocalized(product_name_json) : null }));
}

async function pageOrThrow(env: AppEnv, pageId: string) {
  const page = await first<{ id: string; product_id: string | null }>(env.DB, "SELECT id, product_id FROM pages WHERE id = ?", pageId);
  if (!page) throw new AdsError("invalid_page");
  return page;
}

async function productOrThrow(env: AppEnv, productId: string) {
  const row = await first<{ id: string }>(env.DB, "SELECT id FROM products WHERE id = ?", productId);
  if (!row) throw new AdsError("invalid_product");
  return row.id;
}

export type SpendInput = {
  day: unknown;
  platform: unknown;
  productId?: unknown;
  pageId?: unknown;
  note?: unknown;
  /** Store-currency minor units. */
  amount?: unknown;
  /** Minor units of `currency` (e.g. cents of USD). Used instead of `amount` when given. */
  amountForeign?: unknown;
  currency?: unknown;
  /** Store currency per 1 unit of `currency`. */
  fxRate?: unknown;
};

const posInt = (v: unknown) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Add a manual spend entry. Foreign-currency entries are converted once, at the rate given. */
export async function addSpend(env: AppEnv, input: SpendInput): Promise<{ id: string }> {
  if (!isDay(input.day)) throw new AdsError("invalid_date");
  if (!PLATFORMS.includes(input.platform as AdPlatform)) throw new AdsError("invalid_platform");

  let productId = typeof input.productId === "string" && input.productId ? input.productId : null;
  let scope = "store";
  if (typeof input.pageId === "string" && input.pageId) {
    const page = await pageOrThrow(env, input.pageId);
    scope = `page:${page.id}`;
    productId ??= page.product_id;
  }
  if (productId) productId = await productOrThrow(env, productId);

  const settings = await getSettings(env);
  const currency = typeof input.currency === "string" ? input.currency.trim().toUpperCase() : "";
  const foreign = currency && currency !== settings.currency;

  let amount: number;
  let amountForeign: number | null = null;
  let fxRate: number | null = null;
  let storedCurrency: string | null = null;

  if (foreign) {
    amountForeign = posInt(input.amountForeign);
    if (!amountForeign) throw new AdsError("invalid_amount");
    fxRate = Number(input.fxRate);
    if (!Number.isFinite(fxRate) || fxRate <= 0) throw new AdsError("invalid_rate");
    amount = Math.round(amountForeign * fxRate);
    storedCurrency = currency;
  } else {
    amount = posInt(input.amount ?? input.amountForeign);
    if (!amount) throw new AdsError("invalid_amount");
  }
  if (amount <= 0) throw new AdsError("invalid_amount");

  const id = uid();
  const note = typeof input.note === "string" ? input.note.trim().slice(0, 200) : "";
  await env.DB.prepare(
    `INSERT INTO ad_spend (id, day, scope, platform, amount, note, created_at, product_id, amount_foreign, currency, fx_rate, source, campaign_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', NULL)`,
  )
    .bind(id, input.day, scope, input.platform, amount, note || null, now(), productId, amountForeign, storedCurrency, fxRate)
    .run();
  return { id };
}

/** Remove a manual entry. Imported rows belong to the Meta import and are refused. */
export async function deleteSpend(env: AppEnv, id: string): Promise<void> {
  const row = await first<{ source: string }>(env.DB, "SELECT source FROM ad_spend WHERE id = ?", id);
  if (!row) throw new AdsError("not_found");
  if (row.source !== "manual") throw new AdsError("ads_imported");
  await env.DB.prepare("DELETE FROM ad_spend WHERE id = ? AND source = 'manual'").bind(id).run();
}

export type SpendSummary = {
  total: number;
  /** Spend with no product attached. */
  unattributed: number;
  byProduct: { productId: string | null; name: Localized | null; amount: number; share: number }[];
  byPlatform: { platform: string; amount: number; share: number }[];
};

/** Totals for a day range: per product (null = general), per platform, and the grand total. */
export async function spendSummary(env: AppEnv, opts: { from: string; to: string }): Promise<SpendSummary> {
  const [byProduct, byPlatform, grand] = await Promise.all([
    all<{ product_id: string | null; product_name_json: string | null; amount: number }>(
      env.DB,
      `SELECT s.product_id, p.name AS product_name_json, SUM(s.amount) AS amount
         FROM ad_spend s LEFT JOIN products p ON p.id = s.product_id
        WHERE s.day >= ? AND s.day <= ?
        GROUP BY s.product_id ORDER BY amount DESC`,
      opts.from,
      opts.to,
    ),
    all<{ platform: string; amount: number }>(
      env.DB,
      `SELECT platform, SUM(amount) AS amount FROM ad_spend WHERE day >= ? AND day <= ? GROUP BY platform ORDER BY amount DESC`,
      opts.from,
      opts.to,
    ),
    first<{ amount: number | null }>(env.DB, "SELECT SUM(amount) AS amount FROM ad_spend WHERE day >= ? AND day <= ?", opts.from, opts.to),
  ]);
  const total = grand?.amount ?? 0;
  const share = (n: number) => (total > 0 ? n / total : 0);
  return {
    total,
    unattributed: byProduct.find((r) => r.product_id === null)?.amount ?? 0,
    byProduct: byProduct.map((r) => ({
      productId: r.product_id,
      name: r.product_name_json ? parseLocalized(r.product_name_json) : null,
      amount: r.amount,
      share: share(r.amount),
    })),
    byPlatform: byPlatform.map((r) => ({ platform: r.platform, amount: r.amount, share: share(r.amount) })),
  };
}

/** Days for the default range: the last `days` days ending today (store timezone). */
export function defaultRange(today: string, days = 30) {
  return { from: addDays(today, -(days - 1)), to: today };
}
