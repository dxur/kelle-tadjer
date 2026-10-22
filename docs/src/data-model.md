# Data model

All tables live in `migrations/` and are created in filename order. Migrations are append-only:
add `000N_name.sql`; `bun run deploy` applies pending ones before deploying.

## Conventions

| Rule | Detail |
|---|---|
| ids | `TEXT` uuid v4 (`uid()`), except `regions` (`wilaya-01`…) and `settings` (string keys) |
| timestamps | `INTEGER` epoch **milliseconds** |
| money | `INTEGER` minor units (cents). `toMinor` / `toMajor` / `formatMoney` in `app/lib/money.ts` |
| booleans | `INTEGER` 0/1 — map with `bool()` / `int()` from `db.server.ts` |
| translatable text | `TEXT` holding JSON `{"ar":"…","fr":"…"}` — read with `parseLocalized` + `pick` |
| structured fields | JSON text (`products.options`, `pages.blocks`, `settings.value`) — parse with `safeJson` |

## Tables

| Table | Holds | Notes |
|---|---|---|
| `settings` | key→JSON documents | `store` = all store settings; `platform` = licensing state |
| `admins`, `sessions` | accounts and logins | session id = SHA-256 of the cookie token; roles `owner` / `staff` |
| `categories` | catalog sections | localized `name` |
| `products` | catalog | localized `name`/`description`, `options` JSON, `cost_price` (never public) |
| `product_images` | ordered images | first = cover |
| `product_variants` | one row per option combination | `combo` = value ids joined by `\|`; price/stock overrides |
| `regions` | wilayas | home/desk price + enable flags; seeded by `seed/wilayas.sql` |
| `pages` | landing pages | `blocks`, `theme`, `seo`, `tracking` JSON; `hostname` column is unused (feature removed) |
| `orders` | one row per order | snapshots region name, totals, attribution, `traffic_source`, `device` |
| `order_items` | order lines | snapshots name/sku/price **and** `unit_cost` for profit |
| `order_events` | timeline | `created` / `status` / `note` / `edit`, with `admin_id` |
| `daily_stats` | analytics counters | `(scope, day, metric, dim) → value`, see [Analytics](./analytics.md) |
| `ad_spend` | manual ad spend | per day and scope; drives CPA/ROAS/net profit |
| `webhook_log` | Sheets webhook deliveries | shown in Settings → Integrations |

`daily_views` existed before `0002` and was migrated into `daily_stats`.

## Relationships worth knowing

- `orders.page_id` → the landing page an order came from (`NULL` = storefront). This is what makes
  per-page performance possible; don't lose it when touching checkout.
- `order_items.product_id` may be `NULL` after a product is deleted — the snapshot columns keep
  history readable.
- Deleting a product cascades to its images and variants (`ON DELETE CASCADE`).

## Writing rules

- Multi-statement writes go through `env.DB.batch([...])` — **a D1 batch is one transaction**. Order
  creation relies on this (order + items + event + stock updates).
- Order numbers come from `(SELECT COALESCE(MAX(number), 1000) + 1 FROM orders)` inside the insert.
- After changing catalog/settings/pages data, call `bump(env, "catalog" | "settings" | "pages")` so
  caches invalidate ([Caching & performance](./performance.md)).
