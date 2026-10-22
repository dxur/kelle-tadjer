# Storefront

Routes in `app/routes/store/`, all nested under `layout.tsx`, which is mounted under an optional
language segment: `/`, `/fr`, `/fr/product/x`.

| Route | File | Notes |
|---|---|---|
| `/` | `home.tsx` | hero, categories, featured, grid (first 24 server-rendered, "show more" reveals the rest) |
| `/product/:slug` | `product.tsx` | gallery (3:4 frame, blurred backdrop), options, sticky buy bar, JSON-LD |
| `/category/:slug` | `category.tsx` | filtered grid |
| `/cart` | `cart.tsx` | cart lives in `localStorage` only |
| `/checkout` | `checkout.tsx` | customer form + summary; action → `handleCheckout` |
| `/order/:id` | `order.tsx` | confirmation; id is an unguessable uuid, phone is masked, 30-day window |

## The layout decides everything shared

`store/layout.tsx` resolves the locale (404 for an unknown or disabled one, 301 from `/ar` to `/`
when Arabic is the default), loads settings and categories, injects the theme CSS variables and the
font, and renders header, footer, WhatsApp button and pixels. When the subscription is inactive it
returns `lockedData(...)` with status 503 and renders `LockedView` instead.

Child routes read shared data with `useStore()` (`app/lib/store.ts`), which also provides
`t`, `money`, `tr` (localized field), `href` (locale-aware link) and `storeName`.

## Theming

Settings hold a `theme` object; `themeCss()` turns it into CSS variables (`--c-primary`, `--c-bg`,
`--radius`, `--font`) on `:root`, and Tailwind maps them (`bg-primary`, `text-fg`, `border-line`,
`rounded-[var(--radius)]`). The admin uses the same variable names under `.admin-theme`, so shared
components work in both.

## Cart

`app/lib/client.ts`: `localStorage` key `kelle_cart_v2`, exposed through `useCart()` /
`cart.add|setQty|remove|clear`. Lines store a display snapshot (name, price, image) — the server
re-prices at checkout. Because the cart is client-side, storefront HTML is identical for everyone,
which is what makes the page cache possible.

## SEO

`app/components/store/meta.ts` builds titles, description, Open Graph and `theme-color` from settings
and the page. `/robots.txt` and `/sitemap.xml` are resource routes; the sitemap lists every enabled
locale for every product and category. Admin and checkout pages are `noindex`.
