-- Stripe rail support: add payment_rail to orders, payments table for rail-specific
-- lifecycle data, and user-side fields for Stripe Customer + Connect Custom account
-- linkage and eligibility. Idempotent so re-running is safe.

-- 1. Orders: which rail this order settles on. Backfill 'CRYPTO' explicitly so
--    future readers see intent rather than a default. Existing CHECK constraints
--    on `orders` are preserved; a separate ALTER adds the rail constraint.
ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS payment_rail TEXT NOT NULL DEFAULT 'CRYPTO';

UPDATE orders SET payment_rail = 'CRYPTO' WHERE payment_rail IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_payment_rail_check'
  ) THEN
    ALTER TABLE orders
      ADD CONSTRAINT orders_payment_rail_check
      CHECK (payment_rail IN ('CRYPTO', 'STRIPE'));
  END IF;
END $$;

-- 2. Users: Stripe Customer (buyer side), Connect account (seller side), and
--    eligibility flags webhook-driven from `account.updated`.
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS stripe_customer_id TEXT;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS stripe_account_id TEXT;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS stripe_seller_eligible SMALLINT NOT NULL DEFAULT 0;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS stripe_buyer_eligible SMALLINT NOT NULL DEFAULT 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_stripe_customer_id
  ON users(stripe_customer_id) WHERE stripe_customer_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_stripe_account_id
  ON users(stripe_account_id) WHERE stripe_account_id IS NOT NULL;

-- 3. Payments: rail-specific lifecycle records. One row per Stripe operation
--    (PaymentIntent, Transfer, Refund) or crypto operation (escrow fund tx).
--    `external_id` is the PaymentIntent / Transfer / Refund id for Stripe and
--    the Solana tx signature for CRYPTO. `idempotency_key` is what we send to
--    Stripe so retries collapse server-side.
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

CREATE INDEX IF NOT EXISTS idx_payments_order_kind ON payments(order_id, kind);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_external_id
  ON payments(external_id) WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_idempotency_key
  ON payments(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments(status);
