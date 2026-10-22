# Analytics & tracking

Three layers: first-party counters, order attribution, ad pixels.

## 1. First-party counters

Browser (`app/lib/client.ts` → `trackEvents` / `useTrackView`) sends a beacon to
`/api/track`; the route (`app/routes/api/track.ts`) writes counters into `daily_stats`.
No cookies, nothing personal: "already counted today" is a `localStorage` flag per scope and day.

| Metric | Counted |
|---|---|
| `views` | every page load |
| `visitors` | first load of the day for that scope (unique browser/day) |
| `add_to_cart` | first add-to-cart of the day (store + the product) |
| `checkout` | first checkout start of the day (store: checkout page; landing: first focus in the order form) |
| `source` | traffic source of a new visitor, `dim` = facebook/instagram/tiktok/google/direct/… |
| `device` | `dim` = mobile / tablet / desktop (from the user agent, server-side) |

Scopes: `store`, `page:<id>`, `product:<id>`. Source and device are recorded for store and landing
scopes only (fewer writes). Bots are skipped (`isbot`), as is the admin preview and a locked store.

Classification lives in `app/lib/traffic.ts` (`classifySource`, `deviceOf`) and is used for **both**
visits and orders, so the numbers line up. Orders store `traffic_source` and `device` columns.

## 2. Order attribution

`captureAttribution()` records first-touch UTM tags, click ids (`fbclid`/`ttclid`/`gclid`) and the
referrer per session; the order payload carries them, and `createOrder` stores
`utm_*`, `referrer`, `traffic_source`, `device`, `page_id`, `ip`, `country`, `user_agent`.

## 3. Ad pixels

`app/lib/client.ts` injects Meta and TikTok pixels (ids from settings, or per landing page) and fires
`ViewContent`, `AddToCart`, `InitiateCheckout`, `Purchase`. If access tokens are set, purchases are
**also** sent server-side (Meta CAPI / TikTok Events API, `integrations.server.ts`) with the same
`event_id` so the platforms deduplicate.

## Dashboard maths

All of it comes from one `db.batch` in `app/lib/server/analytics.server.ts` (`getDashboard`).

| Number | Definition |
|---|---|
| Confirmation rate | confirmed-or-later ÷ orders already called (excludes `new`) |
| Delivery rate | delivered ÷ (delivered + returned) |
| Conversion | orders ÷ visitors (falls back to views for days before visitor tracking) |
| AOV | total ÷ orders, excluding cancelled |
| Gross profit | delivered goods − product cost |
| Net profit | gross profit − ad spend |
| CPA | ad spend ÷ confirmed orders |
| ROAS | delivered revenue ÷ ad spend |
| Funnel | visitors → add to cart → checkout → orders → confirmed → delivered |

Revenue is attributed to the **order date**, not the delivery date. In the combined funnel, a landing
page's "form started" also counts as the cart step (landing pages have no cart), so every step stays
≤ the previous one. Everything is filterable by date range and by landing page; the previous period
is computed for the deltas.
