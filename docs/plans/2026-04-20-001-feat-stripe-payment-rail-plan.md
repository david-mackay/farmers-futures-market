---
title: "feat: Stripe as preferred settlement rail alongside crypto"
type: feat
status: active
date: 2026-04-20
---

# feat: Stripe as preferred settlement rail alongside crypto

## Overview

Today, every order — buyer deposit, ASK fill, dispute refund, voucher resale — settles in USDC on Solana through a platform-controlled escrow keypair. We will introduce **Stripe** as a second, preferred settlement rail. When both counterparties are Stripe-eligible (US/UK/EEA/CA bank-eligible farmer + US-domiciled buyer in phase 1), the order is created on the Stripe rail by default. Otherwise the existing USDC/Solana rail is used. The two rails coexist behind a `payment_rail` field on each order; the order lifecycle, contract semantics, dispute logic, and timing rules stay identical between rails.

## Problem Frame

Crypto-only settlement is a real friction barrier for the most common buyer in the platform's target market: a US restaurant, distributor, or specialty grocer who wants Jamaican produce futures but has no Solana wallet, no USDC, and no appetite to acquire either. Today they cannot transact at all. We need a credit-card / ACH on-ramp that feels native to that buyer while preserving the platform's escrow guarantees and not breaking the existing crypto path that Jamaican farmers and crypto-native users already rely on.

The constraint is that **Stripe Connect cannot pay out to Jamaican bank accounts** (verified against Stripe docs and the Jan 2026 cross-border-payouts changelog). So Stripe is additive, not replacing — it is the "preferred" rail when geography permits, and the crypto rail is the universal fallback that also serves JM-resident farmers who cannot receive a Stripe Connect payout.

## Requirements Trace

- **R1.** A buyer with a US-issued card can fund a BID, fill an ASK, or buy a voucher without ever touching a Solana wallet, while the order behaves identically to a crypto-rail order in the order book and downstream contract logic.
- **R2.** A US/UK/EEA/CA farmer can onboard a Stripe Connect Custom account, complete KYC inside the app, and receive automated payouts to their bank when the contract settles.
- **R3.** The platform holds buyer funds (Stripe equivalent of the USDC escrow) until `funds_released_at` or `refunded_at`, mirroring the existing escrow lifecycle including the 1-day delivery auto-release window.
- **R4.** When both parties are Stripe-eligible, Stripe is the default rail at order-creation/fill time, and the crypto rail is a single-click "Pay with crypto wallet" alternative. When either party isn't Stripe-eligible, the Stripe rail is hidden and the crypto rail is used.
- **R5.** Disputes (`contestDelivery`) and platform-resolved outcomes (`resolveDispute` release/refund) work end-to-end on the Stripe rail using Stripe Refunds and Transfer Reversals.
- **R6.** Voucher resale on the secondary market supports Stripe payment between the new and prior holder when both are Stripe-eligible.
- **R7.** All Stripe payment side-effects (capture, refund, transfer, payout, dispute, account update) are driven by signed webhooks, not by trusting client confirmations alone.
- **R8.** No regression to the existing USDC flow: any order where `payment_rail = 'CRYPTO'` continues to work exactly as today.

## Scope Boundaries

- **Phase 1 = US-only on both sides.** Stripe charges only US-issued cards; Stripe-eligible farmers must have US/UK/EEA/CA bank accounts (Connect Custom supported regions). All other counterparty geographies stay on crypto. We do not attempt JM payouts from Stripe in phase 1.
- **Not building** a generic abstraction for arbitrary future processors (Wise, FAC, FlutterWave, etc.). The two-rail abstraction is `STRIPE | CRYPTO`, not pluggable.
- **Not changing** the order book display currency (still JMD) or the contract-side semantics (BID/ASK, relist, voucher).
- **Not migrating** in-flight crypto orders to Stripe. They settle on the rail they were created on.
- **Not implementing** subscriptions, Stripe Tax, or Stripe Issuing.
- **Not building** a Connect Express UX. Decision was Connect Custom — we own the KYC UX inside the app.
- **Not adding** a new auth provider. Reown AppKit's email/social login already produces a Solana embedded-wallet address, which keeps `users.address` populated and our `x-user-id` header model intact even for buyers who never touch a self-custody wallet.

## Context & Research

### Relevant Code and Patterns

- `server/src/services/order-service.ts` — full settlement state machine. Every Stripe-rail action plugs into the same lifecycle methods (`prepareBidOrder`/`confirmBidOrder`, `initiateFillForPayment`/`confirmFillWithPayment`, `confirmReceipt`, `applyAutoRelease`, `cancelOrder`, `contestDelivery`, `resolveDispute`).
- `server/src/solana/usdc.ts` — the crypto-rail "driver." Models the contract surface that a `server/src/payments/stripe.ts` driver should mirror (build payment intent, verify payment, send-from-escrow, refund-from-escrow).
- `server/src/solana/config.ts` — single-instance pattern for SDK clients and env-driven config (`getConnection`, `getEscrowKeypair`). Stripe client should follow the same shape (`getStripeClient()`).
- `server/src/routes/orders.ts` — the routes that today expose `prepare-bid`, `confirm-bid`, `initiate-fill`, `confirm-fill`, `release-fill`, `escrow/*`. Stripe-rail equivalents live alongside these as `*-stripe` siblings, dispatched by the rail field.
- `server/src/db/schema.sql` — orders table already has the fields needed to track lifecycle timestamps (`escrow_funded_at`, `delivered_at`, `funds_released_at`, `refunded_at`). We extend with `payment_rail` and a separate `payments` table; we do not push Stripe IDs onto `orders` directly.
- `hooks/use-create-bid-with-deposit.ts` and `hooks/use-fill-with-payment.ts` — current crypto-rail client flows. Stripe equivalents (`use-create-bid-with-stripe`, `use-fill-with-stripe`) follow the same prepare → confirm → server-verify shape, except the wallet step is replaced by a Stripe.js / Payment Element confirmation.
- `contexts/appkit-provider.tsx` and Reown AppKit — already supports email/social login on Solana that produces an embedded wallet. No new auth integration is required for Stripe-only buyers.
- `server/src/middleware/auth.ts` — `x-user-id` header model. Webhook routes must bypass this middleware (Stripe is not a logged-in user).
- `shared/constants.ts` — `JMD_PER_USD` constant. Stripe rail uses the same FX baseline; rate is captured per-order in `total_amount_usd_cents` so post-creation FX drift cannot alter what was charged.

### Institutional Learnings

- No `docs/solutions/` exists yet. This plan is the first documented architectural decision in this repo.

### External References

- Stripe Connect Custom — https://docs.stripe.com/connect/custom-accounts (KYC ownership, account creation, capability requests).
- Separate charges and transfers (the canonical "platform-as-escrow" pattern with arbitrarily delayed transfers) — https://docs.stripe.com/connect/separate-charges-and-transfers.
- Cross-border payouts country support — https://docs.stripe.com/connect/cross-border-payouts (confirmed Jamaica is unsupported as of Jan 2026 changelog).
- Webhook signature verification with Express + raw body — https://docs.stripe.com/webhooks/signatures.
- PaymentIntent lifecycle and idempotency — https://docs.stripe.com/payments/paymentintents/lifecycle.
- Reown AppKit email & socials on Solana — https://docs.reown.com/appkit/authentication/socials.

## Key Technical Decisions

- **Two-rail model behind a `payment_rail` enum** (`STRIPE | CRYPTO`) on `orders`. Lifecycle code is rail-agnostic; rail-specific logic lives behind a thin `PaymentDriver` interface (`server/src/payments/driver.ts`) with two implementations (`stripe.ts`, `crypto.ts` — the latter wraps existing `solana/usdc.ts`). This isolates Stripe knowledge to one module and lets `order-service.ts` dispatch by rail without sprinkling `if (order.payment_rail === ...)` checks everywhere.
- **Stripe escrow pattern = "separate charges and transfers."** Buyers are charged to the platform's Stripe account (`PaymentIntent` with no `transfer_data`), funds sit on the platform balance for the contract's lifetime, and a `Transfer` to the seller's connected account is created at `confirmReceipt` / auto-release time. This is the only Stripe pattern that supports the multi-week-to-multi-month settlement window inherent to a futures market — `manual_capture` only holds for ~7 days.
- **Connect Custom over Express.** User chose this to own KYC UX. Implication: we collect required `Account` and `Person` fields ourselves via Stripe.js's account-onboarding components and call `accounts.update`/`persons.create`. Onboarding state is driven by webhook `account.updated` events (`requirements.currently_due`, `payouts_enabled`, `charges_enabled`).
- **Webhooks are the source of truth.** Client `confirm-*-stripe` endpoints record the PaymentIntent ID into our `payments` table and return success once `paymentIntent.status === 'succeeded'`, but the canonical "escrow funded" timestamp on `orders.escrow_funded_at` is set inside the `payment_intent.succeeded` webhook handler (idempotent). This protects against client-side abandonment between charge and DB write.
- **Reservation parity.** The existing 5-minute `pending_fill_by` reservation extends unchanged to Stripe — we set the reservation when issuing a PaymentIntent and clear it on success, expiry, or `payment_intent.payment_failed` webhook.
- **FX is locked at order creation** as `total_amount_usd_cents` (Stripe's smallest unit), computed from `price (JMD/kg) × quantity / JMD_PER_USD × 100`. This mirrors how `total_amount_usdc` is locked today.
- **Rail eligibility lives in user profile**, not computed on the fly. Buyers gain `stripe_buyer_eligible` after their first successful Stripe charge OR explicitly on signup if their Reown auth method implies fiat preference. Farmers gain `stripe_seller_eligible` only after `account.updated` flips `payouts_enabled` to true. Eligibility is queried at order-form time to decide whether to show "Pay with Stripe" as default.
- **No new auth.** Reown AppKit's email/social login already creates a Solana embedded wallet; `users.address` stays populated and the `x-user-id` model is unchanged. Stripe Customer ID is stored on the user row and linked to that address.
- **Webhook route is mounted before `express.json()`** with `express.raw({ type: 'application/json' })` so signature verification works against the raw body. The current `app.use(express.json())` in `server/src/index.ts` would silently break Stripe signature checks if mounted globally before the webhook route.
- **Idempotency keys** on every Stripe write — `PaymentIntent.create` keyed by `order_id + 'bid'` or `order_id + 'fill' + user_id`, `Transfer.create` keyed by `order_id + 'release'`, `Refund.create` keyed by `order_id + 'refund'`. Webhook handlers are idempotent at the DB level by checking the destination timestamp before writing.
- **Application fee = `PLATFORM_FEE_BPS`** (5% default) applied as `application_fee_amount` on the transfer. Stripe processing fees come out of the platform's net revenue, not the seller's payout (the seller is paid the gross order amount minus the 5% platform fee, identical to crypto rail).
- **No PII at rest beyond what Stripe already needs.** SSN/EIN/DOB collected for KYC are forwarded to Stripe via Stripe.js or token-based field encryption and never stored in our DB. We persist only Stripe `account_id` and capability state.

## Open Questions

### Resolved During Planning

- **Default rail UX:** Stripe is default when both sides are Stripe-eligible; crypto is a "Pay with wallet" alternative button on the same form. (Per user.)
- **Payout model:** Connect Custom (own KYC). (Per user.)
- **Settlement currency:** USD. JMD-denominated price converted at order creation; stored as `total_amount_usd_cents`. (Per user.)
- **Auth for non-wallet buyers:** Reown's email/social login produces an embedded Solana wallet; no separate auth provider needed.
- **Phase 1 geography:** US buyers + US/UK/EEA/CA Stripe-payable farmers. Crypto rail handles everything else, including all Jamaican farmers. (Per user.)
- **Crypto rail status:** unchanged. The new code path is purely additive.

### Deferred to Implementation

- Exact Stripe API version pin — pick the latest stable when adding the dependency, then freeze.
- Whether Connect onboarding uses Stripe.js's hosted onboarding components vs fully custom forms — start with the hosted components for KYC field UX (lower legal risk), and only build custom forms if UX feedback demands it.
- Exact `application_fee_amount` calculation when the order has been partially refunded (Stripe rounding behavior on transfer reversal). Resolve when implementing dispute resolution.
- Whether to expose Stripe rail as default in the UI before any Stripe-eligible farmers exist (chicken-and-egg). Likely gated behind an env flag during initial rollout.
- Voucher-resale-rail decision when buyer and prior holder have mismatched eligibility (default to crypto when mismatched).

## High-Level Technical Design

> *This illustrates the intended approach and is directional guidance for review, not implementation specification. The implementing agent should treat it as context, not code to reproduce.*

### Rail dispatch

```
                  ┌──────────────────────┐
order-service ─► │  PaymentDriver iface │ ─► stripe-driver  ─► Stripe SDK
                  │  (rail-agnostic API) │ ─► crypto-driver  ─► solana/usdc.ts
                  └──────────────────────┘

PaymentDriver:
  prepareEscrowFunding({ order, payer })  → { client_payload, reservation_token }
  verifyEscrowFunded({ order, proof })    → { funded: bool, amount_received }
  releaseToSeller({ order, seller })      → { receipt_id }
  refundToBuyer({ order, buyer })         → { receipt_id }
```

`order-service` calls only the driver interface. Each driver maps these primitives onto its rail:
- **crypto driver:** `prepareEscrowFunding` builds an unsigned USDC transfer (existing `buildUsdcTransferForBuyer`); `verifyEscrowFunded` does on-chain verification; `releaseToSeller` calls `sendUsdcFromEscrow`; `refundToBuyer` does the same with a reversed direction.
- **stripe driver:** `prepareEscrowFunding` creates a PaymentIntent and returns its `client_secret`; `verifyEscrowFunded` checks `paymentIntent.status === 'succeeded'`; `releaseToSeller` creates a `Transfer` to the connected account; `refundToBuyer` creates a `Refund` (and reverses the transfer if one already exists).

### Order lifecycle (rail-agnostic)

```mermaid
sequenceDiagram
  participant Buyer
  participant API as Express API
  participant Driver as PaymentDriver
  participant DB as Postgres
  participant Webhook as Stripe Webhook (Stripe rail only)

  Buyer->>API: POST prepare-bid (rail: STRIPE)
  API->>Driver: prepareEscrowFunding(order, buyer)
  Driver-->>API: client_secret (Stripe) | tx (Crypto)
  API->>DB: INSERT payments (status=PENDING)
  API-->>Buyer: { client_secret | serializedTransaction }

  Buyer->>Driver: confirm payment (Stripe.js | wallet)

  alt Stripe rail
    Driver->>Webhook: payment_intent.succeeded
    Webhook->>DB: UPDATE payments SET status=SUCCEEDED, set escrow_funded_at on order
  else Crypto rail
    Buyer->>API: POST confirm-bid (txSignature)
    API->>Driver: verifyEscrowFunded
    API->>DB: set escrow_funded_at on order
  end

  Note over API,DB: ...time passes; delivery flow runs identically on both rails...

  Buyer->>API: POST escrow/confirm (or 1-day auto-release)
  API->>Driver: releaseToSeller(order, seller)
  Driver-->>API: receipt_id
  API->>DB: set funds_released_at
```

### Eligibility gate (UI-side decision tree)

| Buyer eligible for Stripe? | Seller eligible for Stripe? | UI default | Alternative shown? |
| --- | --- | --- | --- |
| Yes | Yes | Stripe | Crypto wallet button |
| Yes | No | Crypto | (Stripe explicitly hidden — seller can't be paid) |
| No  | Yes | Crypto | (Stripe hidden — buyer can't pay) |
| No  | No  | Crypto | Crypto only |

A BID order pre-funds escrow before any seller is matched, so for BID creation we look only at the buyer's eligibility. At fill time we re-check both sides (the bid creator and the filling seller, or vice versa). Mismatch on fill ⇒ rail forced to crypto.

## Implementation Units

- [x] **Unit 1: Schema and rail-agnostic data model**

**Goal:** Add the `payment_rail` field, the `payments` table for Stripe-specific lifecycle data, and the user-side fields for eligibility and Stripe Customer/Account linkage. Backfill existing orders with `payment_rail = 'CRYPTO'`.

**Requirements:** R1, R2, R8

**Dependencies:** None (foundation).

**Files:**
- Modify: `server/src/db/schema.sql` (orders.payment_rail, users.stripe_customer_id, users.stripe_account_id, users.stripe_seller_eligible, users.stripe_buyer_eligible)
- Create: `server/src/db/migrations/002_add_stripe_rail.sql`
- Modify: `shared/types.ts` (PaymentRail enum; User and Order field additions; new Payment type)
- Test: `server/src/db/__tests__/migration-002.test.ts`

**Approach:**
- `payment_rail TEXT NOT NULL DEFAULT 'CRYPTO' CHECK (payment_rail IN ('CRYPTO', 'STRIPE'))` on `orders`. Backfill explicit on existing rows so future readers see intent, not just default.
- New `payments` table: `(id, order_id, rail, kind ENUM('ESCROW_FUND','RELEASE','REFUND'), status ENUM('PENDING','SUCCEEDED','FAILED','CANCELLED'), external_id TEXT, amount_units BIGINT, currency TEXT, idempotency_key TEXT UNIQUE, error TEXT, created_at, updated_at)`. `external_id` is `payment_intent` / `transfer` / `refund` for Stripe and tx signature for crypto.
- Index on `(order_id, kind)` for fast lookups during dispute resolution.
- Index on `external_id` (UNIQUE WHERE NOT NULL) so webhook handlers can `SELECT FOR UPDATE` by Stripe ID.

**Patterns to follow:**
- `server/src/db/migrations/001_add_relist_source_order_id.sql` for migration shape.

**Test scenarios:**
- Happy path: migration runs cleanly on a fresh schema; all existing orders end with `payment_rail = 'CRYPTO'`.
- Edge case: migration is idempotent — re-running does not error or duplicate columns.
- Edge case: CHECK constraint rejects an order insert with `payment_rail = 'WIRE'`.
- Integration: an existing order with `escrow_funded_at` set and no payments-table row continues to work for `confirmReceipt` (legacy code path is not regressed).

**Verification:**
- `npm run db:push` succeeds on a database created from the previous schema version with sample data.
- `SELECT payment_rail, COUNT(*) FROM orders GROUP BY 1` returns only `CRYPTO` post-migration.

---

- [x] **Unit 2: PaymentDriver interface + crypto driver wrapper**

**Goal:** Extract a rail-agnostic interface so `order-service.ts` can be refactored once and serve both rails. The crypto driver is a thin wrapper around existing `solana/usdc.ts` calls.

**Requirements:** R8 (no crypto regression), R1, R3

**Dependencies:** Unit 1

**Files:**
- Create: `server/src/payments/driver.ts` (interface + factory)
- Create: `server/src/payments/crypto-driver.ts`
- Modify: `server/src/services/order-service.ts` (route through driver for: `prepareBidOrder`, `confirmBidOrder`, `initiateFillForPayment`, `confirmFillWithPayment`, `releaseFundsToSeller`, `cancelOrder`-refund path, `resolveDispute`)
- Test: `server/src/payments/__tests__/crypto-driver.test.ts`
- Test: `server/src/services/__tests__/order-service-rail-dispatch.test.ts`

**Execution note:** Characterization-first — capture current crypto-rail behavior in tests *before* refactoring `order-service.ts`. The current code is feature-complete and battle-tested; the refactor must preserve every observable outcome.

**Approach:**
- `PaymentDriver` interface mirrors the four primitives in the High-Level Technical Design.
- `getDriver(rail: PaymentRail): PaymentDriver` factory used everywhere in `order-service.ts`.
- The crypto driver's `verifyEscrowFunded` wraps `verifyUsdcTransfer`. Its `releaseToSeller` wraps `sendUsdcFromEscrow`. Its `refundToBuyer` wraps the same.
- All existing call sites pass `order.payment_rail` to `getDriver`.

**Patterns to follow:**
- Single-instance pattern from `server/src/solana/config.ts`.

**Test scenarios:**
- Happy path: crypto driver `prepareEscrowFunding` returns the same serialized transaction as the pre-refactor `buildUsdcTransferForBuyer` for an equivalent input.
- Happy path: `confirmBidOrder` end-to-end on the crypto rail produces an order in the same DB state as before the refactor.
- Edge case: `getDriver('STRIPE')` throws clearly if Stripe env is unconfigured (avoid silent fallback).
- Error path: a mocked verify failure on the crypto driver propagates the same error string as today.
- Integration: full BID → fill → deliver → release lifecycle on the crypto rail with the new driver-mediated code path matches the pre-refactor lifecycle (snapshot of order row at each step).

**Verification:**
- All existing crypto-rail manual smoke flows still pass on devnet.
- No code outside `server/src/payments/` and `server/src/solana/` references `solana/usdc.ts` directly.

---

- [ ] **Unit 3: Stripe SDK client, env config, and dependency**

**Goal:** Add the Stripe Node SDK, secure config plumbing, and a single `getStripeClient()` accessor. No business logic yet.

**Requirements:** R1, R2

**Dependencies:** None (parallel with Unit 1 if desired)

**Files:**
- Modify: `server/package.json` (add `stripe` dependency at latest stable)
- Create: `server/src/payments/stripe-config.ts`
- Modify: `.env.example` (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, `STRIPE_API_VERSION`)
- Test: `server/src/payments/__tests__/stripe-config.test.ts`

**Approach:**
- Mirror `solana/config.ts` shape: lazy-init cached client, throws clearly with config name when env missing.
- Pin `apiVersion` from env so production traffic doesn't auto-upgrade.

**Test scenarios:**
- Happy path: `getStripeClient()` returns a singleton.
- Error path: missing `STRIPE_SECRET_KEY` throws with the env var name in the message.
- Edge case: changing `STRIPE_API_VERSION` between calls does not change the cached client (must restart) — document this explicitly.

**Verification:**
- `npm install` and `npm run dev` boot succeeds with valid envs and fails fast with the right error when envs are missing.

---

- [ ] **Unit 4: Stripe driver — buyer-side (PaymentIntents)**

**Goal:** Implement the buyer-funding half of the `PaymentDriver`: create PaymentIntents for BID deposits and ASK fills, and reconcile success via webhooks.

**Requirements:** R1, R3, R7

**Dependencies:** Units 1, 2, 3, 5 (webhook route).

**Files:**
- Create: `server/src/payments/stripe-driver.ts`
- Modify: `server/src/services/order-service.ts` (`prepareBidOrder`, `initiateFillForPayment` accept rail; return `client_secret` on Stripe path)
- Modify: `server/src/routes/orders.ts` (`prepare-bid` and `initiate-fill` accept `rail` in body and return rail-appropriate payload)
- Test: `server/src/payments/__tests__/stripe-driver-buyer.test.ts`

**Approach:**
- `prepareEscrowFunding` for Stripe: `paymentIntents.create({ amount: total_amount_usd_cents, currency: 'usd', customer: stripe_customer_id, metadata: { order_id, kind: 'ESCROW_FUND', user_id }, idempotency_key: order_id + ':bid' })`. No `transfer_data` — funds stay on platform balance. Insert `payments` row with `status='PENDING'`.
- `verifyEscrowFunded` for Stripe: read `payments` row by `external_id` and return its `status`. Webhook is what flips it to `SUCCEEDED`.
- The reservation lifecycle (`pending_fill_by`, 5-minute window) still applies — Stripe reservation is released either by webhook success or by a `payment_intent.payment_failed` / expiry handler that runs in Unit 5.
- Lazily create-or-fetch the user's Stripe Customer at this call (`stripe_customer_id` cached on `users`).

**Patterns to follow:**
- Idempotency key derivation as documented in Key Technical Decisions.
- Existing reservation logic in `server/src/services/order-service.ts` `initiateFillForPayment`.

**Test scenarios:**
- Happy path: `prepareEscrowFunding` for a $100 order returns a `client_secret`, persists a PENDING payments row, and stamps `pending_fill_by`/`pending_fill_expires_at`.
- Happy path: idempotent — calling `prepareEscrowFunding` twice for the same order returns the same `payment_intent_id`.
- Edge case: a buyer with no `stripe_customer_id` triggers customer creation; subsequent calls reuse the same customer.
- Error path: a Stripe API error during `paymentIntents.create` does NOT consume the reservation (rolled back).
- Integration: the PENDING payments row created here is what Unit 5's webhook handler later flips to SUCCEEDED, which in turn writes `escrow_funded_at` on `orders`.

**Verification:**
- Test card `4242 4242 4242 4242` from Stripe.js fronts a BID and the webhook stamps `escrow_funded_at`.
- An order created with `rail=CRYPTO` is unaffected by all Stripe code paths.

---

- [ ] **Unit 5: Stripe webhook endpoint and event handlers**

**Goal:** Single signed webhook endpoint that mutates `payments` and `orders` based on Stripe events. This is the source of truth for all Stripe-rail state changes.

**Requirements:** R3, R7

**Dependencies:** Units 1, 3.

**Files:**
- Create: `server/src/routes/stripe-webhook.ts`
- Create: `server/src/payments/webhook-handlers.ts`
- Modify: `server/src/index.ts` (mount webhook BEFORE `express.json()` with `express.raw`)
- Test: `server/src/payments/__tests__/webhook-handlers.test.ts`

**Approach:**
- Verify signature with `stripe.webhooks.constructEvent(rawBody, sig, STRIPE_WEBHOOK_SECRET)`. Reject unsigned and stale events (Stripe handles tolerance window).
- Handlers (each idempotent against the `payments.status` and the corresponding `orders` timestamp):
  - `payment_intent.succeeded` → mark payment SUCCEEDED, stamp `orders.escrow_funded_at` (and for fills, complete the fill state-machine transition that `confirmFillWithPayment` did synchronously in the crypto path).
  - `payment_intent.payment_failed` → mark payment FAILED, clear reservation.
  - `payment_intent.canceled` → mark payment CANCELLED, clear reservation.
  - `charge.refunded` → mark refund payment SUCCEEDED, stamp `orders.refunded_at`.
  - `transfer.created` / `transfer.failed` → log; release payment status follows transfer outcome.
  - `account.updated` → update `stripe_seller_eligible` based on `payouts_enabled && charges_enabled` and capabilities active.
  - `charge.dispute.created` → set `orders.contested_at` if the order isn't already in contested state, and notify ops.
- Always respond 200 once the DB write commits, so Stripe stops retrying.

**Patterns to follow:**
- Existing `server/src/routes/orders.ts` route shape (`createX(io)` factory pattern) so we can emit `io.emit('order:filled', ...)` from webhook for live UI updates.

**Test scenarios:**
- Happy path: `payment_intent.succeeded` for an unfunded BID order stamps `escrow_funded_at` exactly once even when delivered twice.
- Happy path: a fill `payment_intent.succeeded` runs the same FILLED transition as `confirmFillWithPayment` (with reservation honored).
- Edge case: out-of-order delivery — `charge.refunded` arrives before the local `payments` row is upserted (race with API call); handler upserts the row and proceeds.
- Edge case: `account.updated` flipping `payouts_enabled` from true → false demotes `stripe_seller_eligible` so the user is no longer offered as default rail.
- Error path: invalid signature returns 400 with no DB write.
- Error path: handler exception returns 500 so Stripe retries (and DB write must be inside a transaction that rolls back on throw).
- Integration: a fill flow where webhook arrives 90 seconds after the client `confirm-fill-stripe` call still results in identical DB state to a synchronous flow.

**Verification:**
- Use Stripe CLI `stripe listen --forward-to localhost:3001/api/stripe/webhook` and trigger `stripe trigger payment_intent.succeeded` — the matching order moves to `escrow_funded_at` set.

---

- [ ] **Unit 6: Stripe driver — seller-side (Connect Custom onboarding + Transfers)**

**Goal:** Onboard farmers as Stripe Connect Custom accounts and implement `releaseToSeller` and `refundToBuyer` via Transfers and Refunds.

**Requirements:** R2, R3, R5

**Dependencies:** Units 1, 3, 5.

**Files:**
- Create: `server/src/routes/stripe-onboarding.ts`
- Modify: `server/src/payments/stripe-driver.ts` (add seller-side methods + `Transfer`/`Refund` calls)
- Modify: `server/src/services/user-service.ts` (`createConnectAccount`, `getOnboardingLink`, `refreshAccountStatus`)
- Create: `app/profile/stripe-payouts/page.tsx` (KYC entry/status UI)
- Create: `components/stripe/connect-onboarding.tsx`
- Test: `server/src/payments/__tests__/stripe-driver-seller.test.ts`

**Approach:**
- `accounts.create({ type: 'custom', country: <selected>, capabilities: { card_payments: { requested: true }, transfers: { requested: true } } })`.
- Store `stripe_account_id` on user. Use Stripe.js account-onboarding components (custom Connect) to collect KYC fields client-side; tokens flow to backend which calls `accounts.update`.
- `releaseToSeller`: `transfers.create({ amount: total_amount_usd_cents - platform_fee, currency: 'usd', destination: stripe_account_id, transfer_group: order_id, metadata: { order_id, kind: 'RELEASE' }, idempotency_key: order_id + ':release' })`. Platform fee retained.
- `refundToBuyer`: `refunds.create({ payment_intent, reason: 'requested_by_customer', idempotency_key: order_id + ':refund' })`. If a Transfer was already created (buyer confirmed receipt then disputed in arbitration), call `transfers.createReversal` first.
- Eligibility flips on the `account.updated` webhook (Unit 5) — UI surfaces "Set up payouts" until that webhook fires.

**Patterns to follow:**
- Existing settlement order: in `releaseFundsToSeller`, call driver before the DB write so a Stripe failure doesn't leave the DB believing funds released. (Same invariant as today's crypto rail.)

**Test scenarios:**
- Happy path: a farmer completes onboarding; webhook flips `stripe_seller_eligible` true; subsequent ASK orders default to Stripe.
- Happy path: `releaseToSeller` creates a Transfer with the platform fee retained, persists a SUCCEEDED payments row, and stamps `funds_released_at`.
- Edge case: a release is called before payouts are enabled — driver returns a clear error and `funds_released_at` is NOT set.
- Edge case: refund after partial release in a dispute creates a Transfer Reversal first, then a Refund.
- Error path: a Stripe network failure during release leaves `funds_released_at` unset and is retryable.
- Integration: `confirmReceipt` on the Stripe rail produces the same `funds_released_at`-stamped order shape as the crypto rail; `applyAutoRelease`'s setImmediate also works on Stripe.

**Verification:**
- A devnet-equivalent end-to-end Stripe-rail order (test mode account) results in a Transfer visible in the Stripe Dashboard and a Payout to the connected account's bank.

---

- [ ] **Unit 7: Order route surfaces — rail-aware request shapes**

**Goal:** Update existing order routes to accept and respect `payment_rail`, and add the matching client-side hooks.

**Requirements:** R1, R4

**Dependencies:** Units 2, 4, 6.

**Files:**
- Modify: `server/src/routes/orders.ts` (`prepare-bid`, `initiate-fill`, `confirm-bid`, `confirm-fill` accept `rail`; return rail-appropriate payload — `client_secret` for Stripe, `serializedTransaction` for crypto)
- Modify: `shared/validation.ts` (rail field on relevant request schemas)
- Create: `hooks/use-create-bid-with-stripe.ts`
- Create: `hooks/use-fill-with-stripe.ts`
- Modify: `lib/api-client.ts` (no shape change expected; verify)
- Test: `server/src/routes/__tests__/orders-rail.test.ts`

**Approach:**
- Request shape: `{ ...existing fields, rail?: 'CRYPTO' | 'STRIPE' }`. Default rail is server-selected based on eligibility if omitted.
- Response shape is a discriminated union: `{ rail: 'STRIPE', client_secret, payment_intent_id, ... }` or `{ rail: 'CRYPTO', serializedTransaction, escrowAddress, usdcMint, ... }`. Clients dispatch to the correct hook based on `rail`.
- Server validates that the requested rail is permitted for the (buyer, seller) pair and rejects otherwise with a clear error.

**Patterns to follow:**
- `hooks/use-create-bid-with-deposit.ts` for state management shape. The Stripe equivalent uses Stripe.js's `confirmCardPayment` (or PaymentElement) instead of `walletProvider.sendTransaction`.

**Test scenarios:**
- Happy path: BID with `rail=STRIPE` returns a `client_secret`; BID with `rail=CRYPTO` returns a `serializedTransaction`.
- Happy path: BID with rail omitted defaults to STRIPE when buyer is `stripe_buyer_eligible`, else CRYPTO.
- Edge case: ASK fill where buyer requests STRIPE but seller is not Stripe-eligible returns 400 with a clear error.
- Error path: malformed `rail` value (`'WIRE'`) returns 400 from validation.
- Integration: a full Stripe-rail BID submission via `useCreateBidWithStripe` produces an order whose subsequent fill, deliver, and release flows behave identically to the crypto-rail equivalent.

**Verification:**
- Round-trip Stripe BID creation in dev mode using Stripe test keys.

---

- [ ] **Unit 8: Order-form UI — rail picker with Stripe default**

**Goal:** Surface the rail choice inline in the order form. Default Stripe when both sides eligible; show the secondary rail as a small "Pay with [other]" link.

**Requirements:** R4

**Dependencies:** Unit 7.

**Files:**
- Modify: `components/order-book/order-form.tsx`
- Modify: `components/order-book/fill-confirm-modal.tsx`
- Create: `components/payments/rail-picker.tsx`
- Create: `components/payments/stripe-payment-element.tsx` (Stripe.js Payment Element wrapper)
- Modify: `app/funds/page.tsx` (label rail per row so users know which rail their money is on)
- Test: `components/__tests__/rail-picker.test.tsx`

**Approach:**
- `RailPicker` consumes `useUser()` (and order context for fill flows where the counterparty is known) to compute the eligibility table. Default rail = STRIPE iff both eligible.
- For BID creation we only know the buyer; show only the buyer-eligible rails.
- For ASK fills we know both — apply the full table.
- Stripe Payment Element renders inside the same modal, gated by `client_secret` from `useCreateBidWithStripe`/`useFillWithStripe`.

**Patterns to follow:**
- Existing modal/button affordances in `components/order-book/fill-confirm-modal.tsx` and `components/transact-button.tsx`.

**Test scenarios:**
- Happy path: dual-eligible buyer sees Stripe as default with a "Pay with crypto wallet" link below.
- Happy path: crypto-only buyer sees the existing crypto flow with no Stripe affordance.
- Edge case: counterparty's Stripe eligibility changes after form mount (rare; handled by re-fetching on submit).
- Integration: switching rails inside the form does not lose previously entered crop/quantity/date inputs.

**Verification:**
- Manual walkthrough on devnet/Stripe test mode covering all four eligibility quadrants.

---

- [ ] **Unit 9: Voucher resale on the Stripe rail**

**Goal:** Extend voucher purchase (`buyVoucher`) to support Stripe payment when both new buyer and prior holder are Stripe-eligible.

**Requirements:** R6

**Dependencies:** Units 4, 5, 6, 7.

**Files:**
- Modify: `server/src/services/order-service.ts` (`buyVoucher` accepts rail; add `prepareVoucherPurchase` / webhook completion)
- Modify: `server/src/routes/vouchers.ts`
- Modify: `app/profile/page.tsx` (voucher purchase UI)
- Create: `hooks/use-buy-voucher-with-stripe.ts`
- Test: `server/src/services/__tests__/voucher-purchase-rail.test.ts`

**Approach:**
- Same prepare → webhook-confirms pattern as ASK fills. Funds flow buyer → platform → prior holder, gated by webhook.
- Mismatch → force CRYPTO rail with an explanatory message in the UI.

**Patterns to follow:**
- The fill-flow rail dispatch from Unit 7.

**Test scenarios:**
- Happy path: dual-eligible voucher purchase on Stripe transfers ownership and pays the prior holder.
- Edge case: prior holder is Jamaica-only (crypto) → UI hides Stripe option, buyer pays in USDC.
- Integration: a voucher purchased on Stripe shows the right rail label in `app/funds/page.tsx`.

**Verification:**
- End-to-end test in Stripe test mode for a relisted voucher.

---

- [ ] **Unit 10: Operational tooling — admin payments view, dispute console, ops runbook**

**Goal:** Give the team the visibility needed to operate the Stripe rail safely. This is not optional — Stripe rails fail in ways that need human intervention (KYC stuck, dispute filed, payout returned).

**Requirements:** R5, R7

**Dependencies:** Units 4, 5, 6.

**Files:**
- Create: `app/admin/payments/page.tsx` (lists `payments` rows joined with orders, filterable by status)
- Create: `app/admin/disputes/page.tsx` (orders with `contested_at` set, with action buttons calling `resolveDispute`)
- Create: `docs/runbooks/stripe-payments.md` (manual transfer reversal, account onboarding stuck states, webhook backfill via Stripe CLI)
- Modify: `server/src/services/order-service.ts` (`resolveDispute` already exists; no change beyond rail dispatch from Unit 2)
- Test: `app/admin/__tests__/payments-page.test.tsx`

**Approach:**
- Auth gate via an `is_admin` flag on user (add to schema only if not present; otherwise reuse existing admin check — verify during implementation).
- All admin actions go through existing service methods; no Stripe SDK calls from the UI layer.

**Test scenarios:**
- Happy path: pending payment older than 1 hour is highlighted as "investigate."
- Happy path: dispute resolution from admin UI calls `resolveDispute('refund')` and the Stripe driver's `refundToBuyer`.
- Error path: admin attempts to release a non-existent payment — UI shows the service error verbatim.

**Verification:**
- Walk through an artificially-failed Stripe webhook scenario using Stripe CLI and confirm the admin UI surfaces it actionably.

---

- [ ] **Unit 11: Eligibility plumbing and rail metadata in profile**

**Goal:** Expose Stripe eligibility on the user profile and make sure server, client, and order forms read from a single source.

**Requirements:** R4

**Dependencies:** Units 1, 6.

**Files:**
- Modify: `server/src/services/user-service.ts` (computed `stripe_buyer_eligible`/`stripe_seller_eligible` accessors; refresh from `account.updated` webhook in Unit 5)
- Modify: `app/profile/page.tsx` (status pills: "Stripe payouts: ✅ active" / "⚠️ KYC needed" / "Not set up")
- Modify: `hooks/use-user.ts` (return new fields)
- Test: `server/src/services/__tests__/eligibility.test.ts`

**Approach:**
- Buyer eligibility starts true for any user with a working Reown email/social or wallet session (i.e., always true once authed) — the meaningful check is whether their card/payment method works at charge time. We do not pre-gate buyers.
- Seller eligibility is webhook-driven and reflects `payouts_enabled && charges_enabled`.

**Test scenarios:**
- Happy path: post-onboarding webhook flips seller eligibility true.
- Edge case: capability removed by Stripe (account flagged) flips it back to false; UI surfaces the change.
- Integration: order form re-renders with crypto default when seller eligibility flips false during a session.

**Verification:**
- Profile page accurately reflects Stripe Dashboard state for the same account.

---

- [ ] **Unit 12: End-to-end test harness and rollout flag**

**Goal:** Wire up an env-driven rollout flag (`ENABLE_STRIPE_RAIL=true|false`) and an end-to-end test harness covering all four eligibility quadrants in CI.

**Requirements:** R8

**Dependencies:** Units 4, 6, 7.

**Files:**
- Modify: `server/src/payments/stripe-config.ts` (read `ENABLE_STRIPE_RAIL`)
- Modify: `server/src/services/order-service.ts` (when flag false, server forces `rail=CRYPTO` regardless of request)
- Create: `server/src/__tests__/e2e-stripe-rail.test.ts` (integration tests using Stripe SDK mocks + real schema)
- Modify: `README.md` (Stripe-rail setup instructions section)

**Approach:**
- Flag defaults to `false` in production until the team is ready to flip it. UI can also read `NEXT_PUBLIC_ENABLE_STRIPE_RAIL` to hide the rail picker entirely.

**Test scenarios:**
- Happy path: with flag off, all order routes ignore `rail=STRIPE` and use crypto.
- Happy path: with flag on, full BID → fill → deliver → release → settle round-trip on Stripe rail succeeds.
- Edge case: flag flipped off mid-session does not break in-flight Stripe orders (their `payment_rail='STRIPE'` is preserved; settlement still uses Stripe driver).

**Verification:**
- CI green with both flag states.

## System-Wide Impact

- **Interaction graph:** New Stripe webhook endpoint becomes a write-path peer to the HTTP API. It mutates `orders.escrow_funded_at`, `orders.funds_released_at`, `orders.refunded_at`, `orders.contested_at`, `users.stripe_seller_eligible`, and `payments.status`. `socket.io` events are emitted from webhook handlers so the UI live-updates the same way it does after a synchronous wallet flow.
- **Error propagation:** Stripe driver methods return rich errors that route handlers translate into the existing `{ error: string }` JSON shape. Webhook handler errors must throw (so Stripe retries) — a 500 response is the correct behavior on transient failure.
- **State lifecycle risks:** Race between client `confirm-fill-stripe` and webhook `payment_intent.succeeded` — handled by making both idempotent and by treating the webhook as authoritative for `escrow_funded_at`. Race between `applyAutoRelease`'s `setImmediate` and a late webhook — handled by guarding `releaseFundsToSeller` on `funds_released_at IS NULL`.
- **API surface parity:** All eight existing order routes that touch payment must accept rail in their request and return rail in their response. The `Order` type adds `payment_rail`. Frontend hooks and `app/funds/page.tsx` need rail-aware labels.
- **Integration coverage:** A real PaymentIntent → real webhook → real DB write must be exercised in test mode before the rail goes live. Stripe CLI `stripe trigger` covers most events.
- **Unchanged invariants:** The order book, the matching logic, `total_amount_usdc` field semantics for crypto-rail orders, `delivery_attest` / `confirmReceipt` semantics, the 1-day auto-release, dispute flow, voucher data model, Reown auth, and `x-user-id` middleware all stay identical. The crypto driver wraps existing functions without changing them.

## Risks & Dependencies

| Risk | Likelihood | Impact | Mitigation |
| --- | --- | --- | --- |
| Stripe Connect Custom KYC UX is heavier than Express; farmer onboarding stalls | Medium | High | Use Stripe.js's hosted onboarding components inside our shell; track funnel drop-off; have ops manually unblock stuck accounts via Stripe Dashboard. |
| Webhook missed → `escrow_funded_at` never set → buyer charged with no order state change | Low | High | Idempotent reconciliation cron that pulls Stripe PaymentIntents in the last 24h and replays missed events; alert on PENDING `payments` rows older than 1 hour. |
| Long settlement window (weeks/months) means platform balance accrues; Stripe may flag the platform account | Low | Medium | Document the use case with Stripe pre-launch via support; monitor balance growth; consider reserve treatment. |
| Disputes (chargebacks) on already-released orders | Medium | High | `charge.dispute.created` webhook sets `contested_at` even after release; admin can call `resolveDispute('refund')` which uses `transfers.createReversal` then `refunds.create`. |
| Two-rail UI confusion ("which rail did I use?") | Medium | Low | Persist `payment_rail` and surface it as a label everywhere money appears, especially `app/funds/page.tsx`. |
| Refactoring `order-service.ts` introduces a regression in the crypto rail | Low | High | Characterization-first execution posture in Unit 2; full crypto-rail lifecycle integration test before ship. |
| Stripe API version drift breaks webhook payload shape | Low | Medium | Pin `STRIPE_API_VERSION` env; review changelog before bumping. |
| FX rate drift between order creation (JMD→USD) and charge means buyer pays a different USD than seller's quote intended | Low | Low | Lock `total_amount_usd_cents` at creation time, exactly as `total_amount_usdc` is locked today. Display the locked USD on the form. |

## Documentation / Operational Notes

- Update `README.md` with Stripe env setup and `stripe listen` instructions for local dev.
- New `docs/runbooks/stripe-payments.md` covering webhook backfill, manual transfer reversal, dispute escalation, KYC unblock, and rail-mismatch troubleshooting.
- Pre-launch: contact Stripe support to disclose the platform-balance settlement-window pattern (separate charges and transfers held for weeks at a time) — Stripe risk teams sometimes auto-flag accounts with this profile.
- Rollout: launch with `ENABLE_STRIPE_RAIL=false` in production. Enable for internal test users first, then a small farmer cohort with US bank accounts, then general availability.

## Sources & References

- Stripe Connect Custom: https://docs.stripe.com/connect/custom-accounts
- Separate charges and transfers: https://docs.stripe.com/connect/separate-charges-and-transfers
- Cross-border payouts country support (Jan 2026): https://docs.stripe.com/changelog/clover/2026-01-28/cross-border-payouts-new-countries
- Webhook signatures: https://docs.stripe.com/webhooks/signatures
- PaymentIntent lifecycle: https://docs.stripe.com/payments/paymentintents/lifecycle
- Reown AppKit Email & Socials: https://docs.reown.com/appkit/authentication/socials
- Related code: `server/src/services/order-service.ts`, `server/src/solana/usdc.ts`, `server/src/routes/orders.ts`, `hooks/use-create-bid-with-deposit.ts`, `hooks/use-fill-with-payment.ts`
