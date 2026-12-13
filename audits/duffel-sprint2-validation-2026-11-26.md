# Duffel Sprint 2 validation — 26 November 2026

## Automated evidence

- `node scripts/check-syntax.js`: 205 JavaScript files checked, 0 failures.
- `npm run ci`: completed successfully.
- Unit tests: 344 passed, 0 failed, 0 skipped.
- Focused Duffel tests cover token/environment validation, required v2 headers, request/response parsing, response-body transport failure, rate-limit and HTTP error classification, search mapping, child/infant ages, pagination, offer expiry, passenger IDs, age matching, E.164 contact, passport-required offers, pre-booking repricing, price/currency equality, test-mode order body, idempotency header, PNR/ticket evidence states and registry gating.
- Existing R01–R16 booking failure/recovery and agent safety tests also pass within the full suite.

## Not verified in this environment

- No Duffel test token was supplied; no real Duffel API request, search or order was made.
- No PostgreSQL database was attached; migration `029_traveler_passport_metadata.sql` was not applied to a live database.
- No browser/device UI rehearsal was run. The current flight search UI remains adult-only; API-level child/infant ages are supported.
- No PSP integration, customer payment, live Duffel Balance funding, live booking, cancellation or refund was performed.
- Duffel order and ticket evidence field shapes must still be checked against sanitised responses from the actual test account.

## Release assessment

**Code-level Sprint 2: implemented and automated tests pass.**

**MVP pilot readiness: not yet achieved.** External supplier verification, DB migration/application testing, UI rehearsal, PSP/FX/treasury, webhook/cancellation, operational and live-account gates remain open as listed in `docs/FINAL_MVP_LAUNCH_SPRINT.md`.
