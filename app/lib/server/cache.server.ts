import type { AppEnv } from "./db.server";

/**
 * Two-level read cache for public storefront data.
 *
 *  1. per-isolate memory (a few seconds) — no I/O at all for hot requests
 *  2. Cloudflare Cache API (per data-center, free, no write limits)
 *
 * Invalidation is by namespace version: admin writes bump a small counter in KV,
 * which changes every cache key in that namespace. Old entries simply expire.
 * KV is only written on admin changes, so the free-tier write quota is never a concern.
 * Keys include the build id so a deploy never reuses data shaped by older code.
 */

export type Namespace = "settings" | "catalog" | "pages";

// Namespace versions are re-read from KV at most every 30s per isolate: keeps KV reads (and cost) low
// on the free plan. Admin changes reach every data center within ~1 minute.
const MEM_TTL = 30_000;
const mem = new Map<string, { value: unknown; exp: number }>();

function memGet<T>(key: string): T | undefined {
  const hit = mem.get(key);
  if (hit && hit.exp > Date.now()) return hit.value as T;
  if (hit) mem.delete(key);
  return undefined;
}

function memSet(key: string, value: unknown, ttl = MEM_TTL) {
  if (mem.size > 500) mem.clear();
  mem.set(key, { value, exp: Date.now() + ttl });
}

export async function version(env: AppEnv, ns: Namespace): Promise<string> {
  const k = `ver:${ns}`;
  const m = memGet<string>(k);
  if (m) return m;
  const v = (await env.CACHE.get(k, { cacheTtl: 30 })) ?? "0";
  memSet(k, v);
  return v;
}

export async function cached<T>(
  env: AppEnv,
  ns: Namespace,
  key: string,
  load: () => Promise<T>,
  ttlSeconds = 3600,
): Promise<T> {
  const v = await version(env, ns);
  const fullKey = `${ns}:${v}:${__BUILD_ID__}:${key}`;
  const m = memGet<{ v: T }>(fullKey);
  if (m) return m.v;

  const url = `https://cache.internal/${encodeURIComponent(fullKey)}`;
  const cache = typeof caches !== "undefined" ? (caches as unknown as { default: Cache }).default : null;
  if (cache) {
    const res = await cache.match(url);
    if (res) {
      const data = (await res.json()) as { v: T };
      memSet(fullKey, data);
      return data.v;
    }
  }

  const value = await load();
  const box = { v: value };
  memSet(fullKey, box);
  if (cache) {
    await cache.put(
      url,
      new Response(JSON.stringify(box), {
        headers: { "content-type": "application/json", "cache-control": `public, max-age=${ttlSeconds}` },
      }),
    );
  }
  return value;
}

/** Invalidate a namespace everywhere (propagates globally within ~60s). */
export async function bump(env: AppEnv, ...namespaces: Namespace[]) {
  await Promise.all(
    namespaces.map(async (ns) => {
      const next = String(Date.now());
      mem.set(`ver:${ns}`, { value: next, exp: Date.now() + MEM_TTL });
      await env.CACHE.put(`ver:${ns}`, next);
    }),
  );
}
