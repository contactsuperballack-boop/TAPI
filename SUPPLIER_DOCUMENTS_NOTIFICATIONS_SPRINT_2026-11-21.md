# TAPI Supplier Documents & Notifications Sprint — 21 November 2026

## Scope delivered

### Private supplier-document workflow

- Added migration `022_trip_documents.sql` and the `agent_trip_documents` table.
- Added authenticated trip-scoped document listing and download endpoints:
  - `GET /v1/trips/:tripId/documents`
  - `GET /v1/trips/:tripId/documents/:documentId/download`
- Added an agency-staff-only PDF upload endpoint:
  - `POST /v1/trips/:tripId/items/:itemId/documents`
- Staff can attach a supplier-portal PDF only after the associated trip item is `confirmed` and has a supplier confirmation reference.
- Supported document types: flight ticket, hotel voucher, itinerary, receipt and other.
- Enforced PDF content type, PDF signature, safe file name, a 5 MiB size limit, SHA-256 digest and duplicate-content rejection per trip item.
- Public metadata never includes the binary file. Download responses use authenticated trip access, `private, no-store`, attachment disposition and `nosniff`.
- Travellers can access documents only through their own trip, using the existing `canAccessTrip` ownership check. Agency staff can access documents within their agency.
- Journey UI now lists available documents, offers secure downloads and exposes supplier PDF upload to staff for confirmed items.
- Uploading a document adds a trip activity event and triggers a best-effort email telling the traveller to sign in to retrieve it.

### Booking notifications and state mirroring

- Added shared `tripBookingSync` logic used by initial booking responses, explicit trip refresh, flight booking status reads and the background flight poller.
- Supplier booking state is mirrored into the Agent trip item under a row lock. A state transition is recorded once in the trip activity feed and only then triggers its status notification.
- Added traveller email templates for confirmed, failed, ticketing-pending, action-required, under-review and cancelled states.
- Ticketing-pending messages explicitly state that a reservation/PNR is not an issued ticket.
- Booking confirmation reference is now persisted into the trip item from the supplier booking response, including hotel confirmation numbers, so staff can attach documents to confirmed bookings.
- Existing agent-assisted confirmation/decline/reprice notifications remain in place.

## Storage and security decisions

- MVP stores PDFs in PostgreSQL `BYTEA`, capped at 5 MiB per file. This avoids public URLs and unconfigured external storage dependencies.
- Files are not publicly addressable. Every list/download query is scoped by agency and trip; traveller access is checked against trip ownership.
- Only staff can upload. Uploads are accepted only for confirmed items with a supplier confirmation reference.
- No supplier API is assumed to provide a ticket or voucher download. The current workflow is manual staff upload of a file received through a supplier portal.
- SHA-256 is stored for integrity identification; file-type validation currently checks the PDF MIME and signature, not malware scanning or full PDF parsing.

## Verification

- `npm run ci`: backend syntax checked 155 files, 0 failures; backend unit tests 225 passed, 0 failed.
- `cd web && npm test`: frontend tests 13 passed, 0 failed.
- TypeScript JSX parser: 15 JSX files parsed, 0 diagnostics.
- Regression tests cover PDF validation, size/type/kind restrictions, safe names, public metadata redaction, private API upload/download calls, notification wording, migration structure and one-time status transition detection.

## Not verified / not performed

- Migration 022 was added but not applied to a database. PostgreSQL integration tests were not run.
- Production frontend bundle and browser E2E were not run. `esbuild` is not installed in this environment.
- Supplier document retrieval/download APIs were not implemented or tested; current supplier capability declarations do not establish a verified document-delivery contract.
- Email delivery remains best-effort through the configured mailer. A provider outage is logged and swallowed by the existing notifier; a durable email-delivery retry queue is not yet implemented.
- PDFs are not virus-scanned or fully parsed. PostgreSQL BYTEA is MVP storage; before high-volume production, move binaries to private object storage with malware scanning, retention policy, backup/restore validation and access logging.
- No production deployment, live supplier call, live booking, payment, cancellation or refund was performed.

## Next gates

1. Apply migration 022 in a disposable integration database and test tenant isolation, traveller ownership, upload/download and duplicate rejection.
2. Verify LetsFG and any future supplier's actual ticket/voucher delivery API and legal/commercial permission before automating retrieval.
3. Add durable email delivery/retry and operational visibility for failed notifications.
4. Replace database binary storage with private object storage and add malware scanning before customer launch.
