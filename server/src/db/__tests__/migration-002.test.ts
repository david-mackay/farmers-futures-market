import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Migration 002 must be safely re-runnable. We don't have a live Postgres in
 * unit tests, so we verify the SQL file's structural guarantees: every
 * ALTER/CREATE uses IF [NOT] EXISTS, the CHECK constraint addition is wrapped
 * in a DO block that tests pg_constraint, and the new columns + table are
 * present.
 */
const MIGRATION = readFileSync(
  join(__dirname, "..", "migrations", "002_add_stripe_rail.sql"),
  "utf8",
);

const SCHEMA = readFileSync(
  join(__dirname, "..", "schema.sql"),
  "utf8",
);

describe("migration 002: add stripe rail", () => {
  it("adds payment_rail to orders idempotently", () => {
    expect(MIGRATION).toMatch(
      /ALTER TABLE orders\s+ADD COLUMN IF NOT EXISTS payment_rail TEXT NOT NULL DEFAULT 'CRYPTO'/,
    );
  });

  it("backfills existing orders to CRYPTO explicitly so intent is preserved", () => {
    expect(MIGRATION).toMatch(
      /UPDATE orders SET payment_rail = 'CRYPTO' WHERE payment_rail IS NULL/,
    );
  });

  it("guards the CHECK constraint behind a pg_constraint existence test", () => {
    expect(MIGRATION).toMatch(/pg_constraint WHERE conname = 'orders_payment_rail_check'/);
    expect(MIGRATION).toMatch(/CHECK \(payment_rail IN \('CRYPTO', 'STRIPE'\)\)/);
  });

  it("adds Stripe identifiers and eligibility flags to users", () => {
    for (const col of [
      "stripe_customer_id TEXT",
      "stripe_account_id TEXT",
      "stripe_seller_eligible SMALLINT NOT NULL DEFAULT 0",
      "stripe_buyer_eligible SMALLINT NOT NULL DEFAULT 1",
    ]) {
      expect(MIGRATION).toContain(`ADD COLUMN IF NOT EXISTS ${col}`);
    }
  });

  it("creates the payments table with rail/kind/status CHECK constraints", () => {
    expect(MIGRATION).toMatch(/CREATE TABLE IF NOT EXISTS payments/);
    expect(MIGRATION).toMatch(/CHECK \(rail IN \('CRYPTO', 'STRIPE'\)\)/);
    expect(MIGRATION).toMatch(
      /CHECK \(kind IN \('ESCROW_FUND', 'RELEASE', 'REFUND'\)\)/,
    );
    expect(MIGRATION).toMatch(
      /CHECK \(status IN \('PENDING', 'SUCCEEDED', 'FAILED', 'CANCELLED'\)\)/,
    );
  });

  it("creates partial unique indexes on Stripe ids and the payment external_id", () => {
    expect(MIGRATION).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS idx_users_stripe_customer_id\s+ON users\(stripe_customer_id\) WHERE stripe_customer_id IS NOT NULL/,
    );
    expect(MIGRATION).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS idx_users_stripe_account_id\s+ON users\(stripe_account_id\) WHERE stripe_account_id IS NOT NULL/,
    );
    expect(MIGRATION).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_external_id\s+ON payments\(external_id\) WHERE external_id IS NOT NULL/,
    );
    expect(MIGRATION).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_idempotency_key\s+ON payments\(idempotency_key\) WHERE idempotency_key IS NOT NULL/,
    );
  });
});

describe("schema.sql parity with migration 002", () => {
  it("base schema includes payment_rail on orders so fresh DBs match migrated DBs", () => {
    expect(SCHEMA).toMatch(
      /payment_rail TEXT NOT NULL DEFAULT 'CRYPTO' CHECK \(payment_rail IN \('CRYPTO', 'STRIPE'\)\)/,
    );
  });

  it("base schema declares the payments table", () => {
    expect(SCHEMA).toMatch(/CREATE TABLE IF NOT EXISTS payments/);
  });

  it("base schema declares all four new user columns", () => {
    for (const col of [
      "stripe_customer_id TEXT",
      "stripe_account_id TEXT",
      "stripe_seller_eligible SMALLINT NOT NULL DEFAULT 0",
      "stripe_buyer_eligible SMALLINT NOT NULL DEFAULT 1",
    ]) {
      expect(SCHEMA).toContain(col);
    }
  });
});
