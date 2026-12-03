/**
 * Read-only Meta (Facebook / Instagram) ad spend import. We only read insights; we never create or
 * edit ads. Credentials stay on the server (the browser gets `metaView`, never the token).
 *
 * Imported rows: one ad_spend row per campaign and day (source 'meta'), attributed to the product
 * or landing page the campaign is mapped to in ad_campaigns.
 */
import { parseLocalized, type Localized } from "../i18n";
import { addDays, dayKey, isDay, safeJson } from "../utils";
import { all, first, now, uid, type AppEnv } from "./db.server";
import { getSettings } from "./settings.server";

const GRAPH = "https://graph.facebook.com/v21.0";
const GRAPH_ORIGIN = "https://graph.facebook.com";
/** Pages of insights per account per run: keeps a run inside the Workers subrequest budget. */
const MAX_PAGES = 20;
/** D1 statements per batch (a batch is one transaction). */
const STMT_CHUNK = 50;
const MAX_ACCOUNTS = 20;

/** A failure shown on screen as `error.<code>`. `detail` is Meta's own message, token removed. */
export class MetaError extends Error {
  constructor(
    public code: string,
    public detail?: string,
  ) {
    super(code);
  }
}

// ───────── settings ─────────

export type MetaSettings = {
  token: string;
  accountIds: string[];
  /** Store currency per 1 unit of the ad account currency (e.g. 250 for USD). 0 = not set. */
  fxRate: number;
  enabled: boolean;
  autoSync: boolean;
};

const text = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** "act_123, 456" → ["123", "456"]: digits only, no duplicates. */
export function normaliseAccountIds(input: unknown): string[] {
  const parts = Array.isArray(input) ? input.map(String) : typeof input === "string" ? input.split(/[\s,;]+/) : [];
  const ids = parts.map((p) => p.trim().replace(/^act_/i, "").replace(/\D/g, "")).filter(Boolean);
  return [...new Set(ids)].slice(0, MAX_ACCOUNTS);
}

/** Full Meta settings, token included. Server-side only. */
export async function getMetaConfig(env: AppEnv): Promise<MetaSettings> {
  const row = await first<{ value: string }>(env.DB, "SELECT value FROM settings WHERE key = 'meta_ads'");
  const s = safeJson<Partial<MetaSettings>>(row?.value, {});
  const fx = Number(s.fxRate);
  return {
    token: text(s.token),
    accountIds: normaliseAccountIds(s.accountIds),
    fxRate: Number.isFinite(fx) && fx > 0 ? fx : 0,
    enabled: s.enabled === true,
    autoSync: s.autoSync === true,
  };
}

/** Save the account. An empty token keeps the stored one (write-only field). */
export async function saveMetaConfig(
  env: AppEnv,
  input: { token?: unknown; accountIds?: unknown; fxRate?: unknown; enabled?: unknown; autoSync?: unknown },
) {
  const cur = await getMetaConfig(env);
  const fx = input.fxRate === undefined ? cur.fxRate : Number(String(input.fxRate).replace(",", "."));
  const next: MetaSettings = {
    token: text(input.token) || cur.token,
    accountIds: input.accountIds === undefined ? cur.accountIds : normaliseAccountIds(input.accountIds),
    fxRate: Number.isFinite(fx) && fx > 0 ? Math.round(fx * 10000) / 10000 : 0,
    enabled: input.enabled === true,
    autoSync: input.autoSync === true,
  };
  await env.DB.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('meta_ads', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  )
    .bind(JSON.stringify(next), now())
    .run();
}

/** What the browser may see: never the token, only a hint. */
export type MetaView = {
  configured: boolean;
  enabled: boolean;
  autoSync: boolean;
  tokenHint: string;
  accountIds: string[];
  fxRate: number;
};

export async function metaView(env: AppEnv): Promise<MetaView> {
  const c = await getMetaConfig(env);
  return {
    configured: !!(c.token && c.accountIds.length),
    enabled: c.enabled,
    autoSync: c.autoSync,
    tokenHint: c.token ? `…${c.token.slice(-4)}` : "",
    accountIds: c.accountIds,
    fxRate: c.fxRate,
  };
}

// ───────── Graph ─────────

/** Remove the token from anything we might show or log. */
const redact = (s: string, token: string) => (token ? s.split(token).join("…") : s);

async function graphGet(url: URL, token: string): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    // never pass the thrown error on: it can carry the URL with the token in it
    throw new MetaError("meta_network");
  }
  const body = (await res.json().catch(() => null)) as any;
  if (!res.ok || body?.error) {
    const message = typeof body?.error?.message === "string" ? body.error.message : `HTTP ${res.status}`;
    throw new MetaError("meta_graph", redact(message, token).slice(0, 300));
  }
  return body ?? {};
}

/** The paging link Meta returns, kept on graph.facebook.com only (the token must never go elsewhere). */
function nextUrl(next: unknown, token: string): URL | null {
  if (typeof next !== "string") return null;
  const u = new URL(next);
  if (u.origin !== GRAPH_ORIGIN) return null;
  if (!u.searchParams.has("access_token")) u.searchParams.set("access_token", token);
  return u;
}

export type MetaAccount = { id: string; name: string; currency: string; status: number | null };

/** Connection check: the ad accounts this token can read. */
export async function testMeta(env: AppEnv): Promise<{ accounts: MetaAccount[] }> {
  const c = await getMetaConfig(env);
  if (!c.token) throw new MetaError("meta_not_configured");
  const url = new URL(`${GRAPH}/me/adaccounts`);
  url.searchParams.set("fields", "account_id,name,currency,account_status");
  url.searchParams.set("limit", "100");
  url.searchParams.set("access_token", c.token);
  const body = await graphGet(url, c.token);
  return {
    accounts: (body.data ?? []).map((a: any) => ({
      id: String(a.account_id ?? ""),
      name: String(a.name ?? "").slice(0, 200),
      currency: String(a.currency ?? ""),
      status: typeof a.account_status === "number" ? a.account_status : null,
    })),
  };
}

// ───────── campaign mapping ─────────

export type CampaignMapping = { productId: string | null; pageId: string | null };

/**
 * First-sight guess: a product slug or SKU, or a landing page slug, found inside the campaign name.
 * Only a single unambiguous hit counts; short keys are ignored.
 */
function guessMapping(name: string, products: { id: string; slug: string; sku: string | null }[], pages: { id: string; slug: string; product_id: string | null }[]): CampaignMapping | null {
  const lower = name.toLowerCase();
  const hit = (key: string | null | undefined) => {
    const k = (key ?? "").trim().toLowerCase();
    return k.length >= 3 && lower.includes(k);
  };
  const pageHits = pages.filter((p) => hit(p.slug));
  const productHits = products.filter((p) => hit(p.slug) || hit(p.sku));
  if (pageHits.length === 1 && productHits.every((p) => p.id === pageHits[0].product_id)) {
    return { productId: pageHits[0].product_id, pageId: pageHits[0].id };
  }
  if (pageHits.length === 0 && productHits.length === 1) return { productId: productHits[0].id, pageId: null };
  return null;
}

/**
 * Re-attribute one campaign: its mapping and every imported spend row of that campaign.
 * A landing page without a product takes the page's product.
 */
export async function setCampaignMapping(
  env: AppEnv,
  platform: string,
  campaignId: string,
  productId: string | null,
  pageId: string | null,
): Promise<void> {
  if (platform !== "meta") throw new MetaError("invalid_platform");
  const camp = await first<{ campaign_id: string }>(env.DB, "SELECT campaign_id FROM ad_campaigns WHERE platform = 'meta' AND campaign_id = ?", campaignId);
  if (!camp) throw new MetaError("not_found");

  let product = productId || null;
  let page = pageId || null;
  let scope = "store";
  if (page) {
    const p = await first<{ id: string; product_id: string | null }>(env.DB, "SELECT id, product_id FROM pages WHERE id = ?", page);
    if (!p) throw new MetaError("invalid_page");
    scope = `page:${p.id}`;
    product ??= p.product_id;
  }
  if (product) {
    const p = await first<{ id: string }>(env.DB, "SELECT id FROM products WHERE id = ?", product);
    if (!p) throw new MetaError("invalid_product");
  }

  await env.DB.batch([
    env.DB.prepare("UPDATE ad_campaigns SET product_id = ?, page_id = ?, updated_at = ? WHERE platform = 'meta' AND campaign_id = ?").bind(product, page, now(), campaignId),
    env.DB.prepare("UPDATE ad_spend SET product_id = ?, scope = ? WHERE source = 'meta' AND campaign_id = ?").bind(product, scope, campaignId),
  ]);
}

export type CampaignRow = {
  campaignId: string;
  name: string;
  accountId: string | null;
  productId: string | null;
  productName: Localized | null;
  pageId: string | null;
  pageTitle: string | null;
  lastDay: string | null;
  /** Store-currency spend in the range. */
  amount: number;
  /** Ad-account-currency spend in the range (minor units). */
  amountForeign: number | null;
  currency: string | null;
};

/** Campaigns with spend in a day range, biggest first. */
export async function listCampaigns(env: AppEnv, opts: { from: string; to: string }): Promise<CampaignRow[]> {
  const rows = await all<{
    campaign_id: string;
    name: string;
    account_id: string | null;
    product_id: string | null;
    product_name_json: string | null;
    page_id: string | null;
    page_title: string | null;
    last_day: string | null;
    amount: number;
    amount_foreign: number | null;
    currency: string | null;
  }>(
    env.DB,
    `SELECT c.campaign_id, c.name, c.account_id, c.product_id, p.name AS product_name_json, c.page_id, pg.title AS page_title,
            c.last_day, SUM(s.amount) AS amount, SUM(s.amount_foreign) AS amount_foreign, MAX(s.currency) AS currency
       FROM ad_campaigns c
       JOIN ad_spend s ON s.source = 'meta' AND s.campaign_id = c.campaign_id AND s.day >= ? AND s.day <= ?
       LEFT JOIN products p ON p.id = c.product_id
       LEFT JOIN pages pg ON pg.id = c.page_id
      WHERE c.platform = 'meta'
      GROUP BY c.campaign_id
      ORDER BY amount DESC`,
    opts.from,
    opts.to,
  );
  return rows.map((r) => ({
    campaignId: r.campaign_id,
    name: r.name,
    accountId: r.account_id,
    productId: r.product_id,
    productName: r.product_name_json ? parseLocalized(r.product_name_json) : null,
    pageId: r.page_id,
    pageTitle: r.page_title,
    lastDay: r.last_day,
    amount: r.amount ?? 0,
    amountForeign: r.amount_foreign,
    currency: r.currency,
  }));
}

// ───────── import ─────────

export type MetaSyncResult = { accounts: number; rows: number; campaigns: number };

type Fetched = { campaignId: string; name: string; accountId: string; day: string; spend: number; currency: string };

function insightsUrl(accountId: string, range: string, token: string) {
  const url = new URL(`${GRAPH}/act_${accountId}/insights`);
  url.searchParams.set("level", "campaign");
  url.searchParams.set("time_increment", "1");
  url.searchParams.set("fields", "campaign_id,campaign_name,spend,account_currency");
  url.searchParams.set("time_range", range);
  url.searchParams.set("limit", "500");
  url.searchParams.set("access_token", token);
  return url;
}

/**
 * Pull daily spend per campaign for the last `days` store-timezone days (today included), and
 * upsert it. Currency conversion uses the saved rate; a missing rate fails before anything is written.
 */
export async function syncMetaSpend(env: AppEnv, opts: { days?: number } = {}): Promise<MetaSyncResult> {
  const c = await getMetaConfig(env);
  if (!c.token || !c.accountIds.length) throw new MetaError("meta_not_configured");

  const settings = await getSettings(env);
  const store = settings.currency;
  const today = dayKey(Date.now(), settings.timezone);
  const days = Math.min(90, Math.max(1, Math.floor(opts.days ?? 3)));
  const range = JSON.stringify({ since: addDays(today, -(days - 1)), until: today });

  // 1. read everything first, so a failure leaves the ledger untouched
  const fetched: Fetched[] = [];
  for (const accountId of c.accountIds) {
    let url: URL | null = insightsUrl(accountId, range, c.token);
    for (let page = 0; url && page < MAX_PAGES; page++) {
      const body = await graphGet(url, c.token);
      for (const r of body.data ?? []) {
        const currency = String(r.account_currency ?? "").toUpperCase();
        if (!currency || !isDay(r.date_start)) continue;
        fetched.push({
          campaignId: String(r.campaign_id),
          name: String(r.campaign_name || r.campaign_id).slice(0, 200),
          accountId,
          day: r.date_start,
          spend: Number(r.spend) || 0,
          currency,
        });
      }
      url = nextUrl(body.paging?.next, c.token);
    }
  }

  if (fetched.some((r) => r.currency !== store) && !(c.fxRate > 0)) throw new MetaError("ads_fx_missing");

  // 2. campaigns: keep the mapping we have; guess it on first sight
  const known = await all<{ campaign_id: string; product_id: string | null; page_id: string | null }>(
    env.DB,
    "SELECT campaign_id, product_id, page_id FROM ad_campaigns WHERE platform = 'meta'",
  );
  const mapping = new Map<string, CampaignMapping>(known.map((k) => [k.campaign_id, { productId: k.product_id, pageId: k.page_id }]));
  const seen = new Map<string, { name: string; accountId: string; lastDay: string }>();
  for (const r of fetched) {
    const prev = seen.get(r.campaignId);
    seen.set(r.campaignId, {
      name: r.name,
      accountId: r.accountId,
      lastDay: prev && prev.lastDay > r.day ? prev.lastDay : r.day,
    });
  }

  const fresh = [...seen.keys()].filter((id) => !mapping.has(id));
  if (fresh.length) {
    const products = await all<{ id: string; slug: string; sku: string | null }>(env.DB, "SELECT id, slug, sku FROM products");
    const pages = await all<{ id: string; slug: string; product_id: string | null }>(env.DB, "SELECT id, slug, product_id FROM pages");
    for (const id of fresh) {
      mapping.set(id, guessMapping(seen.get(id)!.name, products, pages) ?? { productId: null, pageId: null });
    }
  }

  // 3. write, in batches (each batch is a transaction)
  const t = now();
  const stmts: D1PreparedStatement[] = [];
  for (const [id, s] of seen) {
    const m = mapping.get(id)!;
    stmts.push(
      env.DB.prepare(
        `INSERT INTO ad_campaigns (platform, campaign_id, account_id, name, product_id, page_id, status, last_day, updated_at)
         VALUES ('meta', ?, ?, ?, ?, ?, NULL, ?, ?)
         ON CONFLICT(platform, campaign_id) DO UPDATE SET
           name = excluded.name,
           account_id = excluded.account_id,
           last_day = CASE WHEN ad_campaigns.last_day IS NULL OR excluded.last_day > ad_campaigns.last_day THEN excluded.last_day ELSE ad_campaigns.last_day END,
           updated_at = excluded.updated_at`,
      ).bind(id, s.accountId, s.name, m.productId, m.pageId, s.lastDay, t),
    );
  }
  for (const r of fetched) {
    const m = mapping.get(r.campaignId) ?? { productId: null, pageId: null };
    const scope = m.pageId ? `page:${m.pageId}` : "store";
    const fx = r.currency === store ? 1 : c.fxRate;
    stmts.push(
      env.DB.prepare(
        `INSERT INTO ad_spend (id, day, scope, platform, amount, note, created_at, product_id, amount_foreign, currency, fx_rate, source, campaign_id)
         VALUES (?, ?, ?, 'meta', ?, ?, ?, ?, ?, ?, ?, 'meta', ?)
         ON CONFLICT(source, campaign_id, day) WHERE campaign_id IS NOT NULL DO UPDATE SET
           scope = excluded.scope,
           product_id = excluded.product_id,
           amount = excluded.amount,
           amount_foreign = excluded.amount_foreign,
           currency = excluded.currency,
           fx_rate = excluded.fx_rate,
           note = excluded.note`,
      ).bind(
        uid(),
        r.day,
        scope,
        Math.round(r.spend * fx * 100),
        r.name,
        t,
        m.productId,
        Math.round(r.spend * 100),
        r.currency,
        fx,
        r.campaignId,
      ),
    );
  }
  for (let i = 0; i < stmts.length; i += STMT_CHUNK) await env.DB.batch(stmts.slice(i, i + STMT_CHUNK));

  return { accounts: c.accountIds.length, rows: fetched.length, campaigns: seen.size };
}

/** Cron: a sync of the last three days, only when the import and auto-sync are both on. */
export async function autoSyncMeta(env: AppEnv): Promise<MetaSyncResult | null> {
  const c = await getMetaConfig(env);
  if (!c.enabled || !c.autoSync || !c.token || !c.accountIds.length) return null;
  return syncMetaSpend(env, { days: 3 });
}
