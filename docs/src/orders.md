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

## Stages and statuses

Two levels (design in `app/lib/order-status.ts`):

- **Stage** (`orders.status`): the fixed lifecycle `new → confirmed → shipped → delivered`, or
  `returned` / `cancelled` (`ORDER_STAGES`, also exported as `ORDER_STATUSES`/`OrderStatus` in
  `types.ts`). Stages drive stock, finance, permissions and the courier sync.
- **Status** (`orders.status_key`): what the team calls it. Defined by the owner in
  *Settings → Order statuses* (settings key `order_statuses`, read with `getOrderStatuses(env)`,
  written with `saveOrderStatuses`). Each status belongs to one stage; the built-ins (`new`,
  `no_answer`, `confirmed`, …) can be renamed, recoloured or hidden but never deleted, and the
  stage's default status (key = stage name) cannot be hidden. Deleting a custom status moves the
  orders that use it back to their stage's default status in the same batch.

`setOrderStatus(env, ids, statusKey, actor, note?)` resolves the key to its stage (unknown or hidden
keys throw `OrderError("invalid_status")`), writes `status` + `status_key`, the stage timestamp
(`confirmed_at`, `shipped_at`, `delivered_at`, `closed_at`) and an `order_events` row whose
`from_status`/`to_status` are status **keys**.

- **Stock follows the stage**: entering `cancelled`/`returned` restocks, leaving re-reserves. A change
  inside one stage (new → "No answer 2") only relabels the order.
- Permissions are per stage (`canMoveOrder`); a same-stage change needs that stage's permission.
- Bulk changes from the orders list use the same function. The courier sync calls it with
  `"shipped" | "delivered" | "returned"` and `SYSTEM_ACTOR`.

The **parcel is not the order**: the list and the order screen show the status badge and, separately,
the courier state of the active parcel (`shipments.is_active = 1`). The list filters by stage (tabs),
status (chips under the tabs) and parcel (`parcel=has|none`).

## Editing items

`updateOrderItems(env, orderId, items, actor)` replaces the lines of an order that is `new` or
`confirmed` **and has no active parcel** (`itemsLockReason`; errors `order_not_editable`,
`order_has_parcel` — cancel the parcel first). Needs `orders.confirm` and `ownsOrder`. Lines are
validated by the same `resolveLine` as `createOrder`; a line's `unitPrice` overrides the catalog
price (negotiated deal), lines that did not change keep their stored cost, stock is rebalanced by
net quantity per product/variant (`out_of_stock` if it cannot be covered), totals are recomputed
(`invalid_discount` if the discount exceeds the new subtotal) and an `order_events` row of type
`items` records the diff. The UI is `components/admin/order-items-editor.tsx`, shared with the
new-order screen.

## Admin orders screen

`order-query.server.ts` turns URL search params into SQL: text search (name/phone/number),
stage, status key, parcel, date range, region, source, landing page, product, delivery type, plus flags
(`duplicate`, `returned_before`) computed from other orders with the same normalised phone.
`orders-export.ts` reuses the exact same filters for the CSV (UTF-8 BOM, formula-injection guarded).

The detail screen (`routes/admin/order.tsx`) adds: status buttons grouped by stage with a note, item editing, timeline, customer
history by phone, attribution, profit for the order, WhatsApp/call shortcuts and a
"copy for the courier" block.

## Money on an order

`subtotal` (sum of line totals) − `discount` + `shipping_price` = `total`.
`cost_total` is the snapshot of product costs; profit = `subtotal − discount − cost_total`,
counted only for delivered orders in analytics.
