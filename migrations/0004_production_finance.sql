-- Production (buy materials → send to a workshop → receive finished pieces) and finance
-- (expenses, supplier/workshop payments, cash received from couriers).
--
-- Money: INTEGER minor units. Material quantities: REAL (fabric is bought in fractional meters).
-- Days: 'YYYY-MM-DD' in the store timezone, like ad_spend.day.
--
-- How cost flows (see app/lib/server/production.server.ts):
--   purchase   : materials.stock += qty, materials.avg_cost = weighted average
--   batch sent : materials.stock -= qty, batch_materials.unit_cost = avg_cost at that moment
--   batch recv : product/variant stock += good pieces, cost_price = weighted average with the new
--                unit cost = (material_cost + labor_per_piece × received + extra_cost) / good pieces
-- Purchases are NOT expenses: they become inventory and reach the P&L as order cost (COGS).

CREATE TABLE suppliers (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL DEFAULT 'supplier' CHECK (kind IN ('supplier', 'workshop', 'other')),
  name        TEXT NOT NULL,
  phone       TEXT,
  note        TEXT,
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL
);

CREATE TABLE materials (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  unit        TEXT NOT NULL DEFAULT 'm',      -- m, pcs, kg, roll …
  stock       REAL NOT NULL DEFAULT 0,        -- on hand, in `unit`
  avg_cost    INTEGER NOT NULL DEFAULT 0,     -- weighted average cost per unit
  note        TEXT,
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL
);

CREATE TABLE purchases (
  id           TEXT PRIMARY KEY,
  number       INTEGER NOT NULL UNIQUE,
  supplier_id  TEXT REFERENCES suppliers(id) ON DELETE SET NULL,
  day          TEXT NOT NULL,
  total        INTEGER NOT NULL,              -- owed to the supplier
  note         TEXT,
  admin_id     TEXT REFERENCES admins(id) ON DELETE SET NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_purchases_supplier ON purchases(supplier_id, day);
CREATE INDEX idx_purchases_day ON purchases(day);

CREATE TABLE purchase_lines (
  id           TEXT PRIMARY KEY,
  purchase_id  TEXT NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  material_id  TEXT REFERENCES materials(id) ON DELETE SET NULL,
  label        TEXT NOT NULL,                 -- snapshot of the material name
  quantity     REAL NOT NULL,
  unit_cost    INTEGER NOT NULL,
  line_total   INTEGER NOT NULL
);
CREATE INDEX idx_purchase_lines_purchase ON purchase_lines(purchase_id);

CREATE TABLE production_batches (
  id                    TEXT PRIMARY KEY,
  number                INTEGER NOT NULL UNIQUE,
  workshop_id           TEXT REFERENCES suppliers(id) ON DELETE SET NULL,
  status                TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_progress', 'received', 'cancelled')),
  labor_cost_per_piece  INTEGER NOT NULL DEFAULT 0, -- the workshop's price per piece received
  extra_cost            INTEGER NOT NULL DEFAULT 0, -- transport, trims… owed to the workshop too
  material_cost         INTEGER NOT NULL DEFAULT 0, -- Σ batch_materials quantity × unit_cost (set when sent)
  sent_day              TEXT,
  due_day               TEXT,
  received_day          TEXT,
  note                  TEXT,
  admin_id              TEXT REFERENCES admins(id) ON DELETE SET NULL,
  created_at            INTEGER NOT NULL,
  updated_at            INTEGER NOT NULL
);
CREATE INDEX idx_batches_status ON production_batches(status, created_at);
CREATE INDEX idx_batches_workshop ON production_batches(workshop_id);

-- Materials handed to the workshop for a batch.
CREATE TABLE batch_materials (
  id           TEXT PRIMARY KEY,
  batch_id     TEXT NOT NULL REFERENCES production_batches(id) ON DELETE CASCADE,
  material_id  TEXT REFERENCES materials(id) ON DELETE SET NULL,
  label        TEXT NOT NULL,
  quantity     REAL NOT NULL,
  unit_cost    INTEGER NOT NULL DEFAULT 0     -- material avg_cost when sent
);
CREATE INDEX idx_batch_materials_batch ON batch_materials(batch_id);

-- Pieces expected back from the workshop, per product / variant.
CREATE TABLE batch_outputs (
  id          TEXT PRIMARY KEY,
  batch_id    TEXT NOT NULL REFERENCES production_batches(id) ON DELETE CASCADE,
  product_id  TEXT REFERENCES products(id) ON DELETE SET NULL,
  variant_id  TEXT REFERENCES product_variants(id) ON DELETE SET NULL,
  label       TEXT NOT NULL,                  -- product name (+ variant) snapshot
  planned     INTEGER NOT NULL DEFAULT 0,
  received    INTEGER NOT NULL DEFAULT 0,     -- good pieces, added to stock
  defective   INTEGER NOT NULL DEFAULT 0,     -- received but unsellable (still paid labour)
  unit_cost   INTEGER NOT NULL DEFAULT 0      -- computed at reception
);
CREATE INDEX idx_batch_outputs_batch ON batch_outputs(batch_id);

-- Money paid to a supplier or workshop. Balance owed =
--   Σ purchases.total + Σ received batches (labor_cost_per_piece × (received + defective) + extra_cost)
--   − Σ supplier_payments.amount
CREATE TABLE supplier_payments (
  id           TEXT PRIMARY KEY,
  supplier_id  TEXT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  day          TEXT NOT NULL,
  amount       INTEGER NOT NULL,
  method       TEXT NOT NULL DEFAULT 'cash',  -- cash | transfer | ccp | other
  note         TEXT,
  admin_id     TEXT REFERENCES admins(id) ON DELETE SET NULL,
  created_at   INTEGER NOT NULL
);
CREATE INDEX idx_supplier_payments_supplier ON supplier_payments(supplier_id, day);
CREATE INDEX idx_supplier_payments_day ON supplier_payments(day);

-- Operating expenses (rent, salaries, packaging…). Ad spend stays in ad_spend.
CREATE TABLE expenses (
  id          TEXT PRIMARY KEY,
  day         TEXT NOT NULL,
  category    TEXT NOT NULL,                  -- see EXPENSE_CATEGORIES in app/lib/finance.ts
  amount      INTEGER NOT NULL,
  note        TEXT,
  admin_id    TEXT REFERENCES admins(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_expenses_day ON expenses(day, category);

-- Cash actually received from a courier (COD remittance), net of their fees.
CREATE TABLE courier_settlements (
  id          TEXT PRIMARY KEY,
  courier     TEXT NOT NULL DEFAULT 'zrexpress',
  day         TEXT NOT NULL,
  amount      INTEGER NOT NULL,               -- money received
  note        TEXT,
  admin_id    TEXT REFERENCES admins(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_courier_settlements_day ON courier_settlements(day);
