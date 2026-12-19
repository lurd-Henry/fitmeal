ALTER TABLE inventory_items
    ADD COLUMN IF NOT EXISTS minimum_count_quantity NUMERIC(12,3) NOT NULL DEFAULT 0
    CHECK (minimum_count_quantity >= 0);
