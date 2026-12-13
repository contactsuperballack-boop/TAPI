# Duffel Sprint 3 — supplier events and cancellation

## Implemented

- `POST /webhooks/duffel` is mounted before the global JSON parser and receives exact raw bytes.
- `X-Duffel-Signature` verification follows Duffel's timestamped HMAC-SHA256 format: `t=<unix>,v1=<hex>`, signing `<timestamp>.<raw body>`, constant-time comparison and a five-minute replay window.
- Verified events are encrypted at rest and inserted into `duffel_webhook_inbox`, uniquely keyed by Duffel event ID. Duplicate deliveries return HTTP 200 without adding another row.
- `npm run duffel:webhooks` processes the durable inbox with row leases, `SKIP LOCKED`, retry backoff and a dead-letter threshold. It ignores live-mode events while TAPI live booking remains locked.
- Order-created/changed events trigger a fresh supplier read and use the existing booking state synchroniser. Order-creation failures are only applied to nonterminal in-flight bookings. Airline schedule changes are recorded for support review; they do not silently alter the itinerary. Supplier payment events never move TAPI customer-payment state.
- Duffel cancellation now follows the supplier's two-step flow: create a quote, persist the exact amount/currency/recipient/expiry, then require a separate explicit confirmation request. The order must expose `cancel` in `available_actions`.
- Ambiguous confirmation outcomes are moved to `reconciliation_required`; the system does not retry blindly or claim a cancellation. A later signed cancellation-confirmed event can resolve the state after a fresh supplier-order read.

## API

- `POST /v1/flights/bookings/:bookingId/cancellation-preview`
- `POST /v1/flights/bookings/:bookingId/cancellation-preview/:quoteId/confirm`

Both require agency authentication. The confirm route also requires an idempotency key. Only confirmed Duffel flight bookings can be previewed. The second route is the explicit operator confirmation step.

## Required configuration and operation

1. Create a Duffel test-mode webhook endpoint in the Duffel dashboard or API, subscribing to `order.created`, `order.creation_failed`, `air.order.changed`, `order.airline_initiated_change_detected`, `order_cancellation.created`, `order_cancellation.confirmed`, and the `air.payment.*` events.
2. Store the one-time webhook signing secret in `DUFFEL_WEBHOOK_SECRET`. Keep test and live secrets separate; live mode remains disabled in TAPI.
3. Apply migration 030: `npm run migrate`.
4. Run the worker continuously: `npm run duffel:webhooks -- --loop` (or schedule one-shot batches).
5. Expose `/webhooks/duffel` only over HTTPS in the deployed environment.

## Safety boundary

Duffel's cancellation confirmation returns funds to the supplier-side payment source/balance according to the quote. This implementation does **not** issue a customer PSP refund and does not mark a TAPI payment refunded. Customer refund execution and supplier treasury reconciliation remain Sprint 4 work. Voluntary ticket changes remain out of pilot. An order without the `cancel` available action must go to supplier/support handling.

## Validation status

Unit tests and syntax checks run locally. No real Duffel webhook delivery, database migration, test order cancellation, supplier dashboard configuration, or deployed HTTPS endpoint has been exercised in this environment. Treat Sprint 3 as code-implemented pending those external rehearsals.
