-- Preserve the old optional details before removing them from the live register.
CREATE TABLE IF NOT EXISTS inventory_legacy_details (
    item_id UUID PRIMARY KEY,
    team_id UUID NOT NULL,
    description TEXT,
    storage_location VARCHAR(150),
    archived_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema=current_schema() AND table_name='inventory_items' AND column_name='description')
       AND EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_schema=current_schema() AND table_name='inventory_items' AND column_name='storage_location') THEN
        INSERT INTO inventory_legacy_details(item_id,team_id,description,storage_location)
        SELECT id,team_id,description,storage_location FROM inventory_items
        WHERE NULLIF(description,'') IS NOT NULL OR NULLIF(storage_location,'') IS NOT NULL
        ON CONFLICT (item_id) DO NOTHING;
        ALTER TABLE inventory_items DROP COLUMN description, DROP COLUMN storage_location;
    END IF;
END $$;
