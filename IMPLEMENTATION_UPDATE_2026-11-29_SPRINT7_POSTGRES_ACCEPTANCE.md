# Implementation update — Sprint 7 PostgreSQL acceptance slice

## Delivered

- Added migration `037_trip_item_status_constraint_repair.sql` without modifying migrations 001–036.
- Replaced overlapping trip-item status CHECK constraints with one complete list that includes `awaiting_payment`, `ticketing_pending`, `agent_requested`, and `agent_working`.
- Fixed a checkout concurrency race by repeating the idempotency lookup after the approval row lock is acquired.
- Added PostgreSQL integration tests for accepted/rejected trip-item states, concurrent checkout idempotency, cross-item idempotency-key reuse and rollback on expired supplier offers.
- Added static migration and concurrency regression tests.
- Updated RUNBOOK.md and added the Sprint 7 acceptance note.

## Validation

- `npm run ci`: passed; syntax scan checked 230 files, 0 failures; 392 unit tests passed.
- `npm test` in `web`: 16 passed, 0 failed.

## Not run

- PostgreSQL migration and integration suite: no PostgreSQL server/client or Docker runtime available.
- Root Jest: Jest not installed; dependency installation timed out.
- Web production build: esbuild not installed.
- Paystack/Duffel external acceptance: not run.

## Safety

`PAY_FIRST_SUPPLIERS` remains empty. Duffel live booking remains locked. The new database integration tests must pass in PostgreSQL CI before any supplier is enabled for pay-first checkout.
