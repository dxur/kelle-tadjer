# Staff & permissions

The shop has several jobs — confirmation agents call customers, fulfillment packs and ships,
an accountant records money, production deals with the workshop. Each sees only what their job needs.

## Model

| Column | Meaning |
|---|---|
| `admins.role` | `owner` — everything, including Settings, Team and API tokens. `staff` — only its permissions. |
| `admins.permissions` | JSON array of permission strings. `NULL` = legacy staff (everything except `orders.delete`, Settings and Team) so accounts created before permissions keep working. |
| `admins.job` | the preset the member was set up from (`confirmation`, `fulfillment`, …). Display only. |

The list lives in `app/lib/permissions.ts` (shared by server and UI):

| Permission | Grants |
|---|---|
| `dashboard.view` | the dashboard (revenue, profit). Without it `/admin` redirects to `homePath()`. |
| `orders.view_all` | every order. Without it: only orders assigned to me + unassigned ones. |
| `orders.confirm` | moves within the **new / confirmed / cancelled** stages (and their team statuses such as "No answer"), edit customer details and items |
| `orders.fulfill` | moves within the **shipped / delivered / returned** stages, send to the courier |
| `orders.assign`, `orders.export`, `orders.delete` | as named |
| `catalog.manage`, `marketing.manage`, `shipping.manage` | products & categories; landing pages & ad spend; delivery prices & courier account |
| `finance.view` | costs, margins, finance screens. Without it, order cost/profit are **not sent** to the browser. |
| `finance.manage` | record expenses, supplier payments, courier settlements |
| `production.manage` | suppliers, materials, purchases, workshop batches |

Presets (`ROLE_PRESETS`): manager, confirmation, fulfillment, accountant, production. Picking one
fills the checkboxes; what is stored is the list.

## Order pipeline and ownership

- A status change needs the permission of **both** the current and the target *stage*
  (`canMoveOrder`; stages are listed in `CONFIRM_STAGES` / the rest). A status inside the same stage needs only that stage's permission; `allowedTargets` lists what a user may pick. A confirmation agent can't mark an order delivered; fulfillment can't un-confirm.
- `setOrderStatus(env, ids, statusKey, actor)` silently skips orders the actor may not move and returns
  how many changed. Automatic changes (courier sync, cron) pass `SYSTEM_ACTOR`.
- `orders.assigned_to`: agents without `orders.view_all` claim an unassigned order the first time
  they change its status. Managers with `orders.assign` (re)assign from the list or the order page.
  The Team page shows each member's last-30-day orders, confirmation rate and delivery rate.

## Guards

```ts
const admin = await requireAdmin(env, request, "finance.view");              // one permission
await requireAdmin(env, request, ["orders.fulfill", "shipping.manage"]);     // any of these
await requireAdmin(env, request, "owner");                                   // owner only
if (!can(admin, "finance.manage")) return { ok: false, error: "forbidden" }; // per intent
```

The sidebar (`NAV` in `routes/admin/layout.tsx`) hides items with the same rules; hiding is
cosmetic — every loader and action checks on the server.
