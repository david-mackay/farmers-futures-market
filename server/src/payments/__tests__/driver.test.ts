import { describe, expect, it } from "vitest";
import { PaymentRail } from "../../shared/types";
import { getDriver } from "../index";

/**
 * Driver registry guarantees: callers should always be able to resolve a
 * driver for a known rail, and unknown rails should fail loudly rather than
 * defaulting to a guess.
 */
describe("PaymentDriver registry", () => {
  it("resolves a CRYPTO driver", () => {
    const driver = getDriver(PaymentRail.CRYPTO);
    expect(driver.rail).toBe(PaymentRail.CRYPTO);
  });

  it("exposes the four-method contract on the crypto driver", () => {
    const driver = getDriver(PaymentRail.CRYPTO);
    expect(typeof driver.prepareEscrowFunding).toBe("function");
    expect(typeof driver.verifyEscrowFunding).toBe("function");
    expect(typeof driver.releaseToSeller).toBe("function");
    expect(typeof driver.refundToBuyer).toBe("function");
  });

  it("throws on an unknown rail rather than silently defaulting", () => {
    expect(() => getDriver("XRP" as unknown as PaymentRail)).toThrow();
  });
});
