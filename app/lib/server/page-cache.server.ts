/**
 * Full-page edge cache for public pages (store + landing pages).
 *
 * Every visitor sees the same HTML (the cart lives in the browser), so a rendered page can be
 * reused until something changes. The cache key embeds the settings / catalog / pages versions and
 * the subscription lock state, so any admin change (or an order that changes stock) produces new
 * keys and old entries simply expire. A cache hit costs well under 1 ms of CPU instead of a render.
 *
 * The key also embeds the build id, so a new deploy never serves HTML from the previous version
 * (which would point at JavaScript files that no longer exist).
 */
import { version } from "./cache.server";
import type { AppEnv } from "./db.server";

/** Query params added by ad platforms; they don't change the page, so they're left out of the key. */
const TRACKING = /^(utm_[a-z]+|fbclid|ttclid|gclid|gbraid|wbraid|msclkid|twclid|li_fat_id|ref)$/i;
/** React Router data-request params that do change the response. */
const KEEP = new Set(["_routes", "index"]);

const PRIVATE = /^\/(admin|api|media|assets|brand)(\/|$)|\/order\/|\/thanks(\.data)?$|^\/(robots\.txt|sitemap\.xml)$/;

export async function pageCacheKey(env: AppEnv, url: URL, locked: boolean): Promise<string | null> {
  if (PRIVATE.test(url.pathname)) return null;
  const kept: string[] = [];
  for (const [k, v] of url.searchParams) {
    if (KEEP.has(k)) kept.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
    else if (!TRACKING.test(k)) return null; // unknown params (search, preview…) are never cached
  }
  const [s, c, p] = await Promise.all([version(env, "settings"), version(env, "catalog"), version(env, "pages")]);
  kept.sort();
  return `https://page-cache.internal${url.pathname}?${kept.join("&")}&b=${__BUILD_ID__}&v=${s}.${c}.${p}&l=${locked ? 1 : 0}`;
}

export const PAGE_TTL_SECONDS = 3600;
