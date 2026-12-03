-- Staff permissions and order ownership.
--
-- admins.permissions : JSON array of permission strings (app/lib/permissions.ts).
--                      NULL = legacy staff (everything except settings and the team).
--                      Ignored for role = 'owner' (owners can do everything).
-- admins.job         : preset the member was created from (manager, confirmation, …) — display only.
ALTER TABLE admins ADD COLUMN permissions TEXT;
ALTER TABLE admins ADD COLUMN job TEXT;

-- The agent responsible for an order. Agents without orders.view_all only see their own orders
-- and unassigned ones; touching an unassigned order claims it.
ALTER TABLE orders ADD COLUMN assigned_to TEXT REFERENCES admins(id) ON DELETE SET NULL;
ALTER TABLE orders ADD COLUMN assigned_at INTEGER;
CREATE INDEX idx_orders_assigned ON orders(assigned_to, status);

-- What the courier really charged for this order (minor units). Filled by the courier
-- integration (or by hand); the finance report uses it instead of the customer shipping price.
ALTER TABLE orders ADD COLUMN courier_fee INTEGER;
ALTER TABLE orders ADD COLUMN return_fee INTEGER;
