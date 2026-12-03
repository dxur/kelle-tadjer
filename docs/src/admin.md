# Admin panel

`/admin/*`, one file per screen in `app/routes/admin/`. Blue "Tadjer" chrome (`.admin-theme`),
independent of the store's theme. Rendered in the browser — see [Request lifecycle](./request-lifecycle.md).

| Screen | File | What it does |
|---|---|---|
| Dashboard | `dashboard.tsx` | KPIs, chart, funnel, devices, traffic, per-source, products, wilayas, campaigns |
| Orders | `orders.tsx`, `order.tsx`, `orders-export.ts` | filters, bulk status, detail, CSV |
| Products | `products.tsx`, `product.tsx` | list with 30-day stats; editor with options/variants/images |
| Categories / Shipping | `categories.tsx`, `shipping.tsx` | localized names; wilaya prices |
| Landing pages | `pages.tsx`, `page-editor.tsx`, `page-preview.tsx` | see [Landing pages](./landing-pages.md) |
| Ad spend | `marketing.tsx` | manual spend per day and page → CPA / ROAS / net profit |
| Settings | `settings.tsx` (owner only) | tabs: general, appearance, checkout, tracking, integrations, advanced |
| Team & account | `team.tsx` | own profile/password; owners manage staff |
| Subscription | `billing.tsx` | licensing state, payment info, "check now" |
| Auth | `login.tsx`, `setup.tsx`, `logout.ts` | first-run setup needs `SETUP_TOKEN` |

## Auth

`app/lib/server/auth.server.ts`. PBKDF2-SHA256 (iterations from `PASSWORD_ITERATIONS`, default
20 000, re-hashed on login when the setting changes), random 32-byte session token stored as its
SHA-256, `HttpOnly; SameSite=Lax` cookie, 30 days. Failed logins are rate-limited per IP **and** per
account (8 per 15 min) via KV.

`requireAdmin(env, request, role?, { allowLocked })` is the single guard: session → role
(`owner` or a permission — see [Staff & permissions](./permissions.md)) → same-origin check on mutations → subscription lock. Call it first in every
admin loader and action; `/admin/*` also gets `no-store` and `noindex` headers in the Worker.

## Shared patterns

```ts
const { t, money, date, tr, admin, locales } = useAdmin();     // layout data + helpers
const save = useJsonAction({ onSuccess: … });                  // posts JSON, toasts the result
save.submit({ intent: "save", ...form });                      // actions switch on `intent`
```

Widgets in `app/components/admin/kit.tsx`: `PageHeader` (title + back), `LocalizedInput` (one tab per
enabled locale, marks missing translations), `MoneyInput` (major units in, minor units out),
`ImageField` / `ImageList` (upload + reorder), `StatCard` (+ `change()` for deltas), `Pagination`,
`SortButtons`, and the `th` / `td` class strings used by every table.

`app/components/ui.tsx` holds the primitives: `Button`, `Input` (auto text direction), `Select`,
`Switch`, `Field`, `Card`, `Badge`, `Modal` (native `<dialog>`), `Dropdown`, `EmptyState`, `toast`.

## Header & notifications

`admin/layout.tsx` renders sidebar + header (order search, language menu, bell, account menu) and
polls `/admin/notifications` every minute: new orders, low stock, subscription warnings. The unread
marker is per browser (`localStorage`). When the subscription is inactive, every nav item except
Subscription is disabled.
