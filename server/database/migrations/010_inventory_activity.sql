-- Inventory activity and physical availability. Existing balances remain unchanged.
ALTER TABLE inventory_items
  ADD COLUMN IF NOT EXISTS physically_unavailable BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS essential_item BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE teams ADD COLUMN IF NOT EXISTS inventory_timezone TEXT NOT NULL DEFAULT 'Africa/Lagos';

ALTER TABLE inventory_transactions
  ADD COLUMN IF NOT EXISTS received_by UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS weight_unit_snapshot VARCHAR(30),
  ADD COLUMN IF NOT EXISTS count_unit_snapshot VARCHAR(30),
  ADD COLUMN IF NOT EXISTS request_id UUID,
  ADD COLUMN IF NOT EXISTS reverses_transaction_id UUID REFERENCES inventory_transactions(id);

UPDATE inventory_transactions t SET weight_unit_snapshot=i.unit, count_unit_snapshot=i.count_unit
FROM inventory_items i WHERE i.id=t.item_id AND t.weight_unit_snapshot IS NULL AND t.count_unit_snapshot IS NULL;

ALTER TABLE inventory_transactions DROP CONSTRAINT IF EXISTS inventory_transactions_transaction_type_check;
ALTER TABLE inventory_transactions ADD CONSTRAINT inventory_transactions_transaction_type_check
  CHECK (transaction_type IN ('stock_received','stock_withdrawn','supervisor_deduction','adjustment','order_deduction','order_reversal'));
CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_transaction_reversal
  ON inventory_transactions(reverses_transaction_id) WHERE reverses_transaction_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_transaction_request
  ON inventory_transactions(request_id) WHERE request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inventory_normalized_name
  ON inventory_items(team_id,lower(regexp_replace(trim(item_name),'[[:space:]]+',' ','g')));
CREATE INDEX IF NOT EXISTS idx_inventory_transaction_activity ON inventory_transactions(created_at DESC,item_id,transaction_type);

CREATE TABLE IF NOT EXISTS inventory_activity_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id UUID NOT NULL REFERENCES teams(id),
  item_id UUID NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
  event_type VARCHAR(40) NOT NULL,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_inventory_activity_team_date ON inventory_activity_events(team_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inventory_activity_item ON inventory_activity_events(item_id,created_at DESC);

-- The original creation time and creator are available for older items.
INSERT INTO inventory_activity_events(team_id,item_id,actor_id,event_type,created_at)
SELECT i.team_id,i.id,i.created_by,'item_added',COALESCE(i.created_at,NOW())
FROM inventory_items i WHERE NOT EXISTS (
  SELECT 1 FROM inventory_activity_events e WHERE e.item_id=i.id AND e.event_type='item_added'
);

CREATE TABLE IF NOT EXISTS inventory_stock_alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id UUID NOT NULL REFERENCES teams(id),
  item_id UUID NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
  level VARCHAR(20) NOT NULL CHECK (level IN ('low','critical','out','resolved')),
  weight NUMERIC(12,3), weight_unit VARCHAR(30),
  count_quantity NUMERIC(12,3), count_unit VARCHAR(30),
  minimum_weight NUMERIC(12,3), minimum_count NUMERIC(12,3),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_stock_alert_team_date ON inventory_stock_alerts(team_id,created_at DESC);

CREATE OR REPLACE FUNCTION inventory_alert_level(i inventory_items) RETURNS TEXT
LANGUAGE SQL IMMUTABLE AS $$
  SELECT CASE
    WHEN (i).physically_unavailable OR ((i).quantity=0 AND (i).count_quantity=0) THEN 'out'
    WHEN (i).essential_item AND (((i).minimum_stock>0 AND (i).quantity<=(i).minimum_stock/2)
      OR ((i).minimum_count_quantity>0 AND (i).count_quantity<=(i).minimum_count_quantity/2)) THEN 'critical'
    WHEN ((i).minimum_stock>0 AND (i).quantity<=(i).minimum_stock)
      OR ((i).minimum_count_quantity>0 AND (i).count_quantity<=(i).minimum_count_quantity) THEN 'low'
    ELSE 'resolved' END;
$$;
CREATE OR REPLACE FUNCTION record_inventory_alert() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE next_level TEXT; previous_level TEXT;
BEGIN
  next_level := inventory_alert_level(NEW);
  IF TG_OP='UPDATE' THEN previous_level := inventory_alert_level(OLD); END IF;
  IF next_level IS DISTINCT FROM previous_level AND (next_level<>'resolved' OR previous_level IS NOT NULL) THEN
    INSERT INTO inventory_stock_alerts(team_id,item_id,level,weight,weight_unit,count_quantity,count_unit,minimum_weight,minimum_count)
    VALUES(NEW.team_id,NEW.id,next_level,NEW.quantity,NEW.unit,NEW.count_quantity,NEW.count_unit,NEW.minimum_stock,NEW.minimum_count_quantity);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_inventory_stock_alert ON inventory_items;
CREATE TRIGGER trg_inventory_stock_alert AFTER INSERT OR UPDATE OF quantity,count_quantity,minimum_stock,minimum_count_quantity,physically_unavailable,essential_item
  ON inventory_items FOR EACH ROW EXECUTE FUNCTION record_inventory_alert();
-- Seed current alert states without sending external notifications.
INSERT INTO inventory_stock_alerts(team_id,item_id,level,weight,weight_unit,count_quantity,count_unit,minimum_weight,minimum_count)
SELECT team_id,id,inventory_alert_level(i),quantity,unit,count_quantity,count_unit,minimum_stock,minimum_count_quantity
FROM inventory_items i WHERE inventory_alert_level(i)<>'resolved'
  AND NOT EXISTS (SELECT 1 FROM inventory_stock_alerts a WHERE a.item_id=i.id);
