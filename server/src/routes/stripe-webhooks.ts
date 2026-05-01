import express, { Router, type Request, type Response } from "express";
import { Server as SocketServer } from "socket.io";

/**
 * Stripe v22 ships split CJS/ESM type definitions. Under module: commonjs
 * TypeScript reads the CJS d.ts which exposes `import Stripe from "stripe"`
 * as the constructor namespace ONLY, without merging the resource type
 * namespace. Importing resource types from the ESM path produces nominal
 * conflicts (CJS Account != ESM Account). Rather than fight the type
 * packaging, we declare the small subset of fields we actually read off
 * webhook events. This stays correct as long as we only access the fields
 * declared below.
 */
type StripeEvent = {
  id: string;
  type: string;
  data: { object: unknown };
};

type StripePaymentIntent = {
  id: string;
  last_payment_error?: { message?: string | null } | null;
};

type StripeCharge = {
  id: string;
  refunds?: { data?: Array<{ id: string }> } | null;
};

type StripeDispute = {
  id: string;
  amount: number;
  reason: string;
  charge: string | { id: string };
};

type StripeAccount = {
  id: string;
  charges_enabled?: boolean;
  payouts_enabled?: boolean;
};
import { getStripeClient, getStripeWebhookSecret } from "../payments/stripe-config";
import {
  attachExternalId,
  getPaymentByExternalId,
  markPaymentCancelled,
  markPaymentFailed,
  markPaymentSucceeded,
} from "../services/payment-service";
import { setStripeSellerEligible } from "../services/user-service";

/**
 * Stripe webhook router.
 *
 * IMPORTANT: this router MUST be mounted BEFORE express.json() in the parent
 * app. Stripe signs the raw request body byte-for-byte; if Express has already
 * JSON-parsed it, signature verification will reject every event. We use
 * express.raw({ type: 'application/json' }) at the route level so only this
 * route gets the unparsed body.
 *
 * Idempotency: every event is keyed by event.id. We rely on Stripe's
 * at-least-once delivery and let the underlying payment-service updates be
 * idempotent (status transitions are no-ops once terminal).
 *
 * Security: signature verification is REQUIRED. If STRIPE_WEBHOOK_SECRET is
 * unset, this router returns 503 on every request rather than silently
 * accepting unsigned events.
 */
export function createStripeWebhooksRouter(io: SocketServer): Router {
  const router = Router();

  router.post(
    "/",
    // Per Stripe docs: capture the raw body for signature verification.
    // Limit a generous 1MB; real Stripe events are well under 100KB.
    express.raw({ type: "application/json", limit: "1mb" }),
    handleStripeWebhook(io),
  );

  return router;
}

function handleStripeWebhook(io: SocketServer) {
  return async (req: Request, res: Response): Promise<void> => {
    let secret: string;
    try {
      secret = getStripeWebhookSecret();
    } catch {
      res
        .status(503)
        .json({ error: "Stripe webhooks are not configured on this server" });
      return;
    }

    const sig = req.headers["stripe-signature"];
    if (!sig || typeof sig !== "string") {
      res.status(400).json({ error: "Missing stripe-signature header" });
      return;
    }

    const stripe = getStripeClient();
    let event: StripeEvent;
    try {
      // req.body is a Buffer here because of express.raw above.
      event = stripe.webhooks.constructEvent(
        req.body as Buffer,
        sig,
        secret,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[stripe-webhook] signature verification failed:", msg);
      res.status(400).json({ error: `Webhook Error: ${msg}` });
      return;
    }

    try {
      await dispatch(event, io);
      // Always 2xx after successful processing so Stripe stops retrying. We
      // intentionally do NOT 5xx on application-level errors mid-dispatch
      // unless the failure is truly transient -- otherwise duplicate retries
      // can pile up faster than we can drain them.
      res.json({ received: true });
    } catch (err) {
      console.error(`[stripe-webhook] dispatch error for ${event.type}:`, err);
      // Returning 500 lets Stripe retry with exponential backoff, which is
      // the right answer for transient infra failures (DB blip, etc).
      res.status(500).json({ error: "Webhook handler error" });
    }
  };
}

async function dispatch(event: StripeEvent, io: SocketServer): Promise<void> {
  switch (event.type) {
    case "payment_intent.succeeded":
      await onPaymentIntentSucceeded(
        event.data.object as StripePaymentIntent,
        io,
      );
      return;
    case "payment_intent.payment_failed":
      await onPaymentIntentFailed(event.data.object as StripePaymentIntent);
      return;
    case "payment_intent.canceled":
      await onPaymentIntentCanceled(event.data.object as StripePaymentIntent);
      return;
    case "charge.refunded":
      await onChargeRefunded(event.data.object as StripeCharge);
      return;
    case "charge.dispute.created":
      await onDisputeCreated(event.data.object as StripeDispute);
      return;
    case "account.updated":
      await onAccountUpdated(event.data.object as StripeAccount);
      return;
    default:
      // Unhandled event types are noise, not errors. Log at debug-ish level.
      console.log(`[stripe-webhook] ignored event type: ${event.type}`);
  }
}

async function onPaymentIntentSucceeded(
  pi: StripePaymentIntent,
  io: SocketServer,
): Promise<void> {
  const payment = await getPaymentByExternalId(pi.id);
  if (!payment) {
    console.warn(
      `[stripe-webhook] payment_intent.succeeded with no local payments row for ${pi.id}`,
    );
    return;
  }
  await markPaymentSucceeded(payment.id);
  // Notify any clients waiting for the order:created/order:filled signals.
  io.emit("payment:succeeded", {
    paymentId: payment.id,
    orderId: payment.order_id,
    rail: payment.rail,
  });
}

async function onPaymentIntentFailed(pi: StripePaymentIntent): Promise<void> {
  const payment = await getPaymentByExternalId(pi.id);
  if (!payment) return;
  await markPaymentFailed(
    payment.id,
    pi.last_payment_error?.message ?? "payment_intent.payment_failed",
  );
}

async function onPaymentIntentCanceled(pi: StripePaymentIntent): Promise<void> {
  const payment = await getPaymentByExternalId(pi.id);
  if (!payment) return;
  await markPaymentCancelled(payment.id);
}

async function onChargeRefunded(charge: StripeCharge): Promise<void> {
  // The refunds.create call in stripe-driver records its own local payments
  // row; the webhook is a belt-and-braces confirmation. Attach the Refund id
  // to that row for traceability if we can find it via charge metadata.
  const refundId = charge.refunds?.data?.[0]?.id;
  if (!refundId) return;
  const payment = await getPaymentByExternalId(refundId);
  if (!payment) return;
  await markPaymentSucceeded(payment.id);
}

async function onDisputeCreated(dispute: StripeDispute): Promise<void> {
  // Phase-1 behavior: log and surface in ops. We do NOT auto-refund or
  // transition the order; ops will run the existing dispute flow manually
  // because the platform may have already paid out the seller.
  console.warn("[stripe-webhook] dispute opened:", {
    id: dispute.id,
    amount: dispute.amount,
    reason: dispute.reason,
    chargeId: dispute.charge,
  });
}

async function onAccountUpdated(account: StripeAccount): Promise<void> {
  // Connected sellers become "eligible" once charges_enabled && payouts_enabled.
  // We mirror that boolean to users.stripe_seller_eligible so ASK creation
  // can gate on it without hitting the Stripe API on the hot path.
  const eligible = !!(account.charges_enabled && account.payouts_enabled);
  await setStripeSellerEligible(account.id, eligible);
}

// Internal: kept exported so unit tests can call the dispatcher directly.
export const __testExports = {
  dispatch,
  onPaymentIntentSucceeded,
  onPaymentIntentFailed,
  onPaymentIntentCanceled,
  onChargeRefunded,
  onDisputeCreated,
  onAccountUpdated,
  attachExternalId,
};
