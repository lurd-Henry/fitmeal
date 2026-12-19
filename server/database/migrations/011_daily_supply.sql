-- Daily Supply is a separate register. It never changes inventory balances.
CREATE TABLE IF NOT EXISTS daily_supplies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id UUID NOT NULL REFERENCES teams(id),
    item_name VARCHAR(150) NOT NULL,
    item_count INTEGER CHECK (item_count > 0),
    count_unit VARCHAR(20) CHECK (count_unit IN ('pieces','pack','crate','carton','bag','bottle','basket','box','tray','other')),
    weight_kg NUMERIC(12,3) CHECK (weight_kg > 0),
    supply_date DATE NOT NULL DEFAULT ((CURRENT_TIMESTAMP AT TIME ZONE 'Africa/Lagos')::date),
    supplied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    recorded_by UUID NOT NULL REFERENCES users(id),
    CHECK (item_count IS NOT NULL OR weight_kg IS NOT NULL),
    CHECK ((item_count IS NULL AND count_unit IS NULL) OR (item_count IS NOT NULL AND count_unit IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_daily_supplies_team_date ON daily_supplies(team_id,supply_date,supplied_at DESC);
