# Platform licensing

Each store holds a licence issued by the central Tadjer API. Code: `app/lib/server/platform.server.ts`,
admin screen `app/routes/admin/billing.tsx`, webhook `app/routes/api/platform-webhook.ts`.
Wire protocol: [Platform API contract](./platform-api.md).

## State

Stored as the `platform` row in `settings`, mirrored to KV, memoised ~15 s per isolate:

```ts
{ status: "active" | "trial" | "expired" | "suspended" | "pending" | "unmanaged",
  plan, expiresAt, graceDays, message, payment: {…}, checkedAt, source, lastError }
```

- **`PLATFORM_API_URL` empty → `unmanaged`**: no checks, never locks. That's the local-dev default.
- **Expiry is evaluated locally** from `expiresAt + graceDays`, so a store still locks on time if the
  API is unreachable, and an API outage never locks a paying store early.
- Updated three ways: cron every 6 h (`scheduled()` in `workers/app.ts`), a signed webhook, and the
  admin's "check now" button.

## What "locked" does

Enforcement lives **inside the app**, not in front of it, so scripts, styles and images always load:

| Surface | Behaviour |
|---|---|
| Storefront, landing pages | `LockedView` — the store's own logo, colors and language, HTTP 503 |
| Checkout, `/api/track` | refuse (`store_unavailable`) |
| Admin | `requireAdmin` redirects everything to `/admin/billing`; nav is disabled |
| Login, billing, team, notifications | stay reachable (`allowLocked: true`) |

## Local testing

```sh
bun run mock:platform     # implements the contract on :8788
# uncomment PLATFORM_* in .dev.vars, restart dev
open http://127.0.0.1:8788/set?status=expired        # lock
open "http://127.0.0.1:8788/set?status=active&days=3" # about to expire
```

The mock pushes a signed webhook on each change; if it can't reach the dev server (IPv6 vs IPv4),
press "check now" in the admin instead.
