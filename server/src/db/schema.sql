-- Postgres schema for Future's Farmer's Market
-- Source of truth for db:push (npm run db:push)

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  address TEXT UNIQUE NOT NULL,
  email TEXT,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('FARMER', 'TRADER')),
  is_farmer SMALLINT NOT NULL DEFAULT 0,
  is_verified SMALLINT NOT NULL DEFAULT 0,
  verification_submitted_at TIMESTAMPTZ,
  delivery_address TEXT,
  acreage REAL,
  crops_produced TEXT,
  stripe_customer_id TEXT,
  stripe_account_id TEXT,
  stripe_seller_eligible SMALLINT NOT NULL DEFAULT 0,
  stripe_buyer_eligible SMALLINT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS crops (
  id INTEGER PRIMARY KEY,
  common_name TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  scientific_name TEXT NOT NULL,
  category TEXT NOT NULL,
  planting_season TEXT NOT NULL,
  harvest_start_days INTEGER NOT NULL,
  harvest_end_days INTEGER NOT NULL,
  temperature_min_c REAL NOT NULL,
  temperature_max_c REAL NOT NULL,
  optimal_temperature_c REAL NOT NULL,
  altitude_min_m REAL NOT NULL,
  altitude_max_m REAL NOT NULL,
  soil_ph_min REAL NOT NULL,
  soil_ph_max REAL NOT NULL,
  water_mm_per_week REAL NOT NULL,
  sunlight TEXT NOT NULL,
  lifecycle TEXT NOT NULL,
  yield_kg_per_hectare REAL NOT NULL,
  farmgate_price_jmd_per_kg REAL NOT NULL,
  wholesale_price_jmd_per_kg REAL NOT NULL,
  retail_price_jmd_per_kg REAL NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  creator_id TEXT NOT NULL REFERENCES users(id),
  crop_type TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('BID', 'ASK')),
  price REAL NOT NULL CHECK (price > 0),
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  delivery_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'FILLED', 'CANCELLED')),
  filled_by TEXT REFERENCES users(id),
  filled_at TIMESTAMPTZ,
  escrow_funded_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  contested_at TIMESTAMPTZ,
  funds_released_at TIMESTAMPTZ,
  refunded_at TIMESTAMPTZ,
  total_amount_usdc BIGINT,
  relist_source_order_id TEXT REFERENCES orders(id),
  pending_fill_by TEXT,
  pending_fill_expires_at TIMESTAMPTZ,
  payment_rail TEXT NOT NULL DEFAULT 'CRYPTO' CHECK (payment_rail IN ('CRYPTO', 'STRIPE')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  rail TEXT NOT NULL CHECK (rail IN ('CRYPTO', 'STRIPE')),
  kind TEXT NOT NULL CHECK (kind IN ('ESCROW_FUND', 'RELEASE', 'REFUND')),
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED')),
  external_id TEXT,
  amount_units BIGINT NOT NULL,
  currency TEXT NOT NULL,
  idempotency_key TEXT,
  user_id TEXT REFERENCES users(id),
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS vouchers (
  id TEXT PRIMARY KEY,
  original_order_id TEXT NOT NULL REFERENCES orders(id),
  owner_id TEXT NOT NULL REFERENCES users(id),
  crop_type TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  delivery_date TEXT NOT NULL,
  purchase_price REAL NOT NULL,
  listed_price REAL,
  is_listed SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orders_crop_type ON orders(crop_type);
CREATE INDEX IF NOT EXISTS idx_orders_delivery_date ON orders(delivery_date);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_orders_type ON orders(type);
CREATE INDEX IF NOT EXISTS idx_crops_category ON crops(category);
CREATE INDEX IF NOT EXISTS idx_crops_common_name ON crops(common_name);
CREATE INDEX IF NOT EXISTS idx_vouchers_owner ON vouchers(owner_id);
CREATE INDEX IF NOT EXISTS idx_vouchers_listed ON vouchers(is_listed);
CREATE INDEX IF NOT EXISTS idx_payments_order_kind ON payments(order_id, kind);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_external_id
  ON payments(external_id) WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_idempotency_key
  ON payments(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_stripe_customer_id
  ON users(stripe_customer_id) WHERE stripe_customer_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_stripe_account_id
  ON users(stripe_account_id) WHERE stripe_account_id IS NOT NULL;
