# TAPI Sprint 7 — PostgreSQL and end-to-end acceptance

Date: 29 November 2026

## Scope of this slice

This Sprint 7 pass hardens the migration chain, adds PostgreSQL integration coverage for the pay-first checkout boundary, and adopts Gemini Free as the selected AI assistant provider. It does not claim that PostgreSQL or external providers were available in this workspace.

## Defect found and corrected

Migrations 015, 034 and 035 left two trip-item status CHECK constraints active at once:

- `ck_agent_trip_items_status` from migration 015 continued to reject `awaiting_payment` and `ticketing_pending`.
- `agent_trip_items_status_check` introduced/replaced by migrations 034/035 did not include `agent_requested` and `agent_working`, which are used by consultant fulfilment.

This meant that source-level checkout code could pass unit tests while the real database rejected the state transition. Migration 037 drops both overlapping constraints and creates one complete constraint that retains all supported states. Historical migrations 001–036 remain untouched.

## Concurrency hardening

`PrepaymentCheckouts.create` now repeats its idempotency lookup after acquiring the approval row lock. Two identical requests that race can no longer have the loser incorrectly receive `APPROVAL_EXPIRED` after the winner has created the checkout and moved the approval to `payment_pending`. The loser returns the already-created checkout.

## Added acceptance coverage

`tests/prepayment.db.test.js` runs in the existing CI Postgres integration job and covers:

- All supported trip-item states, including pay-first and consultant fulfilment states; unknown states rejected.
- Two concurrent identical checkout requests create exactly one checkout, booking, order and payment.
- Reusing a checkout idempotency key for a different item is rejected.
- An expired supplier offer rolls back without leaving booking/order/payment/checkout records and without consuming the approval.

`tests/unit/migrations.test.js` now guards the migration 037 constraint repair and the post-lock idempotency recheck.

## Validation actually run in this workspace

- `npm run ci`: PASS — syntax scan 232 files, zero failures; 400 unit tests passed.
- `node --test web/test/*.test.js`: PASS — 16 tests passed.
- Gemini adapter: scripted request, response, function-call round trip, timeout and error behavior tested; no live key used.
- `npm run build` in `web`: NOT RUN successfully — `esbuild` is not installed in this workspace.
- Root Jest integration suite: NOT RUN — Jest is not installed; `npm ci` timed out before installing dependencies.
- PostgreSQL migrations 001–037 and the new DB integration tests: NOT RUN — no PostgreSQL server/client or Docker runtime is available in this workspace.
- Root Jest: NOT RUN — Jest is not installed in the current workspace.
- Web production build: NOT RUN — `esbuild` is not installed.
- Live Gemini API, Paystack and Duffel sandbox acceptance: NOT RUN — no provider keys or external calls were used.

## Gemini provider decision

Google Gemini Developer API Free tier (`gemini-3.8-flash`) is the selected assistant model. The provider-neutral adapter uses function calling for flight search/proposal tools. The factory requires `GEMINI_FREE_TIER_DATA_USE_ACKNOWLEDGED=true`; Google states Free-tier content may be used to improve Google products. This is an operator acknowledgement only. Use synthetic data until customer-facing privacy notice, consent/legal basis and provider data-processing review are complete. Only home airport and selected travel preferences are included in the model profile context; the model has no booking, approval, payment, refund or cancellation tools. See `SPRINT7_GEMINI_ASSISTANT_ADOPTION_2026-11-29.md`.

## Required next acceptance run

Run the existing `.github/workflows/ci.yml` integration job or the equivalent local procedure against a disposable PostgreSQL 16 database. The new prepayment DB tests are picked up by `npm test` automatically. Then run the web install/build job to install `esbuild` and produce the production bundle.

After DB CI passes, rehearse Paystack test checkout, verify/webhook capture and refund webhook; then Duffel test-mode submission, ticketing-pending, confirmation, definitive failure, ambiguous timeout and reconciliation.

## Release gate

Keep `PAY_FIRST_SUPPLIERS=` empty. Do not enable Duffel live booking. Migration 037 is required for pay-first item states, but this source-level correction is not a substitute for a successful PostgreSQL migration and integration run.
