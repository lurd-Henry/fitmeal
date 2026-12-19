-- Add a second, count based quantity for items tracked as pieces, bags, or cartons.
ALTER TABLE inventory_items ALTER COLUMN unit DROP NOT NULL;
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS count_quantity NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (count_quantity >= 0);
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS count_unit VARCHAR(30) NOT NULL DEFAULT 'pieces';
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS count_unit_value NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (count_unit_value >= 0);

ALTER TABLE inventory_transactions ADD COLUMN IF NOT EXISTS count_quantity NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (count_quantity >= 0);
ALTER TABLE inventory_transactions ADD COLUMN IF NOT EXISTS count_balance_before NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (count_balance_before >= 0);
ALTER TABLE inventory_transactions ADD COLUMN IF NOT EXISTS count_balance_after NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (count_balance_after >= 0);
ALTER TABLE inventory_transactions DROP CONSTRAINT IF EXISTS inventory_transactions_quantity_check;
ALTER TABLE inventory_transactions DROP CONSTRAINT IF EXISTS inventory_transactions_movement_check;
ALTER TABLE inventory_transactions ADD CONSTRAINT inventory_transactions_movement_check
    CHECK (quantity >= 0 AND count_quantity >= 0 AND (quantity > 0 OR count_quantity > 0));
