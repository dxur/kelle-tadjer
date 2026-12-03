import { createRequestHandler } from "react-router";
import type { AppEnv } from "../app/lib/server/db.server";
import { PAGE_TTL_SECONDS, pageCacheKey } from "../app/lib/server/page-cache.server";
import { checkPlatform, getPlatformState, isLocked, isManaged, needsRefresh } from "../app/lib/server/platform.server";
import { autoSyncShipments } from "../app/lib/server/courier.server";
import { autoSyncMeta } from "../app/lib/server/meta-ads.server";

const LICENSE_CRON = "0 */6 * * *";
const COURIER_CRON = "*/30 * * * *";

declare module "react-router" {
  export interface AppLoadContext {
    cloudflare: {
      env: Env;
      ctx: ExecutionContext;
    };
  }
}

const requestHandler = createRequestHandler(() => import("virtual:react-router/server-build"), import.meta.env.MODE);

/** Public images/files stored in R2, cached at the edge for a year (keys are immutable uuids). */
async function serveMedia(request: Request, env: Env, ctx: ExecutionContext) {
  const url = new URL(request.url);
  const key = decodeURIComponent(url.pathname.slice("/media/".length));
  if (!key || key.includes("..")) return new Response("Not found", { status: 404 });

  const cache = (caches as unknown as { default: Cache }).default;
  const cached = await cache.match(request);
  if (cached) return cached;

  // thumbnails fall back to the original (older uploads, GIFs, videos)
  const object = (await env.MEDIA.get(key)) ?? (key.includes("_w640.") ? await env.MEDIA.get(key.replace("_w640.", ".")) : null);
  if (!object) return new Response("Not found", { status: 404 });
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("cache-control", "public, max-age=31536000, immutable");
  const response = new Response(object.body, { headers });
  ctx.waitUntil(cache.put(request, response.clone()));
  return response;
}

function withSecurityHeaders(response: Response, url: URL, extra?: Record<string, string>) {
  const headers = new Headers(response.headers);
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "strict-origin-when-cross-origin");
  if (url.pathname.startsWith("/admin")) {
    headers.set("x-frame-options", "SAMEORIGIN");
    headers.set("cache-control", "no-store");
    headers.set("x-robots-tag", "noindex");
  }
  for (const [k, v] of Object.entries(extra ?? {})) headers.set(k, v);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const appEnv = env as AppEnv;

    // No default favicon: pages set their own. Answer the browser's automatic request cheaply.
    if (url.pathname === "/favicon.ico") {
      return new Response(null, { status: 404, headers: { "cache-control": "public, max-age=86400" } });
    }

    // Keep the license fresh in the background. The lock itself is enforced inside the app
    // (store/landing loaders, checkout, admin guard) so assets and scripts are never blocked.
    let locked = false;
    if (isManaged(appEnv)) {
      const platform = await getPlatformState(appEnv);
      if (needsRefresh(platform)) ctx.waitUntil(checkPlatform(appEnv, url.host).catch(() => {}));
      locked = isLocked(platform);
    }

    if (url.pathname.startsWith("/media/") && request.method === "GET") {
      return serveMedia(request, env, ctx);
    }

    // Public pages: serve from the edge page cache when possible (no render = almost no CPU).
    const cacheKey = !import.meta.env.DEV && request.method === "GET" ? await pageCacheKey(appEnv, url, locked) : null;
    const cache = (caches as unknown as { default: Cache }).default;
    if (cacheKey) {
      const hit = await cache.match(cacheKey);
      if (hit) return withSecurityHeaders(hit, url, { "x-page-cache": "HIT", "cache-control": "no-cache" });
    }

    const response = await requestHandler(request, { cloudflare: { env, ctx } });

    if (cacheKey && response.status === 200 && !response.headers.has("set-cookie")) {
      const stored = new Response(response.clone().body, response);
      stored.headers.set("cache-control", `public, max-age=${PAGE_TTL_SECONDS}`);
      ctx.waitUntil(cache.put(cacheKey, stored));
      return withSecurityHeaders(response, url, { "x-page-cache": "MISS", "cache-control": "no-cache" });
    }
    return withSecurityHeaders(response, url);
  },

  /** Crons: courier sync every 30 minutes (when auto-sync is on); license refresh and Meta spend import every 6 hours. */
  async scheduled(event, env, ctx) {
    if (event.cron === COURIER_CRON) {
      ctx.waitUntil(autoSyncShipments(env as AppEnv).catch((e) => console.error("courier sync failed", e)));
    } else if (event.cron === LICENSE_CRON) {
      ctx.waitUntil(checkPlatform(env as AppEnv));
      ctx.waitUntil(autoSyncMeta(env as AppEnv).catch((e) => console.error("meta sync failed", e)));
    }
  },
} satisfies ExportedHandler<Env>;
