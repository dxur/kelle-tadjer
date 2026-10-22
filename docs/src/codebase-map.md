# Codebase map

```
workers/app.ts          Worker entry: /media, page cache, security headers, cron
app/routes.ts           the whole route table (read this first)
app/root.tsx            <html>, error boundary, toaster
app/entry.server.tsx    SSR streaming (template default)
app/routes/
  store/                storefront pages
  landing/              /p/:slug and its thank-you page
  admin/                admin panel (one file per screen)
  api/                  resource routes: upload, track, webhook, robots, sitemap
app/lib/
  server/*.server.ts    everything that touches D1/KV/R2 or secrets
  *.ts                  shared or browser-side logic
app/components/
  ui.tsx                buttons, inputs, modal, dropdown, toasts
  admin/kit.tsx         admin widgets: PageHeader, LocalizedInput, MoneyInput, images, StatCard
  admin/chart.tsx       hand-rolled SVG chart (no chart library)
  store/                storefront pieces, incl. the shared COD order form
  landing/landing-view.tsx   renders a landing page from its block list
app/i18n/{en,ar,fr}.ts  UI dictionaries (en defines the key type)
migrations/             D1 schema, applied in filename order
seed/wilayas.sql        the 58 wilayas
scripts/mock-platform.ts  local stand-in for the licensing API
docs/                   this book
```

## Naming rules

| Pattern | Meaning |
|---|---|
| `*.server.ts` | server-only; importing it from a component pulls secrets into the client bundle. Import types with `import type`. |
| `app/routes/**` | one file per route, exporting `loader` / `action` / `default` / `meta` / `ErrorBoundary`. |
| `./+types/<name>` | generated route types (`bun run typegen`). Never edit. |
| `lib/client.ts` | browser-only (cart, tracking, pixels). Safe on the server: every entry no-ops. |

## Server modules

| File | Responsibility |
|---|---|
| `db.server.ts` | `envOf(context)`, `all/first/run`, `uid`, `now`, `AppEnv` (all env vars & secrets live in this type) |
| `settings.server.ts` | the single `settings` row (`key='store'`), merged over defaults |
| `catalog.server.ts` | cached public reads: catalog, product by slug/id, regions; row→type mappers |
| `orders.server.ts` | `createOrder` (the authority on price/stock), status changes, notes |
| `checkout.server.ts` | one entry point shared by store checkout and landing forms |
| `order-query.server.ts` | admin order filters → SQL (`orderWhere`) |
| `analytics.server.ts` | the dashboard's numbers: one batch of queries → KPIs, funnel, sources |
| `pages.server.ts` / `landing.server.ts` | landing page rows and the data a landing page needs |
| `auth.server.ts` | password hashing, sessions, `requireAdmin` (the admin guard) |
| `cache.server.ts` | namespaced cache with KV version counters |
| `page-cache.server.ts` | cache key for full public pages |
| `platform.server.ts` | subscription/licensing state and lock |
| `integrations.server.ts` | Meta CAPI, TikTok Events API, Sheets webhook, Turnstile |
| `notifications.server.ts` | admin header bell + subscription pill |

## Shared logic (server *and* browser)

`types.ts` (domain types, `ORDER_STATUSES`), `settings.ts` (settings shape, defaults, theme CSS),
`i18n.ts` (locales, `pick`, `t`), `money.ts` (minor units, formatting), `traffic.ts` (source/device
classification), `images.ts` (thumbnail URLs), `utils.ts` (slug, phone, timezone days, `cn`),
`page-templates.ts` (default landing blocks), `store.ts` / `admin.ts` (hooks for route data).
