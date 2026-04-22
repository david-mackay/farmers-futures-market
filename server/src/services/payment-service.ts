import db from "../db/connection";
import { v4 as uuid } from "uuid";
import {
  Payment,
  PaymentKind,
  PaymentRail,
  PaymentStatus,
} from "../shared/types";

/**
 * Persistence helpers for the `payments` table. The driver layer creates rows
 * via `recordPaymentAttempt` when it issues a Stripe / on-chain operation, and
 * the webhook (or the synchronous verify path on crypto rail) finalizes them
 * via `markPayment*`.
 *
 * Idempotency happens at two layers:
 *   - Stripe: we send `idempotency_key` so retries collapse on Stripe's side.
 *   - Local: `idempotency_key` is also UNIQUE in our DB so retries collapse
 *     here too. Callers should look up a row with the planned key before
 *     creating a new attempt.
 */

function rowToPayment(row: Record<string, unknown>): Payment {
  return {
    id: row.id as string,
    order_id: row.order_id as string,
    rail: row.rail as PaymentRail,
    kind: row.kind as PaymentKind,
    status: row.status as PaymentStatus,
    external_id: (row.external_id as string | null) ?? null,
    amount_units: Number(row.amount_units),
    currency: row.currency as string,
    idempotency_key: (row.idempotency_key as string | null) ?? null,
    user_id: (row.user_id as string | null) ?? null,
    error: (row.error as string | null) ?? null,
    created_at: row.created_at as string,
    updated_at: row.updated_at as string,
  };
}

export async function getPaymentById(id: string): Promise<Payment | undefined> {
  const row = await db.get("SELECT * FROM payments WHERE id = $1", [id]);
  return row ? rowToPayment(row as Record<string, unknown>) : undefined;
}

export async function getPaymentByExternalId(
  externalId: string,
): Promise<Payment | undefined> {
  const row = await db.get("SELECT * FROM payments WHERE external_id = $1", [
    externalId,
  ]);
  return row ? rowToPayment(row as Record<string, unknown>) : undefined;
}

export async function getPaymentByIdempotencyKey(
  key: string,
): Promise<Payment | undefined> {
  const row = await db.get(
    "SELECT * FROM payments WHERE idempotency_key = $1",
    [key],
  );
  return row ? rowToPayment(row as Record<string, unknown>) : undefined;
}

export async function getPaymentsForOrder(
  orderId: string,
  kind?: PaymentKind,
): Promise<Payment[]> {
  const rows = kind
    ? await db.all(
        "SELECT * FROM payments WHERE order_id = $1 AND kind = $2 ORDER BY created_at ASC",
        [orderId, kind],
      )
    : await db.all(
        "SELECT * FROM payments WHERE order_id = $1 ORDER BY created_at ASC",
        [orderId],
      );
  return (rows as Record<string, unknown>[]).map(rowToPayment);
}

/**
 * Insert a new payment row in PENDING state. Returns the existing row if one
 * with the same idempotency_key already exists (collapsing retries).
 */
export async function recordPaymentAttempt(args: {
  orderId: string;
  rail: PaymentRail;
  kind: PaymentKind;
  amountUnits: number;
  currency: string;
  idempotencyKey: string;
  userId?: string | null;
  externalId?: string | null;
}): Promise<Payment> {
  const existing = await getPaymentByIdempotencyKey(args.idempotencyKey);
  if (existing) return existing;

  const id = uuid();
  await db.run(
    `INSERT INTO payments
       (id, order_id, rail, kind, status, external_id, amount_units, currency, idempotency_key, user_id)
     VALUES ($1, $2, $3, $4, 'PENDING', $5, $6, $7, $8, $9)`,
    [
      id,
      args.orderId,
      args.rail,
      args.kind,
      args.externalId ?? null,
      args.amountUnits,
      args.currency,
      args.idempotencyKey,
      args.userId ?? null,
    ],
  );
  return (await getPaymentById(id))!;
}

export async function attachExternalId(
  paymentId: string,
  externalId: string,
): Promise<void> {
  await db.run(
    "UPDATE payments SET external_id = $1, updated_at = NOW() WHERE id = $2",
    [externalId, paymentId],
  );
}

export async function markPaymentSucceeded(
  paymentId: string,
): Promise<Payment | undefined> {
  await db.run(
    `UPDATE payments SET status = 'SUCCEEDED', updated_at = NOW(), error = NULL
     WHERE id = $1 AND status <> 'SUCCEEDED'`,
    [paymentId],
  );
  return getPaymentById(paymentId);
}

export async function markPaymentFailed(
  paymentId: string,
  message: string,
): Promise<Payment | undefined> {
  await db.run(
    `UPDATE payments SET status = 'FAILED', error = $1, updated_at = NOW()
     WHERE id = $2 AND status NOT IN ('SUCCEEDED', 'CANCELLED')`,
    [message, paymentId],
  );
  return getPaymentById(paymentId);
}

export async function markPaymentCancelled(
  paymentId: string,
): Promise<Payment | undefined> {
  await db.run(
    `UPDATE payments SET status = 'CANCELLED', updated_at = NOW()
     WHERE id = $1 AND status = 'PENDING'`,
    [paymentId],
  );
  return getPaymentById(paymentId);
}
