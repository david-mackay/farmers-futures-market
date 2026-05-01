/**
 * Side-effect import: registers the crypto driver as soon as anyone imports
 * the payments module. Stripe driver stays lazy (loaded by `getDriver` on
 * first STRIPE rail call) so a missing Stripe env never breaks crypto-only
 * boots.
 */
import "./crypto-driver";

export { getDriver, registerDriver } from "./driver";
export type {
  PaymentDriver,
  PreparedEscrowFunding,
  VerifyEscrowFundingArgs,
  VerifyEscrowFundingResult,
} from "./driver";
