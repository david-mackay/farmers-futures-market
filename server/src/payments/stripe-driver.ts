import {
  PaymentDriver,
  PreparedEscrowFunding,
  VerifyEscrowFundingArgs,
  VerifyEscrowFundingResult,
  registerDriver,
} from "./driver";
import { PaymentKind, PaymentRail, PaymentStatus } from "../shared/types";
import { getStripeClient } from "./stripe-config";
import {
  attachExternalId,
  getPaymentByExternalId,
  getPaymentsForOrder,
  recordPaymentAttempt,
} from "../services/payment-service";
import {
  getUserById,
  getUserByStripeCustomerId,
  setStripeCustomerId,
} from "../services/user-service";

/**
 * Stripe rail driver. Implements the same four-method PaymentDriver contract
 * as the crypto driver, on top of Stripe Connect "separate charges and
 * transfers":
 *
 *   prepareEscrowFunding    -> create a PaymentIntent (no transfer_data;
 *                              funds land on the platform balance).
 *   verifyEscrowFunding     -> read the local payments row written by the
 *                              webhook; PaymentIntent.status is the canonical
 *                              signal but we trust the webhook -> DB pipe.
 *   releaseToSeller         -> create a Transfer from platform -> connected
 *                              account (Unit 6 -- not yet implemented here).
 *   refundToBuyer           -> create a Refund (and Transfer Reversal if a
 *                              Transfer already happened; Unit 6).
 *
 * Amounts on this rail are USD cents (Stripe smallest unit). The order
 * service computes USD from JMD at order creation and persists it so a
 * later FX shift cannot reprice the order mid-flight.
 */

/**
 * Idempotency keys are deterministic per (orderId, kind) so retries -- whether
 * caused by network blips or duplicate webhook processing -- always collapse
 * to the same Stripe object.
 */
function idempotencyKey(orderId: string, kind: PaymentKind, attempt = 0): string {
  return `ffm_${orderId}_${kind.toLowerCase()}_${attempt}`;
}

/**
 * Find or create a Stripe Customer for a user. The Customer id is cached on
 * `users.stripe_customer_id` so subsequent payments collapse onto one
 * Customer (which is required for saved payment methods later).
 */
async function ensureStripeCustomer(userId: string): Promise<string> {
  const user = await getUserById(userId);
  if (!user) throw new Error(`User ${userId} not found`);
  if (user.stripe_customer_id) return user.stripe_customer_id;

  const stripe = getStripeClient();
  const customer = await stripe.customers.create(
    {
      email: user.email ?? undefined,
      name: user.display_name,
      metadata: {
        ffm_user_id: user.id,
        ffm_wallet_address: user.address,
      },
    },
    { idempotencyKey: `ffm_customer_${user.id}` },
  );
  await setStripeCustomerId(user.id, customer.id);
  return customer.id;
}

export const stripeDriver: PaymentDriver = {
  rail: PaymentRail.STRIPE,

  async prepareEscrowFunding(args): Promise<PreparedEscrowFunding> {
    const stripe = getStripeClient();
    const customerId = await ensureStripeCustomer(args.payerUserId);

    const key = idempotencyKey(args.orderId, PaymentKind.ESCROW_FUND);

    // Record the local intent first so we have something to reconcile against
    // when the webhook arrives. recordPaymentAttempt is idempotent on
    // idempotency_key, so concurrent retries collapse here too.
    const local = await recordPaymentAttempt({
      orderId: args.orderId,
      rail: PaymentRail.STRIPE,
      kind: PaymentKind.ESCROW_FUND,
      amountUnits: args.amountUnits,
      currency: "usd",
      idempotencyKey: key,
      userId: args.payerUserId,
    });

    const intent = await stripe.paymentIntents.create(
      {
        amount: args.amountUnits,
        currency: "usd",
        customer: customerId,
        // We deliberately omit transfer_data + application_fee_amount: the
        // platform holds funds for the duration of the escrow (potentially
        // weeks). Transfer to the seller happens at releaseToSeller time.
        automatic_payment_methods: { enabled: true },
        metadata: {
          ffm_order_id: args.orderId,
          ffm_payment_id: local.id,
          ffm_user_id: args.payerUserId,
          ffm_wallet_address: args.payerWallet,
        },
      },
      { idempotencyKey: key },
    );

    // Attach the PaymentIntent id so the webhook can find this row.
    if (local.external_id !== intent.id) {
      await attachExternalId(local.id, intent.id);
    }

    if (!intent.client_secret) {
      throw new Error(`PaymentIntent ${intent.id} has no client_secret`);
    }

    return {
      reference: intent.id,
      clientPayload: intent.client_secret,
      amountUnits: args.amountUnits,
      currency: "usd",
    };
  },

  async verifyEscrowFunding(
    args: VerifyEscrowFundingArgs,
  ): Promise<VerifyEscrowFundingResult> {
    // On the Stripe rail the webhook is the source of truth. We reconcile
    // against the local payments row keyed by PaymentIntent id (`proof`).
    const payment = await getPaymentByExternalId(args.proof);
    if (!payment || payment.rail !== PaymentRail.STRIPE) {
      return { verified: false, status: "FAILED" };
    }
    if (payment.amount_units !== args.amountUnits) {
      return { verified: false, status: "FAILED" };
    }
    switch (payment.status) {
      case PaymentStatus.SUCCEEDED:
        return { verified: true, status: "SUCCEEDED" };
      case PaymentStatus.PENDING:
        return { verified: false, status: "PENDING" };
      default:
        return { verified: false, status: "FAILED" };
    }
  },

  async releaseToSeller(): Promise<{ receipt: string }> {
    // Implemented in Unit 6 (seller-side onboarding + Transfers). Throwing
    // here loud-and-clear is the right behavior for now: order-service must
    // not silently skip seller payout.
    throw new Error("Stripe releaseToSeller not yet implemented (Unit 6)");
  },

  async refundToBuyer(args): Promise<{ receipt: string }> {
    const stripe = getStripeClient();
    // Find the original ESCROW_FUND payment for this order to refund against.
    const escrowFunds = await getPaymentsForOrder(
      args.orderId,
      PaymentKind.ESCROW_FUND,
    );
    const original = escrowFunds.find(
      (p) =>
        p.rail === PaymentRail.STRIPE &&
        p.status === PaymentStatus.SUCCEEDED &&
        !!p.external_id,
    );
    if (!original?.external_id) {
      throw new Error(
        `No succeeded Stripe escrow funding found for order ${args.orderId}`,
      );
    }

    const key = idempotencyKey(args.orderId, PaymentKind.REFUND);
    const local = await recordPaymentAttempt({
      orderId: args.orderId,
      rail: PaymentRail.STRIPE,
      kind: PaymentKind.REFUND,
      amountUnits: args.amountUnits,
      currency: "usd",
      idempotencyKey: key,
      userId: original.user_id ?? null,
    });

    const refund = await stripe.refunds.create(
      {
        payment_intent: original.external_id,
        amount: args.amountUnits,
        metadata: {
          ffm_order_id: args.orderId,
          ffm_payment_id: local.id,
        },
      },
      { idempotencyKey: key },
    );

    return { receipt: refund.id };
  },
};

registerDriver(stripeDriver);

// Internal: exposed for tests that need to validate Customer create-or-fetch
// without going through the driver entry points.
export const __testExports = {
  ensureStripeCustomer,
  idempotencyKey,
  getUserByStripeCustomerId,
};
