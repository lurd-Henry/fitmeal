ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS special_id VARCHAR(40);
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS storage_location VARCHAR(150);
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS unit_value NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (unit_value >= 0);

WITH numbered AS (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY team_id ORDER BY created_at,id) AS sequence
    FROM inventory_items WHERE special_id IS NULL
)
UPDATE inventory_items i
SET special_id='MS-' || LPAD(numbered.sequence::TEXT,5,'0')
FROM numbered WHERE numbered.id=i.id;

ALTER TABLE inventory_items ALTER COLUMN special_id SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_team_special_id ON inventory_items(team_id,special_id);

CREATE TABLE IF NOT EXISTS restock_schedule_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    item_id UUID NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
    scheduled_for DATE NOT NULL,
    planned_quantity NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK (planned_quantity >= 0),
    status VARCHAR(20) NOT NULL DEFAULT 'to_order' CHECK (status IN ('to_order','ordered','not_needed')),
    notes TEXT,
    reviewed_by UUID NOT NULL REFERENCES users(id),
    reviewed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(item_id,scheduled_for)
);

CREATE INDEX IF NOT EXISTS idx_restock_team_date ON restock_schedule_entries(team_id,scheduled_for);
