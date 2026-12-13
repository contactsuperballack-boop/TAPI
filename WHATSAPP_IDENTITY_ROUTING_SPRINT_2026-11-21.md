# TAPI WhatsApp — Inbox, Identity & Human Ownership Sprint

**Date:** 21 November 2026  
**Baseline:** `tapi-next` with WhatsApp foundation migration 023  
**Scope:** durable inbox consumer, tenant phone-number mapping, normalized message routing queue, traveller account-link challenge, explicit consent state, human-support handover services, and AI/human send-ownership guard.

## Implemented

### Database migrations 024–026

- `024_whatsapp_identity_inbox_leases.sql`
  - `whatsapp_phone_numbers` maps Meta `phone_number_id` to exactly one TAPI agency.
  - Adds recoverable processing lease fields to `whatsapp_webhook_inbox`.
  - Adds per-WhatsApp-identity failed-link counters and temporary lockout.
  - Adds short-lived, HMAC-hashed account-link challenges.
  - Adds `support_ticket_notes` for consultant-only notes.
- `025_whatsapp_message_routing_queue.sql`
  - Adds a second durable queue on inbound `channel_messages`, separate from Meta webhook deduplication.
  - Tracks route status, attempts, availability, processing lease and dead-letter state.
- `026_whatsapp_conversation_ownership_version.sql`
  - Adds a monotonic `ownership_version` to each conversation so a response generated under stale AI ownership cannot be sent after a takeover/release transition.

Migrations 001–023 were not modified by this sprint.

### Durable webhook inbox consumer

Added `src/services/whatsappInboxWorker.js` and `src/scripts/processWhatsAppInbox.js`.

- Claims inbox rows atomically with `FOR UPDATE SKIP LOCKED`.
- Uses a five-minute lease; abandoned `processing` rows can be reclaimed.
- Decrypts the raw Meta body using the existing `fieldCrypto` context `whatsapp-webhook:<row-id>`.
- Resolves the tenant through `whatsapp_phone_numbers`; unknown/disabled Meta phone IDs retry and eventually dead-letter rather than being assigned to an arbitrary agency.
- Normalizes inbound text, interactive replies, Flow responses, audio and media metadata.
- Persists delivery statuses with `(wa_message_id, status_stage)` deduplication.
- Creates/reuses an open WhatsApp conversation under a transaction-scoped advisory lock.
- Refreshes the 24-hour customer window from the Meta message timestamp, not worker processing time.
- Stores only redacted text and allowlisted metadata in `channel_messages`; Flow response field values and raw media payloads are not copied into plaintext message context.
- Persists normalized inbound messages to a separate routing queue. A failure in AI/support routing therefore cannot make an already-deduplicated Meta webhook disappear.
- Retry delay is exponential and capped at one hour; rows dead-letter after eight failed attempts.

### Identity linking and consent

Added `src/services/whatsappIdentity.js` and authenticated endpoint:

- `POST /v1/account/whatsapp/link-challenge`
- Requires a signed-in traveller session and is rate limited.
- Generates a 10-digit, 10-minute one-time code. The database stores only an HMAC-SHA256 digest using `WHATSAPP_LINK_CODE_PEPPER` (32+ characters).
- Traveller submits `LINK <code>` from the WhatsApp number to be linked.
- The raw code is never copied into `channel_messages`; the inbox consumer stores only a keyed digest in normalized command metadata.
- A successful link updates the identity, linked conversations and unresolved support tickets.
- Linking verifies control of the WhatsApp endpoint only. It deliberately sets `step_up_verified_at=NULL`; private trip/passport access remains blocked until a separate step-up verification is implemented.
- Five failed attempts lock the WhatsApp identity for 15 minutes.
- `START` opts into transactional WhatsApp updates; `MARKETING ON` explicitly opts into marketing; `MARKETING OFF` withdraws marketing consent; `STOP` withdraws both.
- `canSend()` enforces the 24-hour session window and requires explicit transactional consent for out-of-window templates. Marketing always requires explicit marketing consent and an approved template.

### Conversation routing and human support

Added:
- `src/services/whatsappMessageWorker.js`
- `src/services/conversationRouter.js`
- `src/services/humanSupportService.js`
- `src/scripts/processWhatsAppMessages.js`

Capabilities:
- Message queue has its own claim lease, retry schedule and dead-letter threshold.
- Consent and account-link commands are handled as system actions and are not sent to the model.
- If `owner_type='human'`, the router returns without invoking the AI.
- Explicit requests for a human and configured high-risk disruption/payment phrases create or reuse an active support ticket and transfer ownership to human.
- Human service supports escalation, tenant-scoped agent assignment, takeover, internal notes, release-to-AI and ticket resolution.
- Ownership transitions are recorded in `conversation_handoffs`.
- `ownership_version` increments on each AI/human transition.
- The router passes a `sendIfStillAiOwned()` guard to the eventual agent adapter. It locks the conversation row and checks both owner and version immediately around the outbound send; the callback receives an `AbortSignal` and has a 10-second default timeout, so the future Meta client must honour that signal. A takeover either wins first and blocks the AI send, or waits for an already-authorized send to finish.
- Ordinary AI-owned messages remain pending/deferred until a real authenticated TAPI agent adapter and outbound sender are wired. No fake AI reply is emitted.

### PII handling

- WhatsApp text is run through the existing free-text redaction plus explicit passport, CVV/CVC/security-code and card-number patterns.
- Flow responses are represented by a fixed placeholder; the submitted structured fields are not stored in plaintext `body_text` or `payload_json`.
- Link codes are converted to HMAC digests before being stored in the normalized message row.
- `redacted_for_llm=true` is set for inbound messages. This is data minimisation, not a guarantee that all possible personal information in arbitrary free text is removed.

## Configuration and operator setup

Set these only in the deployment secret manager:

- `FIELD_ENCRYPTION_KEYS` — existing encryption key ring required to decrypt the webhook inbox.
- `WHATSAPP_LINK_CODE_PEPPER` — new random secret, at least 32 characters.
- Existing Meta values: `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, access token, phone-number ID and Graph API version.

After applying migrations 024–026 in a controlled environment, register each Meta phone number to an agency. Example only:

```sql
INSERT INTO whatsapp_phone_numbers (agency_id, phone_number_id, display_phone_number)
VALUES ('<agency-uuid>', '<meta-phone-number-id>', '+234...');
```

Do not register the webhook for customer traffic until the database migrations, phone-number mapping, encryption key, worker monitoring and Meta credentials are configured. The message worker may process consent commands and human-owned conversations, but normal AI-owned messages will remain deferred until the real agent adapter is connected.

## Verification

`npm run ci`:

- Backend syntax: **169 files checked, 0 failures**.
- Backend unit tests: **248 passed, 0 failed**.
- New coverage includes challenge expiry/secret configuration, linking proof, separate step-up gate, send-window/consent policy, PII and link-code redaction, durable message queue persistence, human-owner AI suppression, escalation, ownership-version send lock and migration-chain checks.

## Not verified / deliberately not enabled

- Migrations 024–026 were not applied to PostgreSQL; no database URL was assumed disposable.
- No Postgres integration test, Meta sandbox webhook, live WhatsApp message, outbound Graph API call or browser E2E was run.
- The outbound `whatsappClient.js`, approved templates, Flow integration and real TAPI agent adapter are not implemented in this sprint.
- Normal AI-owned messages are deferred rather than sent until the agent adapter is wired. The existing TAPI agent loop has not been invoked from WhatsApp yet.
- The step-up verification challenge is not implemented. A linked identity alone cannot access saved trips, passport data or transaction actions.
- Support Desk HTTP API and React console are not implemented yet; service-layer operations are in place.
- Meta phone-number-to-agency mappings require controlled operator provisioning; no admin UI exists yet.
- No production migration, deployment, booking, payment, cancellation or refund was performed.

## Changed files

- `src/db/migrations/024_whatsapp_identity_inbox_leases.sql`
- `src/db/migrations/025_whatsapp_message_routing_queue.sql`
- `src/db/migrations/026_whatsapp_conversation_ownership_version.sql`
- `src/services/whatsappIdentity.js`
- `src/services/whatsappInboxWorker.js`
- `src/services/whatsappMessageWorker.js`
- `src/services/conversationRouter.js`
- `src/services/humanSupportService.js`
- `src/scripts/processWhatsAppInbox.js`
- `src/scripts/processWhatsAppMessages.js`
- `src/routes/account.routes.js`
- `package.json`
- `.env.example`
- `tests/unit/whatsappIdentity.test.js`
- `tests/unit/whatsappRouting.test.js`
- `tests/unit/whatsappSupport.test.js`
- `tests/unit/migrations.test.js`

## Recommended next milestone

Build the authenticated WhatsApp Cloud API client and support-desk API. Then extract/reuse the existing TAPI agent loop through a channel adapter that supplies only sanitized context and wraps every outbound AI response with `sendIfStillAiOwned()`. Follow with the support console UI, step-up verification and Meta sandbox end-to-end tests.
