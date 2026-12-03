# API & AI (MCP)

The store exposes an [MCP](https://modelcontextprotocol.io) server at `/mcp`, so the owner and staff can run
the shop from Claude: look up orders, change statuses, ship to ZR Express, read the dashboard and the P&L,
record expenses, check stock and the workshop.

Code: `app/routes/api/mcp.ts` (transport), `app/lib/server/mcp/tools.server.ts` (tools),
`app/lib/server/mcp/tokens.server.ts` (tokens). Screen: `/admin/api` (owner only).

## Endpoint and auth

- `POST /mcp`, Streamable HTTP, **stateless**: one JSON-RPC message or a batch per request, answered with
  `application/json`. No sessions, no server-sent events. `GET` returns 405.
- `Authorization: Bearer kst_…`. Create the token in **API & AI (MCP)**. It is shown once.
- A token acts as one active team member: same role, same permissions. Disabling the member, or revoking
  the token, cuts access at once. Expired tokens are refused.
- Failed token checks are rate limited per IP: 10 per 15 minutes.
- When the subscription is locked, the endpoint answers 403.
- Only a SHA-256 of the token is stored. `last_used_at` is updated at most every 5 minutes.

## Connect

Claude Code:

```bash
claude mcp add --transport http kelle-store https://<your-store>/mcp --header "Authorization: Bearer <token>"
```

Other clients, JSON:

```json
{ "mcpServers": { "kelle-store": { "type": "http", "url": "https://<your-store>/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

Smoke test against a local server: `URL=http://localhost:5173/mcp TOKEN=kst_… bun scripts/mcp-smoke.ts`.

## Conventions for tools

- **Money is DZD in major units** in inputs and outputs (`3900` = 3,900 DZD). D1 keeps minor units.
- Orders are referenced by **number** (`1042`) or **id** (uuid). Bulk tools take up to 100 (`ship_orders`: 15).
- `tools/list` shows only the tools the token may use. `tools/call` on any other name answers "Unknown tool".
- Tool failures (bad argument, not allowed, not found) come back as `isError: true` with a message the model can
  act on. They are not protocol errors.

## Tools

| Tool | Needs | What it does |
|---|---|---|
| `list_orders` | any orders access | Filter by status, text, dates, agent. Respects agent scoping. |
| `get_order` | any orders access | Full order, timeline and parcels. Cost and profit with `finance.view`. |
| `update_order_status` | any orders access | Move up to 100 orders. Per-order stage rules. Returns `skipped` with reasons. |
| `add_order_note` | any orders access | Note on the timeline. |
| `assign_orders` | `orders.assign` | Assign to a member, `me`, or `none`. |
| `ready_to_ship` | `orders.fulfill` | Confirmed orders without a parcel. |
| `ship_orders` | `orders.fulfill` | Create ZR Express parcels, 1 to 15 orders. |
| `sync_shipment` | `orders.fulfill` | Refresh one order's parcel from the courier. |
| `list_parcels` | `orders.fulfill` | Parcels by state (`active`, `all`, `delivered`, `returned`, `issues`). |
| `dashboard_stats` | `dashboard.view` | KPIs for a period and the previous period. |
| `finance_report` | `finance.view` | P&L and cash position. |
| `list_expenses` | `finance.view` | Expenses in a period. |
| `add_expense` | `finance.manage` | Record an expense. |
| `list_products_stock` | `catalog.manage` or `production.manage` | Stock and price per product and variant. Low stock at 5 or less. Cost with `finance.view`. |
| `production_overview` | `production.manage` | Materials, open workshop batches, supplier balances. |
| `list_categories` | `catalog.manage` | Categories with product counts. |
| `save_category` | `catalog.manage` | Create, or partially update, a category. |
| `get_product` | `catalog.manage` | Full product: names, descriptions, options, variants, images. Cost with `finance.view`. |
| `save_product` | `catalog.manage` | Create (inactive by default) or partially update a product, incl. options. |
| `update_variants` | `catalog.manage` | Price, cost, stock, SKU, active per variant. |
| `list_pages` | `marketing.manage` | Landing pages with status and 30-day views, orders, ad spend. |
| `get_page` | `marketing.manage` | One page in full, blocks included (offer prices in DZD). |
| `create_page` | `marketing.manage` | New page, draft by default; default COD layout or given blocks. |
| `update_page` | `marketing.manage` | Title, slug, locale, status (publish / unpublish / archive), product, theme, SEO, tracking, all blocks. |
| `edit_page_blocks` | `marketing.manage` | Update, insert, remove, move blocks, atomically. |
| `duplicate_page` | `marketing.manage` | Copy as a draft (A/B variant). |
| `delete_page` | `marketing.manage` | Permanent; needs `confirm_slug`. |
| `list_customers` / `get_customer` | `orders.view_all` | Customers by phone, with order history. |
| `update_customer` | `orders.view_all` | Note, blocked flag. |
| `list_ad_spend` / `add_ad_spend` / `delete_ad_spend` | `marketing.manage` | Ad spend by day, platform, product or page. |

Blocks are validated like the editor's: unknown block types or fields are refused, and missing fields get the
editor's defaults. Every page write bumps the `pages` cache version, so the live page updates at once.

Periods (`preset`): `today`, `yesterday`, `7d`, `30d` (default), `month`, `90d`, or `from` and `to` (`YYYY-MM-DD`,
store timezone).

## Operations

- Revoke a token in **API & AI (MCP)**. Revocation deletes the row.
- Tool errors are logged by tool name only, because arguments can hold customer data.
