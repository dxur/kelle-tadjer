# Orders & checkout

## One path in

Storefront checkout and landing-page forms both post to a route action that calls
**`handleCheckout`** (`app/lib/server/checkout.server.ts`), which:

1. refuses when the store is locked ([licensing](./licensing.md)) or Turnstile fails;
2. calls `createOrder`;
3. fires, in the background (`waitUntil`): the server-side Purchase events (Meta CAPI / TikTok
   Events API) and the Google Sheets webhook.

The browser sends `payload` (JSON) built by `app/components/store/order-form.tsx`, including an
`eventId` (so browser and server purchase events deduplicate) and the visit's attribution.

## `createOrder` is the authority

`app/lib/server/orders.server.ts`. In order:

1. validate name/phone (`isValidPhone`), commune/address per settings;
2. abuse check: max 5 orders per IP per 10 minutes;
3. load region (must be active, chosen delivery type enabled) → shipping price;
4. load products and variants **fresh from D1** (never cached, never from the client);
5. per line: resolve variant from `selection`, check `is_active` and stock, take price/cost;
6. landing-page offers: quantity **and** total price come from the stored block, by index;
7. insert order + items + `created` event + stock decrements in one `db.batch`.

Client prices are display-only. A tampered payload changes nothing.

Errors are thrown as `OrderError(code)`; the UI translates `order.error.<code>`.

## Statuses

`new → confirmed → shipped → delivered`, plus `no_answer`, `returned`, `cancelled`
(`ORDER_STATUSES` in `app/lib/types.ts`).

- `setOrderStatus` writes the status, a timestamp column (`confirmed_at`, `shipped_at`,
  `delivered_at`, `closed_at`) and an `order_events` row.
- **Stock follows status**: moving into `cancelled`/`returned` restocks, moving back out re-reserves.
- Bulk changes from the orders list use the same function.

## Admin orders screen

`order-query.server.ts` turns URL search params into SQL: text search (name/phone/number),
status, date range, region, source, landing page, product, delivery type, plus flags
(`duplicate`, `returned_before`) computed from other orders with the same normalised phone.
`orders-export.ts` reuses the exact same filters for the CSV (UTF-8 BOM, formula-injection guarded).

The detail screen (`routes/admin/order.tsx`) adds: status buttons with a note, timeline, customer
history by phone, attribution, profit for the order, WhatsApp/call shortcuts and a
"copy for the courier" block.

## Money on an order

`subtotal` (sum of line totals) − `discount` + `shipping_price` = `total`.
`cost_total` is the snapshot of product costs; profit = `subtotal − discount − cost_total`,
counted only for delivered orders in analytics.
