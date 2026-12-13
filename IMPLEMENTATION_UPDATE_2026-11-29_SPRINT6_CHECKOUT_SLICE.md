# TAPI Sprint 6 — atomic pay-first checkout slice

Date: 29 November 2026

## Delivered

- Added `POST /v1/trips/:tripId/items/:itemId/checkout` behind the existing trip authentication, tenant, access and idempotency controls.
- Checkout is supplier-opt-in through `PAY_FIRST_SUPPLIERS`; the setting remains empty by default.
- Requires an active approval, matching trip item/offer, a current offer expiry, an approved supplier price within the stored tolerance, a traveller profile complete for the vertical, and an exact approved NGN customer total.
- Added `PrepaymentCheckouts.create`: in one PostgreSQL transaction it locks the approval/item/offer, reserves the offer by inserting a `created` booking, creates the NGN order and Paystack payment, writes the checkout envelope, links the booking/payment/approval/item, and moves the trip item to `awaiting_payment`.
- Paystack initialization runs only after the DB transaction commits. The provider reference is stable per approval; retries reuse the same payment and reference. Ambiguous provider initialization returns 202 and a reconciliation reference rather than creating a second payment.
- Added a hard `PAYMENT_REQUIRED` guard to the legacy trip `/book` route for configured prepayment suppliers.
- Verified Paystack capture now updates the checkout and approval states and inserts `booking.payment_captured` into `booking_outbox` in the same transaction as payment capture, order-paid and ledger-capture writes.
- Until the prepaid booking executor is implemented, the outbox handler creates a human attention case and audit event. It intentionally does not run ordinary settlement against the reserved booking and does not claim the booking is confirmed.
- Added the frontend API method and OpenAPI contract. Full customer UI is a subsequent slice.

## Validation executed

- `npm run check:syntax`: 224 files, zero syntax failures.
- `npm run test:unit`: 376 passed, zero failed.
- `npm test --prefix web`: 16 passed, zero failed.

## Not executed / limitations

- No PostgreSQL server was attached: migration 034 and the new checkout SQL were not run against a database; transaction/race/unique-index behaviour still requires DB integration tests.
- No Express HTTP integration test was run against a real server.
- No Paystack test transaction or webhook was executed.
- Web production build was attempted but could not run because `esbuild` is not installed in the web workspace.
- The automatic prepaid booking executor, supplier offer revalidation after capture, automatic refund on definitive booking failure, verify-by-reference recovery, unpaid expiry sweep and customer checkout UI are not yet implemented.
- Captured prepayments are safely routed to the human attention queue until that executor exists. This is an intentional safety bridge, not an automatic booking flow.

## Rollout safety

Do not set `PAY_FIRST_SUPPLIERS=duffel` or any other supplier yet. Keep it empty. Duffel live booking remains locked. This checkout slice is not production-ready until the executor, refund/recovery workers, PostgreSQL acceptance suite and end-to-end Paystack/Duffel test rehearsal pass.
