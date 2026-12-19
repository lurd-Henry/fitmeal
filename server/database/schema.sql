CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Each restaurant has a private workspace. All staff and stock belong to one team.
CREATE TABLE teams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(120) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- STAFF ACCOUNTS
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    full_name VARCHAR(150) NOT NULL,

    email VARCHAR(150) UNIQUE NOT NULL,

    password_hash TEXT NOT NULL,

    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,

    role VARCHAR(30) NOT NULL
        CHECK (role IN (
            'inventory_supervisor',
            'chef',
            'hostess',
            'admin'
        )),

    is_active BOOLEAN DEFAULT TRUE,

    created_at TIMESTAMPTZ DEFAULT NOW(),

    updated_at TIMESTAMPTZ DEFAULT NOW()
);


-- INVENTORY ITEMS
CREATE TABLE inventory_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,

    special_id VARCHAR(40) NOT NULL,

    item_name VARCHAR(150) NOT NULL,

    category VARCHAR(100),

    unit VARCHAR(30),

    count_unit VARCHAR(30) NOT NULL DEFAULT 'pieces',

    shopify_variant_id VARCHAR(80) UNIQUE,

    quantity NUMERIC(12,3) NOT NULL DEFAULT 0
        CHECK (quantity >= 0),

    count_quantity NUMERIC(12,3) NOT NULL DEFAULT 0
        CHECK (count_quantity >= 0 AND count_quantity = TRUNC(count_quantity)),

    initial_weight NUMERIC(12,3),
    initial_count NUMERIC(12,3),

    minimum_count_quantity NUMERIC(12,3) NOT NULL DEFAULT 0
        CHECK (minimum_count_quantity >= 0),

    minimum_stock NUMERIC(12,3) DEFAULT 0
        CHECK (minimum_stock >= 0),

    unit_value NUMERIC(12,2) NOT NULL DEFAULT 0
        CHECK (unit_value >= 0),

    count_unit_value NUMERIC(12,2) NOT NULL DEFAULT 0
        CHECK (count_unit_value >= 0),

    created_by UUID REFERENCES users(id),

    created_at TIMESTAMPTZ DEFAULT NOW(),

    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_inventory_team_special_id ON inventory_items(team_id,special_id);

ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS shopify_variant_id VARCHAR(80) UNIQUE;


-- INVENTORY TRANSACTION HISTORY
CREATE TABLE inventory_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    item_id UUID NOT NULL
        REFERENCES inventory_items(id),

    performed_by UUID NOT NULL
        REFERENCES users(id),

    transaction_type VARCHAR(30) NOT NULL
        CHECK (transaction_type IN (
            'stock_received',
            'stock_withdrawn',
            'adjustment',
            'order_deduction',
            'order_reversal'
        )),

    quantity NUMERIC(12,3) NOT NULL
        CHECK (quantity >= 0),

    count_quantity NUMERIC(12,3) NOT NULL DEFAULT 0
        CHECK (count_quantity >= 0 AND count_quantity = TRUNC(count_quantity)),

    balance_before NUMERIC(12,3) NOT NULL,

    balance_after NUMERIC(12,3) NOT NULL,

    count_balance_before NUMERIC(12,3) NOT NULL DEFAULT 0,

    count_balance_after NUMERIC(12,3) NOT NULL DEFAULT 0,

    notes TEXT,

    reference_id VARCHAR(150),

    created_at TIMESTAMPTZ DEFAULT NOW(),

    CONSTRAINT inventory_transactions_movement_check
        CHECK (quantity >= 0 AND count_quantity >= 0 AND (quantity > 0 OR count_quantity > 0))
);


-- INDEXES
CREATE INDEX idx_users_email
ON users(email);

CREATE INDEX idx_users_team ON users(team_id);

CREATE INDEX idx_inventory_name
ON inventory_items(item_name);

CREATE INDEX idx_inventory_category
ON inventory_items(category);

CREATE INDEX idx_inventory_team ON inventory_items(team_id);

CREATE INDEX idx_transactions_item
ON inventory_transactions(item_id);

CREATE INDEX idx_transactions_staff
ON inventory_transactions(performed_by);

CREATE INDEX idx_transactions_date
ON inventory_transactions(created_at DESC);

-- Webhook idempotency for Shopify order deductions.
CREATE TABLE IF NOT EXISTS shopify_processed_orders (
    order_id VARCHAR(100) PRIMARY KEY,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS staff_registration_invites (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    token_hash TEXT UNIQUE NOT NULL,
    role VARCHAR(30) NOT NULL CHECK (role IN ('inventory_supervisor','chef','hostess')),
    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    created_by UUID NOT NULL REFERENCES users(id),
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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

CREATE INDEX idx_restock_team_date ON restock_schedule_entries(team_id,scheduled_for);
