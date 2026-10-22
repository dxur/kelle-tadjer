# Tadjer

COD e-commerce platform for Cloudflare: storefront, standalone landing pages, and an admin panel
with analytics. Runs entirely on Cloudflare: Workers (SSR), D1 (data), R2 (images), KV (cache and state).

## Run locally

```sh
bun install
bun run db:migrate:local      # first time: create tables
bun run db:seed:local         # first time: 58 wilayas
bun run dev                   # http://localhost:5173
```

First admin: open `/admin/setup` and use the `SETUP_TOKEN` from `.dev.vars` (copy `.dev.vars.example`).

## Architecture

How the code is organised, what lives where, and the rules to follow:
the book in [`docs/`](docs/src/introduction.md) (`cd docs && mdbook serve`).

## Deploy

Step-by-step guide: [docs/src/deploy.md](docs/src/deploy.md). Short version:

```sh
bunx wrangler login
bunx wrangler d1 create kelle-db --location=weur   # put the id in wrangler.jsonc
bunx wrangler r2 bucket create kelle-media
bunx wrangler kv namespace create CACHE            # put the id in wrangler.jsonc
bun run db:migrate && bun run db:seed
bunx wrangler secret put SETUP_TOKEN
bun run deploy
```

## Platform subscription

Stores check their license against the central Tadjer API. See [docs/src/platform-api.md](docs/src/platform-api.md).
Test locally with `bun run mock:platform` and the commented lines in `.dev.vars.example`.

## Layout

| Path | What |
|---|---|
| `app/routes/store` | storefront (`/`, `/fr`, `/en`…) |
| `app/routes/landing` | landing pages `/p/:slug` |
| `app/routes/admin` | admin panel |
| `app/lib/server` | D1 queries, auth, orders, analytics, licensing |
| `app/i18n` | UI translations (en is the key source; ar/fr are type-checked against it) |
| `migrations/` | D1 schema |
| `workers/app.ts` | Worker entry: media, subscription gate, cron |
