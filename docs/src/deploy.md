# Deploying Tadjer to Cloudflare

One store = one Cloudflare Worker + one D1 database + one R2 bucket + one KV namespace.
Everything below runs from the project folder.

## 0. Before you start

* **Plan: the free plan works.** Every request is tuned to stay under its 10 ms CPU limit (admin
  pages render in the browser, public pages come from the edge cache, login hashing is light).
  Free limits to watch as you grow: 100k requests/day, 1,000 KV writes/day. Workers Paid ($5/month)
  lifts them; then also set `PASSWORD_ITERATIONS = "100000"` in `vars` for stronger password hashing.
* **R2** must be enabled once in the dashboard (R2 → Enable). Cloudflare asks for a payment method
  even though the free tier (10 GB) covers a normal store.
* **Domain** (recommended): the store's domain must use Cloudflare nameservers.

```sh
bunx wrangler login
```

## 1. Create the resources

```sh
bunx wrangler d1 create kelle-db --location=weur      # Western Europe = closest region to Algeria
bunx wrangler r2 bucket create kelle-media
bunx wrangler kv namespace create CACHE
```

Copy the two ids printed by the commands into `wrangler.jsonc`:

```jsonc
"d1_databases": [{ "binding": "DB", "database_name": "kelle-db", "database_id": "<D1 id>", ... }],
"kv_namespaces": [{ "binding": "CACHE", "id": "<KV id>" }],
```

## 2. Create the tables

```sh
bun run db:migrate     # applies migrations/ to the remote D1
bun run db:seed        # adds the 58 wilayas (prices at 0, set them in Admin → Shipping)
```

Later updates don't need this step: `bun run deploy` applies new migrations before deploying.

## 3. Configuration

Plain values live in `wrangler.jsonc` → `vars`:

| Var | Value |
|---|---|
| `SECURE_COOKIES` | `"1"` (keep it; HTTPS is always on) |
| `PLATFORM_API_URL` | your Tadjer API URL, or `""` to run without subscription checks |
| `TURNSTILE_SITE_KEY` | Turnstile site key, or `""` |

Secrets (never in the file):

```sh
bunx wrangler secret put SETUP_TOKEN               # any long random string, used once for the first admin
bunx wrangler secret put PLATFORM_LICENSE_KEY      # only if PLATFORM_API_URL is set
bunx wrangler secret put PLATFORM_WEBHOOK_SECRET   # only if PLATFORM_API_URL is set
bunx wrangler secret put TURNSTILE_SECRET_KEY      # only if you use Turnstile
```

> The first `secret put` may offer to create the Worker before it's deployed; answer yes.

## 4. Deploy

```sh
bun run deploy          # builds, then uploads the Worker
```

It prints a `https://kelle.<your-subdomain>.workers.dev` URL. The site works there immediately.

## 5. Custom domain

Cloudflare dashboard → **Workers & Pages → kelle → Settings → Domains & Routes → Add → Custom domain**
→ `yourstore.dz` (and `www.yourstore.dz` if you want it). Or add to `wrangler.jsonc` and redeploy:

```jsonc
"routes": [{ "pattern": "yourstore.dz", "custom_domain": true }],
```

Store and landing pages are served from Cloudflare's edge cache (on `workers.dev` and on your
domain). Each deploy and each admin change starts a fresh cache automatically.

## 6. First login

1. Open `https://yourstore.dz/admin/setup`, enter the `SETUP_TOKEN`, and create the owner account.
   The setup page disables itself as soon as one admin exists.
2. **Settings:** store name, logo, favicon, languages, colors, contact, pixels.
3. **Shipping:** set home/desk prices per wilaya.
4. **Products**, then **Landing pages**.

## Updating later

```sh
bun run deploy          # applies pending database migrations first, then builds and deploys
```

Deploys are atomic: visitors keep the old version until the new one is live. To undo one:
`bunx wrangler rollback`.

## Optional: deploy from GitHub

Push the project to a GitHub repo, then **Workers & Pages → kelle → Settings → Builds → Connect**.
Build command `bun run build`, deploy command `bunx wrangler deploy`. Every push to `main` deploys.
Migrations still need `bun run db:migrate` (run it before merging a change that adds one).

## Useful commands

```sh
bunx wrangler tail                                   # live logs
bunx wrangler d1 export kelle-db --remote --output=backup.sql   # database backup
bunx wrangler d1 execute kelle-db --remote --command "SELECT COUNT(*) FROM orders"
```

D1 also keeps 30 days of automatic point-in-time recovery ("Time Travel"):
`bunx wrangler d1 time-travel restore kelle-db --timestamp=<ISO time>`.
