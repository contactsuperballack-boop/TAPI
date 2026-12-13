# Implementation update — Sprint 6 pay-first foundation

Implemented against `TAPI_MULTI_SUPPLIER_DISCOVERY_SPRINT5_2026-11-27.zip`.

### Changes
- Added migration 034; migration 033 is untouched.
- Added `src/domain/prepayment.js` with opt-in supplier gating, 20-minute bounded deadline, payment/booking outcome separation, expiry check, and exact NGN capture check.
- Added unit tests for those invariants.
- NGN-native approvals now bind their exact customer-approved amount in minor units. Foreign-currency approvals retain their existing exact FX quote binding.
- Added a Sprint 6 scope and rollout note.

### Explicitly not implemented in this slice
Checkout endpoint, atomic reservation transaction, Paystack capture outbox, prepaid supplier booking executor, refund worker, expiry sweep, UI states, DB-backed tests.

### Safety
`PAY_FIRST_SUPPLIERS` is empty by default. Do not enable Duffel pay-first or live Duffel booking based on this foundation-only delivery. The next slice must complete capture-to-book execution and recovery before the flag can be enabled.
