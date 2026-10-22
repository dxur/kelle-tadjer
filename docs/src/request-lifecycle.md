# Request lifecycle

`workers/app.ts` runs before React Router, in this order:

1. **`/favicon.ico`** → empty 404 (no default icon; pages set their own).
2. **Licensing refresh** — if `PLATFORM_API_URL` is set, read the cached state and, when stale,
   refresh in the background (`ctx.waitUntil`). Never blocks the response.
3. **`/media/*`** → R2 object + Cache API, `immutable` for a year. Never reaches React Router.
4. **Page cache** — for cacheable GETs, build a key and return the stored response on a hit
   (`x-page-cache: HIT`). See [Caching & performance](./performance.md).
5. **React Router** handles the request; the response gets security headers, and admin responses
   additionally get `no-store`, `noindex`, `SAMEORIGIN`.

`scheduled()` in the same file runs the 6-hourly licensing check (cron in `wrangler.jsonc`).

## Inside React Router

- **Document request** → matched routes' `loader`s run in parallel → HTML.
- **Client navigation** → same loaders, fetched as `<path>.data`. Cheap: no HTML rendering.
- **Mutations** → `action` on the route the form/fetcher posts to, then loaders revalidate.

**The admin is client-rendered.** `app/routes/admin/layout.tsx` exports `clientLoader` with
`clientLoader.hydrate = true` and a `HydrateFallback`, so the server runs admin loaders (auth +
data) but sends a skeleton instead of rendered HTML — that's what keeps admin pages inside the CPU
budget. Storefront and landing pages are fully server-rendered (they need SEO and fast first paint).

## Getting to the environment

```ts
export async function loader({ request, context }: Route.LoaderArgs) {
  const env = envOf(context);          // typed AppEnv: DB, CACHE, MEDIA, vars, secrets
  waitUntil(context, somePromise);     // background work after the response
}
```

## Conventions for loaders and actions

- **Admin routes** start with `await requireAdmin(env, request)` — it enforces the session, the
  role, a same-origin check on mutations, and the subscription lock. Pass
  `{ allowLocked: true }` only for billing/team/notifications.
- **Public pages** return `htmlLocale` in their loader data; `app/root.tsx` picks the deepest one to
  set `<html lang dir>`.
- **Admin mutations** post JSON with an `intent` field and return `ActionResult`
  (`{ ok: true } | { ok: false, error }`); the client uses `useJsonAction` (`app/lib/admin.ts`),
  which toasts the translated error.
- **Public mutations** (orders) go through `handleCheckout` in `checkout.server.ts`.
