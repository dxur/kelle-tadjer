# Caching & performance

The target is the Workers **free plan: 10 ms CPU per request**. Waiting on D1/KV/R2 doesn't count;
rendering does.

Measured on a realistic store (40 products, 600 orders), median / p90 in ms:

| Request | Before tuning | Now |
|---|---|---|
| Login (password hashing) | 17.8 | ~5 |
| Admin orders (50 rows) | 18.3 | 3.9 / 5.7 |
| Admin dashboard | 10.1 | 6.6 / 8.3 |
| Store home, cache miss | 10.5 | 6.5 / 8.6 |
| Store page, cache hit | — | ~0.1 |

## What keeps it there

1. **Admin renders in the browser** (`clientLoader.hydrate` + `HydrateFallback` in the admin layout).
   A server-rendered 50-row table costs ~15 ms; the loaders alone cost ~3 ms.
2. **Public pages are cached whole** (`app/lib/server/page-cache.server.ts` + the Worker). Cart and
   attribution are client-side, so one cached HTML serves everyone.
3. **The home grid renders 24 products**; the rest appear client-side on "show more".
4. **Password hashing is tuned** (`PASSWORD_ITERATIONS`, default 20 000 ≈ 3 ms). On Workers Paid set
   `100000`; hashes upgrade on next login.

## The two cache layers

**Data cache** — `app/lib/server/cache.server.ts`:

```ts
cached(env, "catalog", "home", () => …)   // memory (30 s) → Cache API → loader
bump(env, "catalog")                       // after any admin write
```

Each namespace (`settings`, `catalog`, `pages`) has a version counter in KV. `bump` writes a new
counter, which changes every key in that namespace; stale entries expire on their own. KV is written
only on admin changes, so the free-tier write quota is never at risk. Propagation is ~1 minute.

**Page cache** — full HTML/data responses, keyed by path + namespace versions + **build id** +
lock state. Ad tracking params (`utm_*`, `fbclid`, …) are stripped from the key, so ad clicks hit the
same entry; any other query param disables caching. Private paths (`/admin`, `/api`, `/order/…`,
thank-you pages) are never cached. Responses carry `x-page-cache: HIT|MISS`.

> The build id (`__BUILD_ID__`, defined in `vite.config.ts`) **must** stay in the key: without it a
> deploy keeps serving old HTML that references JavaScript files that no longer exist.

## Rules when adding pages

- Public page with per-visitor content? Either keep it client-rendered or exclude it from the cache
  (add it to `PRIVATE` in `page-cache.server.ts`).
- Wrote to the catalog/settings/pages? `bump` the matching namespace, or the storefront lags an hour.
- Heavy admin table? Fine — it renders in the browser. Keep the **loader** light instead.
