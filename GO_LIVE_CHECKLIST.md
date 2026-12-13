# TAPI — Current Go-Live Checklist

**Updated:** 21 November 2026  
**Current source:** `tapi-next` with migrations 001–027  
**Policy:** search and support first; live booking/payment and production operations remain human-approved.

## 1. Build and environment

- [ ] Install dependencies with `npm ci` in a network-enabled build environment.
- [ ] Set `DATABASE_URL` to a disposable PostgreSQL database for migration validation.
- [ ] Run `npm run migrate` from a clean database and verify migrations 001–027 apply in order.
- [ ] Run `npm run migrate` a second time and verify it applies nothing.
- [ ] Run `npm run ci` and `cd web && npm test`.
- [ ] Run the frontend production build and browser E2E suite in CI; neither is verified by the current sandbox-only checks.
- [ ] Configure `FIELD_ENCRYPTION_KEYS` and `INTERNAL_SERVICE_TOKEN` in the deployment secret manager.
- [ ] Confirm `/healthz` and `/readyz` after a non-production deployment.

## 2. LetsFG PFS OAuth + MCP

- [ ] Register a TAPI OAuth client using `npm run letsfg:register-oauth` and the exact callback URL `https://<api-host>/v1/account/letsfg/callback`.
- [ ] Store `LETSFG_OAUTH_CLIENT_ID` securely; configure the same exact `LETSFG_OAUTH_REDIRECT_URI`.
- [ ] Keep initial scopes search-only (`flights:search`). Add `hotels:search` only after acknowledging that LetsFG requires a payment method on file for hotel search.
- [ ] Do not request `flights:book` or `hotels:book` until the TAPI payment-ownership/commercial decision is approved.
- [ ] Sign in as a test traveller, connect LetsFG from My details, approve OAuth in a browser and verify the connected status.
- [ ] Use **Inspect MCP tools** to capture the live tool names, descriptions and input schemas for that connected account.
- [ ] Implement the supplier adapter mapping from the verified MCP schemas; do not guess tool names or parameter shapes.
- [ ] Test OAuth state replay rejection, PKCE, token encryption, access-token refresh and refresh-token rotation.
- [ ] Verify that a disconnected or expired connection cannot call MCP tools.
- [ ] Keep the legacy Developer API adapter disabled (`LETSFG_LEGACY_DEVELOPER_API_ENABLED=false`). Do not create a paid Developer API balance or call `/agents/register` / `/agents/setup-payment`.

## 3. WhatsApp Cloud API

- [ ] Configure Meta app secret, webhook verify token, system-user access token, phone-number ID and a currently supported Graph API version.
- [ ] Configure `FIELD_ENCRYPTION_KEYS` and a 32+ character `WHATSAPP_LINK_CODE_PEPPER`.
- [ ] Apply migrations 023–026 to a disposable database and validate the webhook inbox and routing queues.
- [ ] Register each Meta `phone_number_id` in `whatsapp_phone_numbers` with the correct TAPI agency.
- [ ] Verify Meta GET webhook challenge and POST raw-body signature checks in a Meta test app.
- [ ] Run the inbox and message workers with retry/dead-letter monitoring.
- [ ] Configure only Meta-approved template names in `WHATSAPP_APPROVED_TEMPLATE_NAMES`.
- [ ] Test 24-hour session-window enforcement, explicit transactional consent and marketing opt-out.
- [ ] Test that AI-owned replies use the ownership-version lock and that a human takeover prevents stale AI replies.
- [ ] Test human consultant assignment, transcript access, internal notes, reply, approved-template send, release-to-AI and resolution.
- [ ] Test ambiguous Graph API send outcomes: mark unknown and do not automatically resend.
- [ ] Verify no passport number, card number, CVV or Flow passenger fields enter model context or plaintext message storage.

## 4. Agent and support operations

- [ ] Configure the model provider and API key only in the secret manager.
- [ ] Confirm the WhatsApp agent adapter has no booking, payment, cancellation or refund tools.
- [ ] Confirm unlinked WhatsApp identities receive general assistance only; private trip access remains gated by step-up verification.
- [ ] Confirm missing model configuration leaves messages deferred rather than generating fabricated replies.
- [ ] Train consultants on ownership takeover/release, the 24-hour window, template use and ambiguous send states.
- [ ] Establish queue monitoring, on-call ownership, retention and customer-support escalation procedures.

## 5. Payment and booking release gate

- [ ] Resolve whether the LetsFG card/account belongs to the traveller or the agency.
- [ ] Document supplier settlement, FX, refunds, chargebacks and reconciliation ownership.
- [ ] Verify live MCP tool schemas and supplier booking outcomes in an approved sandbox.
- [ ] Confirm TAPI's own approval, idempotency and one-live-booking-per-offer protections remain in force.
- [ ] Treat `needs_attention` / `attention` as a human-review state. Never start a second booking while the first outcome is ambiguous.
- [ ] Obtain explicit product-owner approval before enabling booking scopes, live bookings, payments, cancellations or refunds.

## 6. Production release gate

- [ ] Complete migration validation, security review, tenant-isolation tests and browser E2E.
- [ ] Move trip-document binaries to private object storage before high-volume rollout; PostgreSQL `BYTEA` is the current MVP storage.
- [ ] Add malware scanning for uploaded PDFs before enabling customer document uploads at scale.
- [ ] Add durable email retry/outbox monitoring; current email notification delivery is best-effort.
- [ ] Confirm backups, restore tests, observability, alerting, log redaction and incident runbooks.
- [ ] Obtain explicit human approval for production migrations and deployment.

**Current verification boundary:** the source has unit/static checks, but migrations have not been applied to PostgreSQL, no live Meta webhook/Graph API call has been made, no LetsFG OAuth connection has been approved, and no remote MCP tool inventory has been captured. No production deployment or live financial transaction has been performed.

## LetsFG MCP search (added)

☐ Connect a test traveller, press **Capture sample search**, send the output to the developers; fix the parser to the real result shape.
☐ Search LOS->LHR (round trip and one-way, economy and business) and confirm real offers appear with sensible prices, currency, airlines and stops.
☐ Confirm the booking route returns "Booking through this supplier is not enabled yet" and creates no booking.
☐ Confirm a consultant can connect their own LetsFG account and search; confirm an API-key session gets a clear error.
☐ Confirm a second user cannot poll the first user's search.
☐ Keep `LETSFG_LEGACY_DEVELOPER_API_ENABLED=false`.
