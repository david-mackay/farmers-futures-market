import { PaymentDriver, PreparedEscrowFunding, VerifyEscrowFundingArgs, VerifyEscrowFundingResult, registerDriver } from "./driver";
import { PaymentRail } from "../shared/types";
import {
  buildUsdcTransferForBuyer,
  sendUsdcFromEscrow,
  verifyUsdcTransfer,
} from "../solana/usdc";

/**
 * Crypto rail driver. A thin facade over `solana/usdc.ts` -- preserving the
 * existing escrow semantics exactly. The behavior change vs pre-refactor is
 * purely indirection: order-service used to import `solana/usdc.ts` directly,
 * now it goes through this module so the Stripe driver can implement the same
 * surface for the other rail.
 *
 * `amountUnits` here is USDC smallest units (6 decimals), matching the
 * existing `amountSmallestUnit` parameter on the underlying functions.
 */
export const cryptoDriver: PaymentDriver = {
  rail: PaymentRail.CRYPTO,

  async prepareEscrowFunding(args): Promise<PreparedEscrowFunding> {
    const tx = await buildUsdcTransferForBuyer({
      buyerWallet: args.payerWallet,
      amountSmallestUnit: args.amountUnits,
    });
    return {
      reference: args.orderId,
      clientPayload: tx,
      amountUnits: args.amountUnits,
      currency: "usdc",
    };
  },

  async verifyEscrowFunding(
    args: VerifyEscrowFundingArgs,
  ): Promise<VerifyEscrowFundingResult> {
    const result = await verifyUsdcTransfer({
      txSignature: args.proof,
      expectedFromWallet: args.payerWallet,
      expectedAmountUsdc: args.amountUnits,
    });
    return {
      verified: result.verified,
      status: result.verified ? "SUCCEEDED" : "FAILED",
    };
  },

  async releaseToSeller(args): Promise<{ receipt: string }> {
    const sig = await sendUsdcFromEscrow({
      recipientWallet: args.sellerWallet,
      amountSmallestUnit: args.amountUnits,
    });
    return { receipt: sig };
  },

  async refundToBuyer(args): Promise<{ receipt: string }> {
    // Refund on the crypto rail is the same primitive as a release: a transfer
    // out of the escrow ATA to a destination wallet. The accounting (which
    // user we credit, what status the order ends in) is the order-service's
    // job; the driver only knows how to move tokens.
    const sig = await sendUsdcFromEscrow({
      recipientWallet: args.buyerWallet,
      amountSmallestUnit: args.amountUnits,
    });
    return { receipt: sig };
  },
};

registerDriver(cryptoDriver);
