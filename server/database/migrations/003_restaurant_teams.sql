-- Add restaurant workspaces and backfill the existing single-restaurant data.
CREATE TABLE IF NOT EXISTS teams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(120) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS team_id UUID REFERENCES teams(id) ON DELETE CASCADE;

INSERT INTO teams(name)
SELECT 'MyStock Restaurant' WHERE EXISTS (SELECT 1 FROM users) AND NOT EXISTS (SELECT 1 FROM teams);

UPDATE users SET team_id = (SELECT id FROM teams ORDER BY created_at LIMIT 1) WHERE team_id IS NULL;

ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS team_id UUID REFERENCES teams(id) ON DELETE CASCADE;

INSERT INTO teams(name)
SELECT 'MyStock Restaurant' WHERE EXISTS (SELECT 1 FROM inventory_items) AND NOT EXISTS (SELECT 1 FROM teams);

UPDATE inventory_items i
SET team_id = COALESCE((SELECT u.team_id FROM users u WHERE u.id=i.created_by), (SELECT id FROM teams ORDER BY created_at LIMIT 1))
WHERE i.team_id IS NULL;

ALTER TABLE staff_registration_invites ADD COLUMN IF NOT EXISTS team_id UUID REFERENCES teams(id) ON DELETE CASCADE;
UPDATE staff_registration_invites i SET team_id=u.team_id FROM users u WHERE i.created_by=u.id AND i.team_id IS NULL;

ALTER TABLE users ALTER COLUMN team_id SET NOT NULL;
ALTER TABLE inventory_items ALTER COLUMN team_id SET NOT NULL;
ALTER TABLE staff_registration_invites ALTER COLUMN team_id SET NOT NULL;

CREATE INDEX IF NOT EXISTS idx_users_team ON users(team_id);
CREATE INDEX IF NOT EXISTS idx_inventory_team ON inventory_items(team_id);
CREATE INDEX IF NOT EXISTS idx_invites_team ON staff_registration_invites(team_id);
