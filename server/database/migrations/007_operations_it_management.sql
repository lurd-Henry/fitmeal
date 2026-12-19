CREATE TABLE IF NOT EXISTS operations_assets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    asset_name VARCHAR(180) NOT NULL,
    asset_category VARCHAR(80) NOT NULL,
    asset_tag VARCHAR(80) NOT NULL,
    brand VARCHAR(120),
    model VARCHAR(120),
    serial_number VARCHAR(150),
    location VARCHAR(180),
    purchase_date DATE,
    purchase_cost NUMERIC(12,2) CHECK (purchase_cost IS NULL OR purchase_cost >= 0),
    warranty_expires DATE,
    current_condition VARCHAR(24) NOT NULL DEFAULT 'operational'
        CHECK (current_condition IN ('operational','fair','needs_repair','out_of_service','retired')),
    assigned_department VARCHAR(120),
    responsible_staff UUID REFERENCES users(id) ON DELETE SET NULL,
    network_role VARCHAR(120),
    isp_provider VARCHAR(160),
    installation_date DATE,
    notes TEXT,
    is_archived BOOLEAN NOT NULL DEFAULT FALSE,
    registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(team_id, asset_tag)
);

CREATE INDEX IF NOT EXISTS idx_ops_assets_team_active ON operations_assets(team_id, is_archived, asset_category);
CREATE INDEX IF NOT EXISTS idx_ops_assets_department ON operations_assets(team_id, assigned_department);

CREATE TABLE IF NOT EXISTS operations_maintenance (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    asset_id UUID NOT NULL REFERENCES operations_assets(id) ON DELETE RESTRICT,
    title VARCHAR(180) NOT NULL,
    details TEXT,
    status VARCHAR(24) NOT NULL DEFAULT 'scheduled'
        CHECK (status IN ('scheduled','pending','in_progress','completed','overdue')),
    scheduled_for DATE,
    last_serviced DATE,
    next_service DATE,
    assigned_to UUID REFERENCES users(id) ON DELETE SET NULL,
    cost NUMERIC(12,2) CHECK (cost IS NULL OR cost >= 0),
    resolution_notes TEXT,
    completed_at TIMESTAMPTZ,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ops_maintenance_team_due ON operations_maintenance(team_id, next_service, status);
CREATE INDEX IF NOT EXISTS idx_ops_maintenance_asset ON operations_maintenance(asset_id, created_at DESC);

CREATE TABLE IF NOT EXISTS operations_incidents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    asset_id UUID REFERENCES operations_assets(id) ON DELETE SET NULL,
    title VARCHAR(180) NOT NULL,
    description TEXT NOT NULL,
    category VARCHAR(80) NOT NULL,
    priority VARCHAR(16) NOT NULL DEFAULT 'medium'
        CHECK (priority IN ('low','medium','high','critical')),
    reported_by UUID REFERENCES users(id) ON DELETE SET NULL,
    reported_by_name VARCHAR(150) NOT NULL,
    reported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    assigned_to UUID REFERENCES users(id) ON DELETE SET NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'open'
        CHECK (status IN ('open','in_progress','resolved','closed')),
    resolution_notes TEXT,
    completed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ops_incidents_team_state ON operations_incidents(team_id, status, priority, reported_at DESC);

CREATE TABLE IF NOT EXISTS operations_documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    title VARCHAR(180) NOT NULL,
    category VARCHAR(80) NOT NULL,
    description TEXT,
    original_filename VARCHAR(255) NOT NULL,
    storage_key VARCHAR(300) NOT NULL UNIQUE,
    content_type VARCHAR(120) NOT NULL,
    file_size INTEGER NOT NULL CHECK (file_size > 0 AND file_size <= 10485760),
    supplier_name VARCHAR(180),
    asset_id UUID REFERENCES operations_assets(id) ON DELETE SET NULL,
    maintenance_id UUID REFERENCES operations_maintenance(id) ON DELETE SET NULL,
    expires_at DATE,
    uploaded_by UUID REFERENCES users(id) ON DELETE SET NULL,
    uploaded_by_name VARCHAR(150) NOT NULL,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    is_archived BOOLEAN NOT NULL DEFAULT FALSE,
    archived_at TIMESTAMPTZ,
    archived_by UUID REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_ops_documents_team_category ON operations_documents(team_id, category, is_archived, uploaded_at DESC);

CREATE TABLE IF NOT EXISTS operations_audit (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
    actor_name VARCHAR(150) NOT NULL,
    action VARCHAR(80) NOT NULL,
    entity_type VARCHAR(60) NOT NULL,
    entity_id VARCHAR(80),
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_ops_audit_team_time ON operations_audit(team_id, occurred_at DESC);

CREATE OR REPLACE FUNCTION operations_prevent_audit_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Operations audit history is append-only';
END;
$$;

DROP TRIGGER IF EXISTS trg_operations_audit_append_only ON operations_audit;
CREATE TRIGGER trg_operations_audit_append_only
    BEFORE UPDATE OR DELETE ON operations_audit
    FOR EACH ROW EXECUTE FUNCTION operations_prevent_audit_mutation();
