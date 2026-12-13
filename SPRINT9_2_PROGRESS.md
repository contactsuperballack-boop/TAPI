# TAPI — Sprint 9.2: LetsFG Sandbox Booking Lifecycle

## Scope delivered in this code slice

- Implemented Developer API flight booking against the environment-aware `/flights/book` endpoint.
- Passes the original supplier `search_id`, selected `offer_id`, TAPI idempotency key, contact email, passenger fields, and optional seat preference.
- Sandbox scenario controls: `success`, `price_change`, `extra`, `seller_failed`, `needs_attention`, `payment_declined`, `payment_method_required`, and `temporarily_unavailable`.
- Sandbox speed controls: `fast` and `realistic`.
- Persists the asynchronous LetsFG `booking_id` as the supplier reference and maps the accepted booking to TAPI `processing`; it does not mark a 202 response as confirmed.
- Polls the supplier booking and exposes question, amount, currency, terminal state, failure information and sandbox indicator.
- Adds answer and stop endpoints for open supplier booking questions and stop requests.
- Maps completed + PNR to confirmed, failed to failed, and needs_attention to reconciliation_required. Human/manual outcomes are never represented as confirmed.
- Maps supplier 4xx refusals to definitive rejection; 5xx/timeouts remain ambiguous and fail into reconciliation.
- Adds unit tests for request mapping, booking, polling, answering and stop endpoints.

## API additions

- `POST /v1/flights/bookings/:bookingId/answer`
  - Body: `{ "round": 1, "confirm": true }`, `{ "round": 1, "skip": true }`, or `{ "round": 1, "seats": [{ "passenger": 0, "designator": "12C" }] }`.
- `POST /v1/flights/bookings/:bookingId/stop`
  - Requests supplier stop; continue polling for final state.
- `GET /v1/flights/bookings/:bookingId`
  - Polls LetsFG while TAPI booking is pending, processing or reconciliation_required.
  - Returns supplier question and status metadata for the client.

## Verification

- 100/100 backend Node unit tests passed in the local runtime.
- JavaScript syntax checks passed for modified adapter, client, route and schema files.
- Tests are adapter-level mocked contract tests. No live LetsFG sandbox request has yet been executed.
- PostgreSQL integration, migrations on the target database, UI integration, passenger profile persistence, and live end-to-end sandbox booking remain to be verified.

## Safety and limitations

- Keep `LETSFG_ENVIRONMENT=sandbox`.
- Use only synthetic passenger information in sandbox tests. Do not put real passport data in test fixtures.
- Hotel calls remain blocked while the environment is sandbox because the hotel API is live and does not have a documented sandbox equivalent.
- Do not enable production bookings until the full sandbox scenarios, database integration, customer approval UX, and payment/settlement ownership have been reviewed.
