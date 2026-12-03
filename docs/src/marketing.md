# Marketing & ad spend (`/admin/marketing`)

Every marketing cost lives in one ledger (`ad_spend`), attributed to a product. Viewing and changing
it needs `marketing.manage`. Money is integer minor units; days are `YYYY-MM-DD` in the store timezone.

## Spend model

- **Attribution.** `ad_spend.product_id` ties a row to a product. `NULL` is general (brand) spend and
  shows as "General (no product)". `scope` is `store` or `page:<id>`. Picking a landing page with no
  product takes that page's product.
- **Currencies.** `amount` is always the store-currency figure the reports use (profit, CPA, ROAS).
  When the bill was in another currency, `amount_foreign` (minor units of `currency`), `currency` and
  `fx_rate` (store currency per 1 unit) keep the original. `amount = round(amount_foreign × fx_rate)`.
  The rate is fixed per entry; changing the saved Meta rate does not rewrite old rows.
- **Sources.** `source = manual` rows are typed in. `source = meta` rows come from the Meta import.
  Manual rows can be deleted; imported rows cannot (the next import would recreate them).
- **Platforms.** meta, tiktok, google, snapchat, influencer, other. Only Meta has an import.

## Meta import (read-only)

What you need:

1. Business Manager → Business settings → Users → **System users**: create one, give it the
   **ads_read** permission on the ad accounts, and generate a token for it.
2. The ad account IDs (digits, with or without the `act_` prefix), comma-separated.
3. In Marketing → **Meta account**: paste the token, the IDs, and the exchange rate (store currency per
   1 unit of the ad account currency, e.g. `250` for USD). Switch **Import on**, then **Test connection**
   to see the accounts the token can read.

How it runs:

- **Import last 30 days** runs on demand. **Auto-sync every 6 hours** (a cron that also runs the license
  check) re-reads the last 3 days, so late corrections from Meta are picked up.
- Reads are per campaign and per day (`insights`, `level=campaign`, `time_increment=1`). Spend is stored
  per campaign and day, upserted on `(source, campaign_id, day)`, so re-running is safe.
- A missing exchange rate stops the import with a message before anything is written.
- The token is write-only: the screen shows only its last four characters. It is never logged; errors
  from Meta are shown with the token removed.

Campaign → product mapping (**Campaigns** tab):

- The first time a campaign is seen, the import guesses its product or landing page: a product slug or
  SKU, or a landing page slug, found inside the campaign name. Only a single unambiguous match counts.
- Unmapped campaigns are highlighted. Choose the product and landing page per campaign; saving
  re-attributes that campaign's spend rows at once.
- The guess is only made once; later imports keep your choice.

## Out of scope on purpose

The app never creates, edits, pauses or boosts ads. The Meta integration only reads spend, so it needs
no `ads_management` permission and cannot spend money. Ad creation stays in Meta's own tools.
