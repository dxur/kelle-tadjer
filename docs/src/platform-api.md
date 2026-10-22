# Tadjer platform API contract

Every deployed store checks its subscription against the central Tadjer API. This document is the
contract the central service must implement. A working mock is in `scripts/mock-platform.ts`.

## Store configuration

| Name | Kind | Purpose |
|---|---|---|
| `PLATFORM_API_URL` | var (`wrangler.jsonc`) | Base URL, e.g. `https://api.tadjer.dz`. **Empty = unmanaged**: the store never locks. |
| `PLATFORM_LICENSE_KEY` | secret | Identifies this store. Sent as `Authorization: Bearer <key>`. |
| `PLATFORM_WEBHOOK_SECRET` | secret | Shared secret for verifying webhooks from the API. |

```sh
bunx wrangler secret put PLATFORM_LICENSE_KEY
bunx wrangler secret put PLATFORM_WEBHOOK_SECRET
```

## 1. License check — store → API

The store calls this every 6 hours (cron), whenever its cached state is older than 12 hours, and
when an admin presses **Check status now** on `/admin/billing`.

```
POST {PLATFORM_API_URL}/v1/license/check
Authorization: Bearer {PLATFORM_LICENSE_KEY}
Content-Type: application/json

{ "host": "kelle.dz", "version": "1.0.0" }
```

Response `200`:

```json
{
  "license": {
    "status": "active",
    "plan": "Pro — monthly",
    "expiresAt": "2026-10-21T00:00:00Z",
    "graceDays": 3,
    "message": "Optional note shown on the billing page",
    "payment": {
      "amount": "3 500 DA / month",
      "instructions": "BaridiMob / CCP …\nSend the receipt on WhatsApp.",
      "url": "https://pay.tadjer.dz/…",
      "whatsapp": "213555000000",
      "email": "billing@tadjer.dz",
      "phone": "0555 00 00 00"
    }
  }
}
```

| Field | Notes |
|---|---|
| `status` | `active` · `trial` · `expired` · `suspended`. `expired`/`suspended` lock the store immediately. |
| `expiresAt` | ISO date or epoch ms. The store locks by itself after `expiresAt + graceDays`, even if the API is unreachable. `null` = no end date. |
| `graceDays` | 0–30. Extra days after `expiresAt` before locking. |
| `payment.*` | All optional; shown to the store admin on `/admin/billing`. |

Any non-2xx response or network error keeps the last known state (and is shown as "last check failed").

## 2. Webhook — API → store

Push changes immediately (payment received, suspension, …):

```
POST https://{store-domain}/api/platform/webhook
Content-Type: application/json
X-Tadjer-Timestamp: 1790000000            (unix seconds; must be within 5 minutes)
X-Tadjer-Signature: <hex HMAC-SHA256(PLATFORM_WEBHOOK_SECRET, "{timestamp}.{raw body}")>
```

Bodies:

```json
{ "event": "license.updated", "license": { …same object as above… } }
```

```json
{ "event": "license.refresh" }
```

`license.refresh` makes the store call the check endpoint itself. The store answers
`{ "ok": true, "status": "active", "locked": false }`, or `401` for a bad/stale signature.

## What "locked" does

* Storefront, landing pages, checkout and tracking return a neutral **503 "temporarily unavailable"** page.
* `/admin/login` still works. After signing in, every admin page redirects to `/admin/billing`
  (payment instructions + **Check status now**). Language and own-account settings stay available.
* Changes reach all Cloudflare locations within about a minute.

## Testing locally

```sh
bun scripts/mock-platform.ts          # terminal 1
# add to .dev.vars:
#   PLATFORM_API_URL=http://127.0.0.1:8788
#   PLATFORM_LICENSE_KEY=dev-license
#   PLATFORM_WEBHOOK_SECRET=dev-webhook-secret
bun run dev                           # terminal 2
```

Open `http://127.0.0.1:8788/set?status=expired` to lock the store, `…/set?status=active&days=3`
to see the "ends soon" warnings, and `…/set?status=active&days=30` to restore.
