import { isLocale } from "../i18n";
import type { Block, LandingPage, PageSeo, PageTheme, PageTracking } from "../types";
import { safeJson } from "../utils";
import { cached } from "./cache.server";
import type { AppEnv } from "./db.server";

export type PageRow = {
  id: string;
  slug: string;
  title: string;
  locale: string;
  status: LandingPage["status"];
  hostname: string | null;
  product_id: string | null;
  theme: string;
  blocks: string;
  seo: string;
  tracking: string;
  created_at: number;
  updated_at: number;
};

export function mapPage(r: PageRow): LandingPage {
  return {
    ...r,
    locale: isLocale(r.locale) ? r.locale : "ar",
    theme: safeJson<PageTheme>(r.theme, {}),
    blocks: safeJson<Block[]>(r.blocks, []),
    seo: safeJson<PageSeo>(r.seo, {}),
    tracking: safeJson<PageTracking>(r.tracking, {}),
  };
}

export async function loadPage(env: AppEnv, by: "id" | "slug", value: string) {
  const row = await env.DB.prepare(`SELECT * FROM pages WHERE ${by} = ?`).bind(value).first<PageRow>();
  return row ? mapPage(row) : null;
}

/** Published page by slug, cached. */
export function getPublishedPage(env: AppEnv, slug: string) {
  return cached(env, "pages", `slug:${slug}`, async () => {
    const p = await loadPage(env, "slug", slug);
    return p && p.status === "published" ? p : null;
  });
}

export function newBlockId() {
  return crypto.randomUUID().slice(0, 8);
}
