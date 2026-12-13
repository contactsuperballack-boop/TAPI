# Duffel Sprint 3 validation — 26 November 2026

## Local checks

- `npm run check:syntax`: 211 files checked, 0 failures.
- `npm run test:unit`: 349 passed, 0 failed, 0 skipped.
- Added tests for timestamped Duffel HMAC verification, raw-byte integrity, stale/replayed signatures, encrypted worker payload handling, live-mode event rejection and cancellation event resolution using fresh supplier state.

## Implemented surface

- `POST /webhooks/duffel` raw-body endpoint before `express.json()`.
- Encrypted and deduplicated `duffel_webhook_inbox`.
- Leased/retrying worker: `npm run duffel:webhooks -- --loop`.
- Migration 030.
- Consultant cancellation quote and explicit confirmation endpoints under `/v1/flights/bookings/:bookingId/`.

## Not verified here

- PostgreSQL migration 030 was not applied; no live database was attached.
- No Duffel test-mode webhook was created and no real event/ping was delivered.
- No real supplier cancellation quote or confirmation was performed.
- HTTPS deployment, secret manager configuration, worker supervision, PSP customer refund and supplier treasury reconciliation remain external/pending.

## Important safety boundary

Duffel cancellation quote confirmation may return funds to the supplier-side payment source or balance. TAPI does not initiate a customer refund from this flow. An ambiguous supplier response remains `reconciliation_required`; operators must inspect the supplier order before taking further action.
