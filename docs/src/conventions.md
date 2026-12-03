# Conventions & gotchas

Things that will bite you, roughly in the order you'll meet them.

## Data

- **Money is integer minor units.** `390000` is 3,900.00 DZD. Convert at the edges only
  (`toMinor` on input, `formatMoney` on output). Never `price * 1.0` maths in SQL.
- **Translatable columns are JSON**, not text. Read with `parseLocalized` + `pick`, write with
  `JSON.stringify`. Searching them with `LIKE` works because Arabic isn't escaped by `JSON.stringify`.
- **Booleans are 0/1 integers.** `bool()` / `int()` in `db.server.ts`.
- **`db.batch()` is a transaction.** Use it for anything multi-statement; don't hand-roll `BEGIN`.
- **Timestamps are milliseconds**, but `daily_stats.day` / `ad_spend.day` are `YYYY-MM-DD` strings in
  the **store timezone** (`dayKey`, `zonedDayStart`).

## Caching

- After writing catalog/settings/pages data: `bump(env, …)`, or the storefront serves stale data for
  up to an hour.
- Never put per-visitor content into a cacheable public page — see [Caching & performance](./performance.md).
- The page-cache key must keep the build id.

## React Router

- `*.server.ts` must not be imported into components except with `import type`.
- Route types come from `./+types/<file>`; regenerate with `bun run typegen` after editing `routes.ts`.
- `/admin` is client-rendered: don't rely on server-rendered HTML there (no SEO, no `document` at SSR).
- Actions post JSON with an `intent`; keep returning `ActionResult` so `useJsonAction` can toast it.

## UI

- **Logical properties only** (`ms/me`, `ps/pe`, `text-start`, `[inset-inline-start]`) — the default
  language is RTL. Mirror icons with `rtl:rotate-180`.
- **A card inside a grid needs `min-w-0`**, otherwise a wide table stretches the column and the whole
  page scrolls sideways on phones. Wrap tables in `<div className="overflow-x-auto">`.
- Inputs default to `dir="auto"`; force `dir="ltr"` for numbers, phones and URLs.
- Icons come from `lucide-react`; there is no other component library. Add primitives to
  `components/ui.tsx` rather than a new dependency.

## Tooling

- **Wrangler under Bun can't upload files**: `wrangler d1 execute --file=…` fails against `--remote`.
  Pass the SQL inline (`--command "$(grep -v '^--' seed/wilayas.sql)"`), as `db:seed` does.
- `bun run deploy` applies migrations first — don't deploy schema-dependent code separately.
- Cloudflare's Cache API works on `*.workers.dev` too (contrary to older notes in some docs).
- Local D1 lives under `.wrangler/state`, keyed by database id.

## Product decisions worth knowing

- Cart, "seen today" flags and the evergreen countdown live in the visitor's browser only.
- Order ids are uuids; the public confirmation page relies on that (and masks the phone).
- Landing pages are intentionally brand-free; the store theme never leaks into them.
- `pages.hostname` is dead (custom domains removed) — the column stays for a possible comeback.
- Only `owner` reaches Settings, Team and API tokens; `staff` gets what its permissions allow — see
  [Staff & permissions](./permissions.md). Guard every loader **and** action; hiding a button is not a check.
