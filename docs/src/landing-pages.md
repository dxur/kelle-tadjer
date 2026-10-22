# Landing pages

Standalone pages for ad tests, deliberately **not** branded like the store: their own colors, font,
width, pixels and locale. One product per page. Served at `/p/:slug`.

- Data + types: `pages` table, `LandingPage` / `Block` in `app/lib/types.ts`, `pages.server.ts`.
- Loader: `landing.server.ts` → `loadLanding()` returns page, product, regions, pixels, checkout rules.
- Renderer: `app/components/landing/landing-view.tsx`.
- Editor: `app/routes/admin/page-editor.tsx`; list: `admin/pages.tsx`; preview: `admin/preview/:id`.
- Defaults for a new page: `app/lib/page-templates.ts` (`defaultBlocks`, `newBlock`).

## Blocks

A page is an ordered JSON array of blocks, each `{ id, type, …fields }`:

`hero`, `image`, `gallery`, `text`, `features`, `reviews`, `faq`, `countdown`, `video`,
`order_form`, `cta`, `html`, `spacer`.

Adding a block type means touching four places: the union in `types.ts`, the default in
`page-templates.ts`, the renderer's `switch` in `landing-view.tsx`, and the editor fields in
`page-editor.tsx` (plus `block.<type>` in the three dictionaries).

### `order_form`

The conversion block: optional product options, **quantity offers** (`{ qty, price, label, badge }`,
e.g. "2 pieces for 7,000"), customer fields, totals, thank-you text. Offers are indexed; the server
re-reads `offers[index]` from the stored page, so the price can't be forged.

## Editor

Left: tabs — **Blocks** (add/reorder/duplicate/delete, each with its own fields), **Settings**
(name, slug, locale, product, SEO, favicon), **Design** (colors, font, radius, max width),
**Tracking** (use store pixels or per-page pixel ids). Right: a phone-sized iframe of
`/admin/preview/:id`; unsaved changes stream into it via `postMessage`, so the preview updates as
you type.

Status: `draft` (only visible in preview) → `published` → `archived`.

## Tracking

Each page counts its own visitors under scope `page:<id>`; orders keep `page_id`. That's what the
dashboard's "Performance by source" and the landing pages list compare. Per-page pixel ids let a
test run on a separate ad account. Duplicating a page is the intended A/B workflow.

> Custom domains per landing page were removed. The `pages.hostname` column still exists, unused.
