ALTER TABLE inventory_items
    ADD COLUMN IF NOT EXISTS shopify_variant_id VARCHAR(80) UNIQUE;

CREATE TABLE IF NOT EXISTS shopify_processed_orders (
    order_id VARCHAR(100) PRIMARY KEY,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
