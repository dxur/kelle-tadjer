# Introduction

Tadjer is a cash-on-delivery (COD) e-commerce platform for Algeria, running entirely on Cloudflare.
One deployment = one store: its own Worker, D1 database, R2 bucket and KV namespace. The platform
owner sells/operates deployments; each store owner gets an admin panel.

## Three surfaces, one Worker

| Surface | URLs | Rendered | Purpose |
|---|---|---|---|
| Storefront | `/`, `/fr/…`, `/product/:slug`, `/cart`, `/checkout`, `/order/:id` | server (SSR), edge-cached | the branded shop |
| Landing pages | `/p/:slug`, `/p/:slug/thanks` | server (SSR), edge-cached | standalone pages for ad tests, independent of the store's design |
| Admin | `/admin/*` | **browser** (loaders run on the server) | orders, catalog, pages, analytics, settings |

## Stack

- **React Router 7** (framework mode, SSR) on **Cloudflare Workers**; Vite build.
- **D1** (SQLite) for all data — raw SQL through small helpers, no ORM.
- **R2** for uploads, served by the Worker at `/media/*`.
- **KV** for cache-version counters and the licensing state; the Cache API holds the actual pages.
- **Tailwind v4** with CSS variables for theming; no component library.
- **Bun** as package manager / script runner. **Wrangler** for deploys and D1.

## Non-negotiables

1. **The server decides money.** Prices, offers, shipping and stock are recomputed server-side at
   order time; client payloads are treated as untrusted (`app/lib/server/orders.server.ts`).
2. **Every request stays under 10 ms CPU** (Workers free plan). See [Caching & performance](./performance.md).
3. **No hardcoded UI text.** All strings live in `app/i18n/*`; content is per-locale JSON in the DB.
4. **Money is integer minor units** (cents). `3900.00 DZD` is stored as `390000`.

## Where to start reading

- Adding a feature → [Codebase map](./codebase-map.md), then [Request lifecycle](./request-lifecycle.md).
- Touching data → [Data model](./data-model.md).
- Anything that surprises you is probably in [Conventions & gotchas](./conventions.md).
