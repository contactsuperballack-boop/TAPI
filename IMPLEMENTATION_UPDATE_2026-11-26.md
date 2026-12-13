# TAPI implementation update — 26 November 2026

## Delivered in this update

- Added `DuffelClient` with Duffel v2 headers, token/environment validation, timeout, JSON parsing and safe error classification.
- Added Duffel flight-search mapping and normalisation, including supplier-currency preservation, one-way/return slices, segment and fare-condition details, expiry validation and bounded text handling.
- Added `DuffelFlightAdapter` with namespaced search refs and cursor pagination.
- Registered Duffel as an opt-in supplier. LetsFG MCP remains the default. Duffel live mode is blocked.
- Kept Duffel `bookable=false`; booking, offer validation, booking retrieval and cancellation intentionally return `NOT_SUPPORTED` until the test-mode booking sprint is complete.
- Added `.env.example` settings and setup documentation.
- Added `docs/FINAL_MVP_LAUNCH_SPRINT.md` as the consolidated work plan from test-mode supplier foundation through controlled pilot launch.

## Validation performed

- Syntax check: 204 JavaScript files checked, 0 syntax failures.
- Duffel-focused unit tests: 14 passed, 0 failed.
- No Duffel API calls, supplier bookings, PSP transactions or production changes were performed.

## Validation limitation

The full `npm ci` dependency installation could not complete because the environment could not resolve `registry.npmjs.org` (`EAI_AGAIN`). Therefore the full repository `npm run ci` suite was not run on this revision. The tests reported above use Node's built-in test runner and do not require the missing npm dependencies.

## Still required before launch

- Run Duffel test-mode search using a real server-side test token and capture sanitised response fixtures.
- Verify Duffel offer search completion/pagination semantics and target route coverage.
- Implement the booking lifecycle, webhook processing, customer PSP, FX approval binding, supplier ledger and float controls described in `docs/FINAL_MVP_LAUNCH_SPRINT.md`.
- Complete the deployed Haiku assistant smoke test and all operational/security gates.


## 26 November follow-up — Duffel Sprint 2 (test-mode booking)

Implemented the test-mode booking lifecycle behind `DUFFEL_TEST_BOOKING_ENABLED=true`: explicit offer revalidation before a booking row is created, immediate second revalidation before order submission, passenger ID and age matching, per-passenger email/E.164 phone, passport-document mapping, just-in-time decryption of saved passport numbers, instant Duffel Balance order creation, TAPI submission metadata/idempotency header, order polling and PNR/ticket evidence states. Added migration `029_traveler_passport_metadata.sql` for passport issuing country and expiry. Live mode, PSP, FX/treasury, cancellation and production booking remain disabled. See `docs/DUFFEL_PHASE1_IMPLEMENTATION.md`.


## Sprint 3 — supplier events and cancellation (code implementation)

- Added `/webhooks/duffel` raw-body signature verification and encrypted, deduplicated inbox persistence.
- Added migration 030, retryable webhook worker and `npm run duffel:webhooks`.
- Added safe event reconciliation, airline schedule-change support alerts and explicit two-step Duffel cancellation quote/confirmation endpoints.
- Cancellation confirmation is supplier-side only; TAPI customer PSP refunds remain unimplemented pending Sprint 4.
- Local validation: `npm run ci` passes 349 unit tests and 211 syntax checks. No real Duffel event, database migration or cancellation rehearsal has been performed.
- Follow-up hardening: cancellation-confirmed webhooks resolve the correct parent order ID, and an event arriving before TAPI persists the supplier order is retried instead of discarded.
