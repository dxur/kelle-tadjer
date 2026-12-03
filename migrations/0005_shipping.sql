-- Courier integration (ZR Express via the Procolis API; driver interface allows others later).
-- Credentials live in settings key 'courier' (JSON) and are never sent to the browser.

CREATE TABLE shipments (
  id           TEXT PRIMARY KEY,
  order_id     TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  courier      TEXT NOT NULL,                 -- 'zrexpress'
  tracking     TEXT,                          -- NULL until the courier accepted the parcel
  state        TEXT NOT NULL DEFAULT 'created',  -- canonical CourierStatus (app/lib/couriers.ts)
  raw_status   TEXT,                          -- the courier's own wording
  cod_amount   INTEGER NOT NULL DEFAULT 0,    -- amount to collect, minor units
  fee          INTEGER,                       -- courier delivery fee, minor units
  return_fee   INTEGER,
  stop_desk    INTEGER NOT NULL DEFAULT 0,
  error        TEXT,                          -- last courier error (send or sync)
  is_active    INTEGER NOT NULL DEFAULT 1,    -- 0 = superseded / cancelled
  synced_at    INTEGER,
  admin_id     TEXT REFERENCES admins(id) ON DELETE SET NULL,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX idx_shipments_order ON shipments(order_id);
CREATE UNIQUE INDEX idx_shipments_tracking ON shipments(courier, tracking);
CREATE INDEX idx_shipments_sync ON shipments(is_active, state, synced_at);

CREATE TABLE shipment_events (
  id           TEXT PRIMARY KEY,
  shipment_id  TEXT NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  at           INTEGER NOT NULL,
  raw          TEXT NOT NULL,
  state        TEXT NOT NULL,
  place        TEXT,
  source       TEXT NOT NULL                  -- send | sync | manual
);
CREATE INDEX idx_shipment_events_shipment ON shipment_events(shipment_id, at);

-- What the courier charges per wilaya (imported from the courier's rate table). Customer prices
-- stay in home_price / desk_price.
ALTER TABLE regions ADD COLUMN courier_home_fee INTEGER;
ALTER TABLE regions ADD COLUMN courier_desk_fee INTEGER;
ALTER TABLE regions ADD COLUMN courier_return_fee INTEGER;

-- Official commune names per wilaya: couriers refuse misspelt communes. Seeded by seed/communes.sql.
CREATE TABLE communes (
  id           INTEGER PRIMARY KEY,
  wilaya_code  INTEGER NOT NULL,
  name         TEXT NOT NULL,
  name_ar      TEXT
);
CREATE INDEX idx_communes_wilaya ON communes(wilaya_code);
