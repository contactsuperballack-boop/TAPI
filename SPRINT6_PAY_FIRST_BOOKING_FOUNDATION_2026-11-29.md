# Sprint 6 — Pay-first booking foundation

Date: 29 November 2026

## Scope delivered in this slice

This is the first implementation slice of the approved pay-first design. It is deliberately **not an activation of automated Duffel live booking**.

- Preserved migration `033_multi_supplier_discovery.sql`; introduced `034_pay_first_booking.sql`.
- Added durable schema for prepayment checkout tracking, payment deadline, payment linkage, and supplier prepayment marker.
- Added approval states `payment_pending`, `paid`, and `unpaid_expired`, plus trip item state `awaiting_payment`.
- Added opt-in supplier configuration helpers. `PAY_FIRST_SUPPLIERS` is empty by default; Duffel is not automatically switched to prepayment.
- Added bounded checkout window configuration (default 20 minutes; accepted range 5–60 minutes).
- Added pure helpers to classify captured-payment vs booking outcomes, enforce exact NGN minor-unit equality, and detect unpaid checkout expiry.
- NGN-native trip approvals now persist the exact approved NGN total in minor units, matching the existing foreign-currency FX approval binding. This is groundwork for exact prepayment amount verification.

## Safety boundary

No checkout endpoint, capture-to-book worker, unpaid-expiry worker, or automatic refund orchestration is enabled by this slice. Do not set `PAY_FIRST_SUPPLIERS` yet. Existing Duffel booking remains locked to test mode, and the current approve → book → pay flow remains unchanged until the complete worker-backed flow is delivered and tested.

## Configuration reserved for the completed flow

```env
# Keep empty until Sprint 6 end-to-end acceptance is complete.
PAY_FIRST_SUPPLIERS=
PAY_FIRST_WINDOW_MINUTES=20
```

## Remaining implementation slices

1. Atomic checkout reservation + order + payment creation and Paystack initialization recovery.
2. Verified capture transaction that emits `booking.payment_captured` in the same transaction.
3. Durable booking worker that consumes paid approvals, revalidates price/availability, resumes the reserved booking, and never double-submits.
4. Refund path for definitive failure; hold + attention case for ambiguous supplier outcome.
5. Unpaid-expiry and verify-by-reference recovery workers.
6. UI payment states and countdown.
7. PostgreSQL migration/DB tests and Paystack + Duffel sandbox rehearsal.

## Validation status

See the implementation update accompanying this slice. PostgreSQL migration execution and live PSP/supplier tests are not claimed here.

## Follow-on implementation: atomic checkout and capture handoff (29 Nov 2026)

The next slice is recorded in `IMPLEMENTATION_UPDATE_2026-11-29_SPRINT6_CHECKOUT_SLICE.md`. It adds the checkout endpoint and transactional reservation/order/payment creation, plus the capture-to-outbox handoff. The automatic prepaid booking executor, expiry/recovery/refund workers and UI remain outstanding. `PAY_FIRST_SUPPLIERS` must remain empty until those slices pass acceptance.

## Follow-on implementation: prepaid booking executor (29 Nov 2026)

`IMPLEMENTATION_UPDATE_2026-11-29_SPRINT6_PREPAID_BOOKING_EXECUTOR.md` records the executor slice. The outbox now submits a Duffel test-mode order only after verified Paystack capture, revalidates the offer against the customer's approved ceiling, uses one stable supplier idempotency key, and keeps asynchronous supplier acceptance distinct from ticket confirmation. Definitive failures enter the existing refund settlement path; ambiguous outcomes go to human reconciliation. Migration 035 adds the trip-item `ticketing_pending` state omitted by 034. Paystack asynchronous refund completion is now webhook-driven.

The customer trip UI now routes configured pay-first suppliers to Paystack and displays payment, booking-submitted, ticketing, refund and reconciliation states. Still outstanding: browser/device acceptance, supplier cancellation integration, PostgreSQL/DB acceptance and real Paystack/Duffel test-mode rehearsals. Keep `PAY_FIRST_SUPPLIERS=` empty.


## Follow-on implementation: Paystack recovery and unpaid expiry (29 Nov 2026)

The executor slice now includes `src/services/prepaymentRecovery.js` and `src/scripts/recoverPrepayments.js`, with migration 036 recording provider verification source/timestamp. Run `npm run prepayment:recover -- --once` for one pass or run the worker continuously under the process supervisor. Successful Paystack verification creates the same durable capture/outbox event as a signed webhook; verified failed/abandoned checkouts are closed; a missing provider reference after the deadline is sent to human reconciliation because TAPI cannot prove that initialization did not succeed.
