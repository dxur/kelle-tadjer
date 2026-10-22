-- Kelle — initial schema (Cloudflare D1 / SQLite)
-- Conventions:
--   * ids are TEXT (uuid v4)
--   * timestamps are INTEGER unix milliseconds
--   * money is INTEGER minor units (cents): 3900 DZD => 390000
--   * translatable text is TEXT holding JSON: {"ar":"…","fr":"…","en":"…"}

-- ───────────── Settings (JSON documents by key) ─────────────
CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- ───────────── Admin users & sessions ─────────────
CREATE TABLE admins (
  id             TEXT PRIMARY KEY,
  email          TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name           TEXT NOT NULL,
  password_hash  TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('owner', 'staff')),
  locale         TEXT NOT NULL DEFAULT 'ar',
  is_active      INTEGER NOT NULL DEFAULT 1,
  created_at     INTEGER NOT NULL,
  last_login_at  INTEGER
);

CREATE TABLE sessions (
  id          TEXT PRIMARY KEY,           -- sha-256 of the cookie token
  admin_id    TEXT NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL,
  created_at  INTEGER NOT NULL,
  ip          TEXT,
  user_agent  TEXT
);
CREATE INDEX idx_sessions_admin ON sessions(admin_id);

-- ───────────── Catalog ─────────────
CREATE TABLE categories (
  id          TEXT PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,              -- localized json
  image_url   TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL
);

CREATE TABLE products (
  id              TEXT PRIMARY KEY,
  slug            TEXT NOT NULL UNIQUE,
  sku             TEXT,
  category_id     TEXT REFERENCES categories(id) ON DELETE SET NULL,
  name            TEXT NOT NULL,          -- localized json
  description     TEXT NOT NULL DEFAULT '{}', -- localized json
  price           INTEGER NOT NULL DEFAULT 0,
  compare_price   INTEGER,
  cost_price      INTEGER NOT NULL DEFAULT 0, -- for profit calculations, never shown publicly
  options         TEXT NOT NULL DEFAULT '[]', -- [{id,name:{..},values:[{id,label:{..}}]}]
  track_stock     INTEGER NOT NULL DEFAULT 0,
  stock           INTEGER NOT NULL DEFAULT 0,
  is_active       INTEGER NOT NULL DEFAULT 1,
  is_featured     INTEGER NOT NULL DEFAULT 0,
  sort_order      INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE INDEX idx_products_active ON products(is_active, sort_order);
CREATE INDEX idx_products_category ON products(category_id);

CREATE TABLE product_images (
  id          TEXT PRIMARY KEY,
  product_id  TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  url         TEXT NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_images_product ON product_images(product_id, sort_order);

-- One row per option combination. combo = option value ids joined with '|', in option order.
CREATE TABLE product_variants (
  id          TEXT PRIMARY KEY,
  product_id  TEXT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  combo       TEXT NOT NULL,
  sku         TEXT,
  price       INTEGER,                    -- null => product price
  cost_price  INTEGER,                    -- null => product cost
  stock       INTEGER NOT NULL DEFAULT 0,
  is_active   INTEGER NOT NULL DEFAULT 1,
  UNIQUE (product_id, combo)
);

-- ───────────── Shipping ─────────────
CREATE TABLE regions (
  id            TEXT PRIMARY KEY,
  code          TEXT,                     -- e.g. wilaya number "16"
  name          TEXT NOT NULL,            -- localized json
  home_price    INTEGER NOT NULL DEFAULT 0,
  desk_price    INTEGER NOT NULL DEFAULT 0,
  home_enabled  INTEGER NOT NULL DEFAULT 1,
  desk_enabled  INTEGER NOT NULL DEFAULT 1,
  is_active     INTEGER NOT NULL DEFAULT 1,
  sort_order    INTEGER NOT NULL DEFAULT 0
);

-- ───────────── Landing pages (standalone, brand-independent) ─────────────
CREATE TABLE pages (
  id          TEXT PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  title       TEXT NOT NULL,              -- internal name shown in admin
  locale      TEXT NOT NULL DEFAULT 'ar',
  status      TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  hostname    TEXT UNIQUE,                -- optional dedicated domain, e.g. offer.example.com
  product_id  TEXT REFERENCES products(id) ON DELETE SET NULL,
  theme       TEXT NOT NULL DEFAULT '{}',
  blocks      TEXT NOT NULL DEFAULT '[]',
  seo         TEXT NOT NULL DEFAULT '{}',
  tracking    TEXT NOT NULL DEFAULT '{}', -- per-page pixel ids (override store pixels)
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- ───────────── Orders ─────────────
CREATE TABLE orders (
  id               TEXT PRIMARY KEY,
  number           INTEGER NOT NULL UNIQUE,
  status           TEXT NOT NULL DEFAULT 'new'
                   CHECK (status IN ('new','confirmed','no_answer','cancelled','shipped','delivered','returned')),
  customer_name    TEXT NOT NULL,
  customer_phone   TEXT NOT NULL,
  phone_normalized TEXT NOT NULL,
  region_id        TEXT REFERENCES regions(id) ON DELETE SET NULL,
  region_name      TEXT NOT NULL,
  commune          TEXT,
  address          TEXT,
  shipping_type    TEXT NOT NULL CHECK (shipping_type IN ('home','desk')),
  subtotal         INTEGER NOT NULL,
  shipping_price   INTEGER NOT NULL,
  discount         INTEGER NOT NULL DEFAULT 0,
  total            INTEGER NOT NULL,
  cost_total       INTEGER NOT NULL DEFAULT 0,
  customer_note    TEXT,
  admin_note       TEXT,
  locale           TEXT NOT NULL,
  source           TEXT NOT NULL DEFAULT 'store' CHECK (source IN ('store','page','manual')),
  page_id          TEXT REFERENCES pages(id) ON DELETE SET NULL,
  utm_source       TEXT,
  utm_medium       TEXT,
  utm_campaign     TEXT,
  utm_content      TEXT,
  referrer         TEXT,
  ip               TEXT,
  country          TEXT,
  user_agent       TEXT,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  confirmed_at     INTEGER,
  shipped_at       INTEGER,
  delivered_at     INTEGER,
  closed_at        INTEGER               -- cancelled / returned
);
CREATE INDEX idx_orders_created ON orders(created_at);
CREATE INDEX idx_orders_status ON orders(status, created_at);
CREATE INDEX idx_orders_phone ON orders(phone_normalized);
CREATE INDEX idx_orders_page ON orders(page_id, created_at);
CREATE INDEX idx_orders_region ON orders(region_id);
CREATE INDEX idx_orders_ip ON orders(ip, created_at);

CREATE TABLE order_items (
  id            TEXT PRIMARY KEY,
  order_id      TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id    TEXT REFERENCES products(id) ON DELETE SET NULL,
  variant_id    TEXT REFERENCES product_variants(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,            -- snapshot, store default locale
  variant_label TEXT,
  sku           TEXT,
  unit_price    INTEGER NOT NULL,
  unit_cost     INTEGER NOT NULL DEFAULT 0,
  quantity      INTEGER NOT NULL,
  line_total    INTEGER NOT NULL
);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_order_items_product ON order_items(product_id);

CREATE TABLE order_events (
  id           TEXT PRIMARY KEY,
  order_id     TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  type         TEXT NOT NULL,             -- created | status | note | edit
  from_status  TEXT,
  to_status    TEXT,
  note         TEXT,
  admin_id     TEXT REFERENCES admins(id) ON DELETE SET NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_order_events_order ON order_events(order_id, created_at);

-- ───────────── Analytics ─────────────
-- scope: 'store' | 'page:<id>' | 'product:<id>'
CREATE TABLE daily_views (
  scope  TEXT NOT NULL,
  day    TEXT NOT NULL,                   -- YYYY-MM-DD (store timezone)
  views  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (scope, day)
);

-- Manually entered ad spend, used for CPA / ROAS per landing page or store-wide.
CREATE TABLE ad_spend (
  id          TEXT PRIMARY KEY,
  day         TEXT NOT NULL,
  scope       TEXT NOT NULL,              -- 'store' | 'page:<id>'
  platform    TEXT NOT NULL DEFAULT 'meta',
  amount      INTEGER NOT NULL,           -- store currency, minor units
  note        TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_ad_spend_day ON ad_spend(day);

-- Outgoing webhook deliveries (Google Sheets etc.) for visibility and retry.
CREATE TABLE webhook_log (
  id          TEXT PRIMARY KEY,
  order_id    TEXT,
  target      TEXT NOT NULL,
  status      INTEGER,
  error       TEXT,
  created_at  INTEGER NOT NULL
);
