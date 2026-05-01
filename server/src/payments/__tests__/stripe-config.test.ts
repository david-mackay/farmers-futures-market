import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __resetForTest,
  centsToUsd,
  getPlatformFeeBps,
  getStripeClient,
  getStripeWebhookSecret,
  isStripeConfigured,
  usdToCents,
} from "../stripe-config";

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  __resetForTest();
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  __resetForTest();
  vi.restoreAllMocks();
});

describe("stripe-config", () => {
  describe("isStripeConfigured", () => {
    it("returns false when STRIPE_SECRET_KEY is missing", () => {
      delete process.env.STRIPE_SECRET_KEY;
      delete process.env.STRIPE_WEBHOOK_SECRET;
      expect(isStripeConfigured()).toBe(false);
    });

    it("returns false when only the webhook secret is set", () => {
      delete process.env.STRIPE_SECRET_KEY;
      process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
      expect(isStripeConfigured()).toBe(false);
    });

    it("returns true when both secrets are set", () => {
      process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
      process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
      expect(isStripeConfigured()).toBe(true);
    });
  });

  describe("getStripeClient", () => {
    it("throws a helpful error if STRIPE_SECRET_KEY is missing", () => {
      delete process.env.STRIPE_SECRET_KEY;
      expect(() => getStripeClient()).toThrowError(/STRIPE_SECRET_KEY/);
    });

    it("returns a singleton across calls", () => {
      process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
      const a = getStripeClient();
      const b = getStripeClient();
      expect(a).toBe(b);
    });
  });

  describe("getStripeWebhookSecret", () => {
    it("throws when missing", () => {
      delete process.env.STRIPE_WEBHOOK_SECRET;
      expect(() => getStripeWebhookSecret()).toThrowError(/STRIPE_WEBHOOK_SECRET/);
    });

    it("returns the env value when set", () => {
      process.env.STRIPE_WEBHOOK_SECRET = "whsec_dummy";
      expect(getStripeWebhookSecret()).toBe("whsec_dummy");
    });
  });

  describe("usd <-> cents", () => {
    it("round-trips dollars through cents without drift on common values", () => {
      expect(usdToCents(10)).toBe(1000);
      expect(usdToCents(0.01)).toBe(1);
      expect(centsToUsd(1234)).toBe(12.34);
    });

    it("rounds to nearest cent for fractional inputs (no banker rounding surprise)", () => {
      // 12.345 -> 1234.5 -> rounds to 1235 with Math.round half-away-from-zero behavior on positives
      expect(usdToCents(12.345)).toBe(1235);
    });
  });

  describe("getPlatformFeeBps", () => {
    it("defaults to 500 (5%) when unset", () => {
      delete process.env.PLATFORM_FEE_BPS;
      expect(getPlatformFeeBps()).toBe(500);
    });

    it("respects PLATFORM_FEE_BPS override", () => {
      process.env.PLATFORM_FEE_BPS = "250";
      expect(getPlatformFeeBps()).toBe(250);
    });
  });
});
