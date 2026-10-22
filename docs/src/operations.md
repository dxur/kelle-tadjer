# Operations

## Local development

```sh
bun install
bun run db:migrate:local && bun run db:seed:local   # first time
bun run dev                                          # http://localhost:5173
```

Create the first admin at `/admin/setup` with the `SETUP_TOKEN` from `.dev.vars`
(copy `.dev.vars.example`). Local D1/R2/KV live in `.wrangler/state` — deleting that folder resets
everything. Changing the D1 id in `wrangler.jsonc` also starts a fresh local database.

## Scripts

| Command | Does |
|---|---|
| `bun run dev` | dev server (Vite + workerd) |
| `bun run typecheck` | generates route/env types, then `tsc -b` — run before every commit |
| `bun run build` / `preview` | production build / run it locally in workerd |
| `bun run deploy` | applies pending D1 migrations, builds, deploys |
| `bun run db:migrate[:local]` / `db:seed[:local]` | schema / 58 wilayas |
| `bun run mock:platform` | local licensing API |

## Configuration

Plain values in `wrangler.jsonc` → `vars`; everything secret via `wrangler secret put`.
All of them are typed in `AppEnv` (`app/lib/server/db.server.ts`).

| Name | Kind | Meaning |
|---|---|---|
| `SECURE_COOKIES` | var | `"1"` in production |
| `PLATFORM_API_URL` | var | licensing API; empty = unmanaged |
| `TURNSTILE_SITE_KEY` | var | public key; anti-spam is active only with the secret too |
| `PASSWORD_ITERATIONS` | var | PBKDF2 cost (default 20 000; use 100 000 on Workers Paid) |
| `SETUP_TOKEN` | secret | required once, to create the first admin |
| `PLATFORM_LICENSE_KEY`, `PLATFORM_WEBHOOK_SECRET` | secrets | licensing |
| `TURNSTILE_SECRET_KEY` | secret | Turnstile verification |

Bindings: `DB` (D1), `MEDIA` (R2), `CACHE` (KV). Cron: `0 */6 * * *`.

## Deploying

See [Deploying](./deploy.md) for the full setup. Day to day it's `bun run deploy`;
`bunx wrangler rollback` undoes a bad one.

## Data

```sh
bunx wrangler d1 export kelle-db --remote --output=backup.sql
bunx wrangler d1 execute kelle-db --remote --command "SELECT COUNT(*) FROM orders"
bunx wrangler tail                       # live logs
```

D1 keeps 30 days of point-in-time recovery (`wrangler d1 time-travel`).

## Testing

There's no test suite. What exists, and what has been used to validate changes:

- `bun run typecheck` — catches route/loader/i18n mistakes (missing translations are type errors).
- Manual flows against `bun run preview` (real workerd), including headless-Chrome scripted runs.
- CPU benchmarking: run the built Worker in Bun with stub bindings and time each route; that's how
  the numbers in [Caching & performance](./performance.md) were produced.
