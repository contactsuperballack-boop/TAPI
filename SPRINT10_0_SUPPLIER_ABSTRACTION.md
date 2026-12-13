# Sprint 10.0 — Supplier abstraction, durable polling, Tiqwa readiness

## What changed (files)
- `src/services/flightSupplier.interface.js` — `capabilities`, optional `answer/stop`, `assertFlightSupplier()` contract check.
- `src/domain/liveBookingState.js` — pure decision rules (evidence-based confirmation).
- `src/services/bookingSync.js` — shared sync used by GET route, poller, reconcile; `classifyBookResult`.
- `src/scripts/pollBookings.js` — durable poller (`npm run poll:bookings`).
- `src/routes/flights.routes.js`, `src/scripts/reconcile.js`, `src/repositories/index.js`, `src/services/supplierRegistry.js`, `src/services/adapters/letsfgAdapter.js`.
- `src/services/adapters/tiqwaAdapter.js` — **scaffold, every method throws**.
- `src/db/migrations/018_supplier_agnostic_polling.sql`; `ticketing_pending` state; `Errors.NotSupported`.
- Tests: `tests/unit/supplierAbstraction.test.js` (20 tests) and `tests/unit/crashRecovery.test.js` (14 tests). Docs: `audits/sprint10-0-gap-matrix.md`, RUNBOOK, GO_LIVE_CHECKLIST, OpenAPI, `.env.example`.

## Adding a supplier (e.g. Tiqwa) — the checklist
1. Implement `FlightSupplier`; declare `capabilities` truthfully.
2. `getBooking()` returns normalised `state` (`in_progress | ticketing_pending | confirmed | failed | needs_attention`) and `pnr` only when real evidence exists.
3. Register in `supplierRegistry.js` behind an env flag; `assertFlightSupplier` runs automatically.
4. Add the adapter to the contract test; add normaliser tests.
5. No route or worker changes should be needed. If they are, the abstraction leaked: fix that first.

## Tiqwa: what is and is not done
Done: a slot in the architecture (`tiqwa` code, `reserveThenTicket` capability, `ticketing_pending` state, poller-ready).
Not done / unverified: every Tiqwa API detail (endpoints, auth, ticketing time limit, document schema, settlement terms). Those came from an unverified assessment. Next: commercial agreement, sandbox credentials, then implement one method at a time.

## Run it
```
npm ci && npm run migrate        # disposable Postgres only
npm run test:unit                # 120 tests, no DB needed
TEST_DATABASE_URL=... npm test   # DB-backed suites (drops the public schema!)
npm run poll:bookings -- --once
```

## Crash-window design (Sprint 10.4)
Problem: the supplier accepts a booking, TAPI crashes before saving the supplier's id. Previously that booking was invisible to every worker.

1. **Intent before the call.** `Bookings.beginSubmission()` moves `created → pending` and stores `submission_key = tapi-bk-<bookingId>` and `submission_started_at` in one transaction. That key — not the client's header — is what the supplier receives.
2. **Atomic acceptance.** `Bookings.recordSupplierAcceptance()` stores the supplier booking id and moves to `processing` in one transaction (was two statements).
3. **Recovery.** The poller first looks for `pending` bookings with no supplier id older than `SUBMISSION_ORPHAN_AFTER_MINUTES` (default 3). `recoverOrphan()`:
   - supplier has an authoritative `lookupByKey` and finds it → attach id, continue as `processing`;
   - authoritative lookup finds nothing → `failed` (safe to retry with a new key);
   - lookup errors → no change, retried later;
   - no lookup capability (**LetsFG today**) → `reconciliation_required` with the key in the transition metadata for a human.
   - **Recovery never calls `book()` again.** Passenger data is not retained for replay and a duplicate ticket is worse than a delay.
4. **Outbox.** Notable transitions (`confirmed`, `failed`, `reconciliation_required`, `ticketing_pending`, …) insert a `booking_outbox` row in the same transaction. `npm run outbox:dispatch` delivers at-least-once with backoff and dead-letters after `OUTBOX_MAX_ATTEMPTS`.

Known limits: hotels and buses still use the old pending transition; handlers are audit-only; nothing here has run against Postgres.

## CI and containers (Sprint 10.5)
- `.github/workflows/ci.yml`: `unit` (syntax + 139 unit tests, Node 20/22, informational `npm audit`), `integration` (Postgres 16: migrate from zero, migrate again must apply nothing, full Jest incl. `tests/crashRecovery.db.test.js`), `web` (build + tests). PR-triggered jobs use no secrets.
- `.github/workflows/sandbox-smoke.yml`: manual run of the LetsFG sandbox smoke script; needs the `LETSFG_API_KEY` repository secret. Pick a scenario (`needs_attention`, `seller_failed`, ...) to exercise failure paths.
- `Dockerfile` (one image; API, poller, outbox dispatcher and migrate differ only by command) and `docker-compose.yml` for local development. Not a production deployment.
- `npm run check:syntax`, `npm run ci` (syntax + unit) for a local pre-push check.
- Honest status: none of this has executed. Expect the first CI run to be red somewhere; that is the point of having it.

## Money: ledger, FX and settlement (Sprint 10.6)
**Principle:** booking outcomes decide money movement, in one place (`settlementService`), driven by the outbox and re-driven by a sweep. Nothing else captures, voids or refunds.

- `domain/money.js` — integer minor units, exact parsing, largest-remainder allocation (always sums to the total).
- `domain/fx.js` + `fxService.js` + `fxProvider.interface.js` — locked-rate quotes with buffer and TTL, rounded up, single-use. `StaticFxProvider` is dev-only and throws in production.
- `domain/settlement.js` — pure decision table (see gap matrix). `settlementExecutor.js` — request-then-complete with idempotency keys; a definitive provider error is recorded and escalated, an unknown outcome ("in doubt") is retried with the same key.
- Migration 020: `ledger_entries` (append-only trigger), `fx_quotes`, payment counters and statuses. `npm run settle:sweep` (lock 875309004).
- Payment providers declare `capabilities` (`authorizeCapture`, `partialCapture`, `partialRefund`, `void`). Settlement adapts: held funds are captured/voided; immediately-charged funds are refunded.

**Decisions I need from you (the code assumes the conservative answer):**
1. Is an *authorised* payment enough to start fulfilment ("order paid")? Currently no.
2. Allocation of fees on partial failure: currently proportional to supplier price (a failed booking returns its share of markup and fees). Confirm or change.
3. Buffer percentage, FX source, rate staleness limit (defaults: `FX_BUFFER_BPS=100`, 10 min quote life, 5 min max rate age).
4. Who owns a `capture_failed` payment, and the customer-facing policy when a confirmed booking cannot be paid for.

**Not done:** FX quotes are not yet consumed by order creation; approvals are not bound to a quote; supplier-side ledger entries; no real payment provider.

## Failure scenarios (Sprint 10.7)
`services/flightBookingExecutor.js` now holds the booking flow (the route is a thin wrapper). Ordering: reject anything side-effect-free first; idempotent insert; submission intent saved before the supplier call; fail-safe failure classification; atomic acceptance. One live booking per offer is enforced in code and by `uniq_live_booking_per_offer` (migration 021). Full traceability and the honest evidence level per scenario: `audits/sprint10-r01-r16-qualification.md`.
