# Catalog & shipping

Server: `app/lib/server/catalog.server.ts`. Admin screens: `app/routes/admin/products.tsx`,
`product.tsx` (editor), `categories.tsx`, `shipping.tsx`.

## Products, options, variants

A product carries **options** as JSON:

```json
[{ "id": "o0", "name": { "ar": "المقاس" },
   "values": [{ "id": "v0", "label": { "ar": "صغير" }, "color": "#000" }] }]
```

Every combination of option values is a **variant** row, keyed by `combo` = the chosen value ids
joined with `|`, in option order. The product editor generates the combinations; each variant may
override `sku`, `price`, `cost_price`, `stock`, `is_active`. Empty override = use the product value.

- **Selection order matters.** `combo` is positional, so reordering a product's options invalidates
  existing variants. The editor rewrites variant rows on save; combinations that disappear are deleted.
- **SKU**: `variant.sku` if set, else the product `sku` (or upper-cased slug) plus the slugified
  chosen labels. Built in `createOrder`, stored on the order item.
- **Stock** is only enforced when `track_stock = 1`; variants hold their own stock when they exist.

## Reads are cached

`getCatalog`, `getProductBySlug`, `getProductById`, `getRegions` all go through `cached(env, "catalog", …)`.
Admin screens query D1 directly (they need cost prices, inactive rows and fresh numbers).

`getCatalog` returns the home/category payload: active products as `ProductCard` (first two images,
in-stock flag) plus active categories, in one `db.batch`.

## Images

Uploads go through the admin uploader (`app/components/admin/kit.tsx` → `uploadFile`):

1. the browser hashes the original file (SHA-256) and asks `/api/upload` whether it exists —
   **content-addressed dedupe**, no re-upload of the same photo;
2. otherwise it resizes to max 1600 px WebP, plus a 640 px thumbnail, and uploads both;
3. R2 keys are `m/<first2>/<sha256>.webp` and `…_w640.webp`; the DB stores `/media/<key>`.

`app/lib/images.ts` builds thumbnail URLs (`thumbUrl`) and `srcset` (`responsiveImage`). The Worker
falls back to the full image when a thumbnail is missing (older uploads, GIFs, videos).

## Shipping

`regions` = the 58 wilayas, seeded with `code` `1`…`58` and zero prices. Each row has
`home_price` / `desk_price` and `home_enabled` / `desk_enabled`; inactive rows disappear from checkout.
The admin screen edits the whole table client-side and saves it in one `save-all` batch.

Checkout reads the price from the region row — never from the client.
