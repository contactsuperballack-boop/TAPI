# TAPI Sprint 6 — prepaid booking executor slice

Date: 29 November 2026

## Delivered

- Added `src/services/prepaymentBookingExecutor.js` and connected `booking.payment_captured` in the outbox dispatcher to it.
- The worker loads the booking, checkout, approval, trip item, offer and payment together; row-locks the transaction; and refuses supplier submission unless the payment is Paystack-captured, provider-verified (signed webhook or server-side verify-by-reference), NGN-denominated and exactly equal to the checkout and approval amount.
- It verifies the approval/payment/booking/trip-item linkage and supports only flight bookings in this slice.
- The worker uses a stable supplier idempotency key (`tapi-prepaid-<booking UUID>`). A restart after a process crash reuses the same key rather than creating a fresh supplier request.
- The current release gate is deliberately restricted to Duffel test mode with `bookable=true` and asynchronous booking capability. Any other supplier or non-test configuration is routed to human attention; it is not silently enabled.
- Before booking, the worker revalidates the live supplier offer and enforces the exact approved supplier currency and approved-price ceiling (including the approval's explicit tolerance).
- It loads traveller identity data server-side, decrypts passport information only for supplier fulfilment, and never sends it through the AI layer.
- A successful supplier response is persisted as the supplier's own order ID and moves the booking to `processing`; this does not mark it confirmed or ticketed. The existing booking poller remains responsible for later supplier status and PNR/ticket evidence.
- Definitive supplier refusal or post-payment offer invalidation transitions the booking to `failed`, which triggers the existing settlement path to refund the customer.
- Added Paystack verify-by-reference recovery and unpaid checkout expiry (`src/services/prepaymentRecovery.js`, `src/scripts/recoverPrepayments.js`). Verified successful transactions are captured and queued even if the webhook was lost; verified failed/abandoned checkouts expire safely; missing references or unknown outcomes after the deadline are held for human reconciliation because TAPI cannot prove whether Paystack accepted an initialization whose response was lost.
- Added migration `036_paystack_verification_recovery.sql` to persist provider verification timestamp and source, distinguishing server-side verification from webhook verification. Added `npm run prepayment:recover` for the recovery worker.
- Ambiguous supplier outcomes transition to `reconciliation_required`; the customer payment is held and an operations case is opened.
- Prepayment checkout status now follows booking progress, including `booking_submitted`, `ticketing_pending`, `confirmed`, `refund_pending`, `refunded` and reconciliation states. The trip API exposes the private checkout URL and payment deadline with `Cache-Control: private, no-store`; the customer UI now routes configured suppliers through Paystack first and displays payment/booking/refund states.
- Added migration `035_pay_first_booking_acceptance.sql` to include `ticketing_pending` in the trip-item status constraint. Migration 033 and 034 remain unchanged.
- Hardened the Paystack settlement path: `POST /refund` acceptance is no longer treated as proof of refund completion. The deterministic refund reference is persisted before provider I/O, asynchronous responses remain in doubt, and only the signed `refund.processed` webhook finalizes the refund. Failed refund webhooks create a settlement attention case.

## Validation executed

- `npm run check:syntax`: 229 JavaScript files, zero syntax failures.
- `npm run test:unit`: 390 passed, zero failed.
- `npm test --prefix web`: 16 passed, zero failed.
- Global TypeScript parser: 18 JSX files, zero parse errors.
- Added focused executor tests for approved-price ceiling, stable idempotency key, ambiguous supplier timeout, test-mode supplier gate and validation outage. Added recovery tests for successful verification, amount mismatch, expiry, missing references and transient provider outages.
- Added a settlement test proving a Paystack refund remains pending until webhook confirmation.

## Not executed / limitations

- PostgreSQL is not attached in this workspace. Migrations 035 and 036, the row-locking claim/recovery queries, and acceptance/transaction/race behaviour have not been run against PostgreSQL.
- No Paystack transaction, refund or webhook was executed against Paystack test mode.
- No Duffel test-mode order was submitted. The executor is unit-tested with injected supplier behaviour only.
- No browser/device UI acceptance was performed. JSX parsing passed, but the web production build was not performed because `esbuild` is unavailable in this workspace.
- Customer-facing payment status and continue-checkout UI are implemented at source level; browser/device acceptance and richer countdown/polling behaviour remain outstanding.
- Supplier cancellation quote/confirm remains unconnected to customer cancellation/refund operations.

## Release safety

Keep `PAY_FIRST_SUPPLIERS=` empty until PostgreSQL migration/DB acceptance, Paystack test checkout + webhook, Duffel test order, ticketing-pending and confirmed polling, definitive failure/refund, ambiguous outcome and refund webhook drills all pass. Duffel live booking remains locked. This slice is not a live-booking release.
