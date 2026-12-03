-- Team-defined order statuses, customers, attributed ad spend (incl. Meta import), capital,
-- and the new ZR Express platform (api.zrexpress.app).

-- ───────────── Order statuses ─────────────
-- orders.status stays the lifecycle STAGE that drives stock, finance and permissions:
--   new | confirmed | shipped | delivered | returned | cancelled   ('no_answer' is no longer used)
-- orders.status_key is the team's own status (settings key 'order_statuses', app/lib/order-status.ts).
-- Every status belongs to one stage; the built-in keys equal the stage names, plus 'no_answer' (stage new).
ALTER TABLE orders ADD COLUMN status_key TEXT;
UPDATE orders SET status_key = status;
UPDATE orders SET status = 'new' WHERE status = 'no_answer';
CREATE INDEX idx_orders_status_key ON orders(status_key, created_at);

-- ───────────── Customers ─────────────
-- A customer is a phone number (orders.phone_normalized). Totals are always computed from orders;
-- this table only keeps what the team writes about a phone.
CREATE TABLE customers (
  phone_normalized TEXT PRIMARY KEY,
  note             TEXT,
  is_blocked       INTEGER NOT NULL DEFAULT 0,   -- warn agents: fake orders, refuses parcels…
  admin_id         TEXT REFERENCES admins(id) ON DELETE SET NULL,
  updated_at       INTEGER NOT NULL
);

-- ───────────── Ad spend, attributed ─────────────
-- One table for every marketing spend (ads platforms, influencers…). product_id attributes it to a
-- product (NULL = general / brand). amount stays the store-currency amount the reports use;
-- amount_foreign + currency + fx_rate keep what the ad account really billed (USD on Meta).
ALTER TABLE ad_spend ADD COLUMN product_id TEXT REFERENCES products(id) ON DELETE SET NULL;
ALTER TABLE ad_spend ADD COLUMN amount_foreign INTEGER;       -- minor units of `currency`
ALTER TABLE ad_spend ADD COLUMN currency TEXT;                -- 'USD', 'EUR'… NULL = store currency
ALTER TABLE ad_spend ADD COLUMN fx_rate REAL;                 -- store currency per 1 unit of `currency`
ALTER TABLE ad_spend ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';  -- manual | meta
ALTER TABLE ad_spend ADD COLUMN campaign_id TEXT;             -- platform campaign id (imported rows)
CREATE INDEX idx_ad_spend_product ON ad_spend(product_id, day);
-- imported rows are upserted per campaign and day
CREATE UNIQUE INDEX idx_ad_spend_campaign_day ON ad_spend(source, campaign_id, day) WHERE campaign_id IS NOT NULL;
-- spend already entered for a landing page belongs to that page's product
UPDATE ad_spend SET product_id = (SELECT p.product_id FROM pages p WHERE 'page:' || p.id = ad_spend.scope)
WHERE scope LIKE 'page:%';

-- Campaigns seen by an import, and which product / landing page they advertise.
CREATE TABLE ad_campaigns (
  platform     TEXT NOT NULL,                  -- 'meta'
  campaign_id  TEXT NOT NULL,
  account_id   TEXT,
  name         TEXT NOT NULL,
  product_id   TEXT REFERENCES products(id) ON DELETE SET NULL,
  page_id      TEXT REFERENCES pages(id) ON DELETE SET NULL,
  status       TEXT,                           -- platform's effective status, display only
  last_day     TEXT,                           -- last day with spend
  updated_at   INTEGER NOT NULL,
  PRIMARY KEY (platform, campaign_id)
);

-- ───────────── Capital ─────────────
-- Money the owners put into the business or took out. Feeds the cash / equity estimate.
CREATE TABLE capital_movements (
  id          TEXT PRIMARY KEY,
  day         TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('injection', 'withdrawal')),
  amount      INTEGER NOT NULL,               -- minor units, always positive
  note        TEXT,
  admin_id    TEXT REFERENCES admins(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_capital_day ON capital_movements(day);

-- ───────────── Courier: new ZR Express platform ─────────────
-- The courier's own parcel id (uuid on api.zrexpress.app), next to the human tracking number.
ALTER TABLE shipments ADD COLUMN courier_ref TEXT;
CREATE INDEX idx_shipments_ref ON shipments(courier, courier_ref);

-- Courier territory ids (the new ZR API wants uuids for wilaya and commune). Refreshed from the API.
CREATE TABLE courier_territories (
  courier      TEXT NOT NULL,
  id           TEXT NOT NULL,                  -- courier's territory id
  kind         TEXT NOT NULL,                  -- 'wilaya' | 'commune'
  wilaya_code  INTEGER,                        -- 1..58
  name         TEXT NOT NULL,
  parent_id    TEXT,                           -- commune → its wilaya's id
  PRIMARY KEY (courier, id)
);
CREATE INDEX idx_courier_territories_lookup ON courier_territories(courier, kind, wilaya_code);
