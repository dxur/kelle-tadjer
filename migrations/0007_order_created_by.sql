-- Who entered a manual order (phone / WhatsApp / Facebook). NULL for storefront and landing-page orders.
-- Kept apart from assigned_to, which changes when orders are reassigned.
ALTER TABLE orders ADD COLUMN created_by TEXT REFERENCES admins(id) ON DELETE SET NULL;
CREATE INDEX idx_orders_created_by ON orders(created_by);
