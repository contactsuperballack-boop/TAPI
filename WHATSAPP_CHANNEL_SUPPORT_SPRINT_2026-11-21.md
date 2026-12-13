# WhatsApp Channel & Human Support — Foundation Sprint

**Date:** 21 November 2026  
**Baseline:** `tapi-next` after the supplier documents/notifications sprint  
**Scope delivered:** migration 023, signed webhook verification, Meta GET verification, encrypted durable webhook inbox, configuration placeholders, unit/static acceptance coverage.

## Implemented

### Database migration 023

Added `src/db/migrations/023_whatsapp_channel_and_support.sql` with:

- `channel_identities` — tenant-scoped WhatsApp identity, optional user link, verification state and step-up timestamp.
- `channel_conversations` — channel, active trip, AI/human owner, assigned agent and 24-hour service window.
- `channel_messages` and `channel_message_events` — inbound/outbound message records and deduplicated delivery stages.
- `support_tickets`, `support_assignments`, `conversation_handoffs` — escalation queue, consultant assignment history and ownership audit records.
- `communication_consents` — explicit user- or channel-identity-scoped channel consent.
- `whatsapp_webhook_inbox` — durable pending/processing/processed/failed queue with encrypted payload storage, retry metadata and unique event fingerprint.

All tenant-owned entities carry an `agency_id`; relationships reference the existing `users`, `agent_trips`, `bookings`, and `orders` records. Existing migrations 001–022 were not modified.

### Webhook gateway

Added `src/middleware/whatsappSignature.js` and `src/routes/whatsapp.routes.js`.

Mounted `/webhooks/whatsapp` in `src/app.js` before global `express.json()`, using `express.raw()` with a 1 MiB limit.

- GET handles Meta subscription challenge verification.
- POST validates `X-Hub-Signature-256` against the exact raw bytes using HMAC-SHA256 and `timingSafeEqual`.
- Malformed JSON and invalid/missing signatures are rejected.
- Valid events are encrypted using the existing `fieldCrypto` service before insertion into the durable inbox.
- A unique SHA-256 fingerprint plus `ON CONFLICT DO NOTHING` makes exact webhook retries safe; the route acknowledges only after the database insert completes.
- Encryption is resolved lazily, so missing encryption keys do not break normal app startup; webhook ingestion fails closed until configured.

Added commented configuration placeholders to `.env.example` for the Meta app secret, verify token, access token, phone-number ID and Graph API version.

## Verification

`npm run ci` result:

- Backend syntax check: **159 files, 0 failures**.
- Backend unit tests: **231 passed, 0 failed**.
- Includes signature helper tests, migration-chain checks and static webhook wiring/security checks.

## Explicitly not implemented yet

This is the gateway/schema foundation, not an operational WhatsApp channel or support desk. Remaining work includes:

1. Webhook inbox worker: decrypt, parse Meta entries, persist normalized inbound messages and status events, update conversation window, retry/dead-letter policy.
2. Identity linking: one-time account-linking challenge, user binding, step-up verification and consent capture/withdrawal endpoints.
3. Conversation router and human-support service: AI/human owner lock, escalation, assignment, release-to-AI, internal notes and audit.
4. WhatsApp Cloud API outbound client, templates, interactive messages, Flows and 24-hour-window policy.
5. Agent PII boundary for channel messages, Flow payloads and model context.
6. Support desk APIs, staff authorization and React console.
7. End-to-end Meta sandbox tests, delivery-status ordering tests and database migration execution.

## Verification limits / rollout gates

- The migration was **not applied** to any database. No database URL was assumed safe or disposable.
- Route-level HTTP tests were not run because this isolated workspace does not have the runtime `express`/`supertest` dependencies installed. The added webhook tests are source-level/static checks; signature logic itself has executable unit tests.
- No Meta credentials, WhatsApp Business number, approved templates or Graph API version were supplied or verified.
- No live messages were sent. No booking, payment, cancellation, refund or production deployment was performed.
- Configure `FIELD_ENCRYPTION_KEYS` before enabling webhook ingestion. Keep Meta credentials in the deployment secret manager, never in browser code or committed files.
- The webhook inbox worker must be implemented and monitored before registering this endpoint for real customer traffic; otherwise events will accumulate in `pending`.

## Changed files

- `src/db/migrations/023_whatsapp_channel_and_support.sql`
- `src/middleware/whatsappSignature.js`
- `src/routes/whatsapp.routes.js`
- `src/app.js`
- `.env.example`
- `tests/unit/whatsappSignature.test.js`
- `tests/unit/whatsappWebhook.test.js`
- `tests/unit/migrations.test.js`

## Recommended next sprint

Implement the durable inbox consumer and WhatsApp identity-linking service first. The consumer should atomically claim inbox rows with `FOR UPDATE SKIP LOCKED`, decrypt using the row ID as the encryption context, normalize inbound messages/statuses, enforce deduplication, and leave PII redaction between raw encrypted payload and all model-facing context. Then implement the conversation ownership lock and support escalation before enabling any AI replies over WhatsApp.
