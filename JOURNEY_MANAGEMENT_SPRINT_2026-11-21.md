# TAPI Booking Fulfilment & Journey Management — 21 November 2026

## Scope delivered

- Added a dedicated Journey tab to each trip, alongside Plan, Find, Assistant and Activity.
- Added traveller-facing booking progress for each trip item: offer saved, approved, supplier processing, confirmed.
- Added clear status-specific explanations for proposed, selected, approved, agent-requested, agent-working, booking, ticketing-pending, confirmed, action-required, reconciliation-required, failed and cancelled items.
- Added a recent updates section using the existing trip events endpoint, with a link to the complete Activity view and a manual refresh action.
- Added a booking-status refresh action for items with an existing TAPI booking ID.
- Displays the existing TAPI booking ID and supplier confirmation reference where the trip API already returns them.
- Explicitly tells travellers that ticket/voucher documents are not exposed by the current trip API; no fake download links or assumed documents are displayed.
- Corrected a backend state mapping gap: the underlying booking state `ticketing_pending` was previously falling through to `reconciliation_required` when mirrored into a trip item. It now maps to a distinct trip-item state and remains an in-progress trip state. This preserves the key distinction between a held reservation/PNR and an issued ticket.
- Updated the booking item status label and the Plan tab's status refresh affordance to include ticketing pending.

## Safety / architecture retained

- A booking request is not displayed as confirmed.
- `ticketing_pending` is not displayed as a ticketed or confirmed flight.
- A confirmed booking still requires the backend's supplier evidence reference guard.
- Ambiguous supplier outcomes remain under review; the interface warns users not to submit another booking.
- The journey UI uses existing trip and event API responses. It does not make supplier calls itself or create new booking, payment, cancellation or refund actions.
- No traveller passport values or other sensitive profile fields are displayed.

## Verification

- `npm run ci`: backend syntax checked 150 files with 0 failures; backend unit tests 216 passed, 0 failed.
- `cd web && npm test`: frontend tests 12 passed, 0 failed.
- TypeScript JSX parser: 15 JSX files parsed, 0 diagnostics.
- New regression coverage asserts `ticketing_pending` maps to a distinct trip item state and keeps the trip in booking progress; frontend helper tests cover journey labels and progress semantics.

## Limitations / not verified

- The current trip GET response does not expose ticket PDFs, e-tickets, hotel vouchers, checkout URLs, ticket numbers or structured supplier document metadata. The Journey tab explicitly reports this limitation instead of inventing attachments. A later integration sprint must define a tenant-safe document API and verify supplier delivery contracts before displaying documents.
- The current event feed is the existing `agent_trip_events` stream; not every low-level booking poll transition is necessarily represented as an individual trip event. Current item status remains the authoritative live summary available through the trip endpoint.
- No standalone new notification delivery workflow was added; existing booking and fulfilment notifications remain as-is.
- Production frontend bundle was not built; the isolated source package does not have the `esbuild` dependency installed. Browser E2E, PostgreSQL integration and supplier sandbox tests were not run.
- No database migration, production deployment, live supplier call, booking, payment, cancellation or refund was performed.
