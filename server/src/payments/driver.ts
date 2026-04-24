import { PaymentRail } from "../shared/types";

/**
 * Rail-agnostic settlement primitives. `order-service.ts` calls these methods
 * and never knows whether funds are sitting in a Stripe account or a Solana
 * escrow ATA. Each rail implements the four primitives onto its own SDK.
 *
 * Naming: "escrow" here is the platform-held holding period between buyer
 * payment and seller release. On the crypto rail it is a literal SPL escrow
 * keypair; on the Stripe rail it is funds sitting on the platform's Stripe
 * balance prior to a Transfer to the connected account.
 */

export interface PreparedEscrowFunding {
  /**
   * Stable id we hand to clients to track this attempt; for crypto this is
   * the soon-to-be order id (BID flow) or the existing order id (fill flow);
   * for Stripe it is the PaymentIntent id.
   */
  reference: string;
  /**
   * Rail-specific payload the client needs to actually pay. For crypto this
   * is the base64-encoded unsigned USDC transfer transaction. For Stripe it
   * is the PaymentIntent client_secret (PaymentElement-ready).
   */
  clientPayload: string;
  amountUnits: number;
  /** 'usdc' or 'usd'. */
  currency: string;
}

export interface VerifyEscrowFundingArgs {
  /** Tx signature (crypto) or PaymentIntent id (stripe). */
  proof: string;
  payerWallet: string;
  amountUnits: number;
}

export interface VerifyEscrowFundingResult {
  verified: boolean;
  /** For Stripe this lets the caller distinguish "succeeded" from "still processing". */
  status?: "SUCCEEDED" | "PENDING" | "FAILED";
}

export interface PaymentDriver {
  readonly rail: PaymentRail;

  /** Build the unsigned tx (crypto) or create the PaymentIntent (stripe). */
  prepareEscrowFunding(args: {
    orderId: string;
    payerWallet: string;
    payerUserId: string;
    amountUnits: number;
  }): Promise<PreparedEscrowFunding>;

  /**
   * Confirm that the buyer's payment has actually settled. For crypto this
   * waits for tx confirmation and inspects the transaction; for Stripe this
   * is best-effort -- the canonical signal is the webhook -- and reads the
   * local payments row's status.
   */
  verifyEscrowFunding(args: VerifyEscrowFundingArgs): Promise<VerifyEscrowFundingResult>;

  /**
   * Send funds from the platform escrow to the seller. Crypto: SPL transfer
   * from escrow ATA. Stripe: Transfer to connected account.
   */
  releaseToSeller(args: {
    orderId: string;
    sellerWallet: string;
    amountUnits: number;
  }): Promise<{ receipt: string }>;

  /**
   * Refund the buyer. Crypto: SPL transfer escrow -> buyer. Stripe: Refund on
   * the original PaymentIntent (and Transfer Reversal if a release already
   * happened).
   */
  refundToBuyer(args: {
    orderId: string;
    buyerWallet: string;
    amountUnits: number;
  }): Promise<{ receipt: string }>;
}

/**
 * Driver registry. Drivers register themselves on import via `registerDriver`,
 * which keeps `driver.ts` free of imports of the rail-specific modules. That
 * matters because each driver pulls in heavy SDKs (Solana web3, Stripe) and
 * we want one rail's failure to load (e.g. Stripe missing env) to not poison
 * the other rail.
 *
 * Stripe driver is loaded lazily on first request; crypto is loaded eagerly
 * in `index.ts` so the existing crypto flows never pay for a lazy require.
 */
const registry = new Map<PaymentRail, PaymentDriver>();

export function registerDriver(driver: PaymentDriver): void {
  registry.set(driver.rail, driver);
}

export function getDriver(rail: PaymentRail): PaymentDriver {
  if (rail === PaymentRail.STRIPE && !registry.has(PaymentRail.STRIPE)) {
    // Lazy-load Stripe so a misconfigured Stripe env never breaks crypto-only
    // deployments. The require resolves to a singleton that calls
    // registerDriver as a side effect.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require("./stripe-driver");
  }
  const driver = registry.get(rail);
  if (!driver) {
    throw new Error(`No driver registered for payment rail: ${rail}`);
  }
  return driver;
}
