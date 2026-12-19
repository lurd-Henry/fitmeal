-- Remember the first quantity received for each measure. Existing movement
-- history is retained, including when current stock has reached zero.
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS initial_weight NUMERIC(12,3);
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS initial_count NUMERIC(12,3);

UPDATE inventory_items i
SET initial_weight = COALESCE(
    (SELECT t.quantity FROM inventory_transactions t
     WHERE t.item_id=i.id AND t.transaction_type='stock_received' AND t.quantity>0
     ORDER BY t.created_at, t.id LIMIT 1),
    NULLIF(i.quantity,0)),
    initial_count = COALESCE(
    (SELECT t.count_quantity FROM inventory_transactions t
     WHERE t.item_id=i.id AND t.transaction_type='stock_received' AND t.count_quantity>0
     ORDER BY t.created_at, t.id LIMIT 1),
    NULLIF(i.count_quantity,0))
WHERE initial_weight IS NULL AND initial_count IS NULL;

UPDATE inventory_items
SET minimum_stock = CASE WHEN initial_weight IS NULL THEN 0
        ELSE GREATEST(0.001,ROUND(initial_weight/4,3)) END,
    minimum_count_quantity = COALESCE(initial_count/4,0);
