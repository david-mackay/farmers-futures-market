import Stripe from "stripe";

/** Instance type alias: `Stripe` itself is the constructor namespace. */
type StripeClient = Stripe.Stripe;

/**
 * Cached Stripe client. We pin the API version explicitly so a server upgrade
 * to a newer SDK version cannot silently change webhook payload shapes or
 * resource fields. Bumping is a deliberate two-step process: update the SDK,
 * update DEFAULT_API_VERSION below to match, and re-test webhook handlers.
 *
 * Required env:
 *   STRIPE_SECRET_KEY     -- platform secret key (sk_test_... or sk_live_...)
 *   STRIPE_WEBHOOK_SECRET -- whsec_... for verifying inbound webhook signatures
 *
 * Optional env:
 *   STRIPE_API_VERSION  -- override the pinned API version (rarely needed)
 *   PLATFORM_FEE_BPS    -- shared with the crypto rail; reused here
 */

/**
 * Latest API version that ships with the installed SDK
 * (stripe-node@22 -> "2026-04-22.dahlia"). Update when bumping the SDK.
 */
const DEFAULT_API_VERSION = "2026-04-22.dahlia";

let cachedClient: StripeClient | null = null;

export function getStripeClient(): StripeClient {
  if (cachedClient) return cachedClient;
  const secret = process.env.STRIPE_SECRET_KEY;
  if (!secret) {
    throw new Error(
      "STRIPE_SECRET_KEY is not set. Stripe rail is unavailable until configured.",
    );
  }
  // Stripe accepts the API version as a string; the SDK type for `apiVersion`
  // narrows to a literal union that we can't reproduce without depending on
  // SDK internals. The `as never` lets the literal flow through without
  // forcing every file that reads STRIPE_API_VERSION to import the SDK type.
  const apiVersion = (process.env.STRIPE_API_VERSION ?? DEFAULT_API_VERSION) as never;
  cachedClient = new Stripe(secret, {
    apiVersion,
    appInfo: {
      name: "futures-farmers-market",
      url: "https://github.com/davidmackay/futures-farmers-market",
    },
    // Built-in retries on idempotency-keyed requests; safe for our use since
    // every write call sends an explicit idempotency_key.
    maxNetworkRetries: 2,
    timeout: 20_000,
  });
  return cachedClient;
}

export function getStripeWebhookSecret(): string {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    throw new Error("STRIPE_WEBHOOK_SECRET is not set");
  }
  return secret;
}

/**
 * Whether the Stripe rail is configured at all. Routes use this as a
 * feature-flag: if false, Stripe-rail order creation is rejected with a
 * clear error rather than crashing on a missing key.
 */
export function isStripeConfigured(): boolean {
  return !!process.env.STRIPE_SECRET_KEY && !!process.env.STRIPE_WEBHOOK_SECRET;
}

/**
 * Platform fee in basis points (1% = 100 bps). Defaults to 500 (5%) to match
 * the crypto rail. Stripe Transfer amount = gross - (gross * bps / 10_000).
 */
export function getPlatformFeeBps(): number {
  return parseInt(process.env.PLATFORM_FEE_BPS ?? "500", 10);
}

/** Convert USD dollars to Stripe smallest-unit (cents). */
export function usdToCents(usd: number): number {
  return Math.round(usd * 100);
}

export function centsToUsd(cents: number): number {
  return cents / 100;
}

/** Test-only: reset cached client so env changes apply. Never call at runtime. */
export function __resetForTest(): void {
  cachedClient = null;
}
