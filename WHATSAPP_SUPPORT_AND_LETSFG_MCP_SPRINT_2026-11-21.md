# TAPI — WhatsApp Support Desk & LetsFG MCP Integration Foundation

**Date:** 21 November 2026  
**Source of truth:** `/mnt/data/tapi-next/`  
**Scope:** outbound WhatsApp, existing agent-loop channel adapter, human support console, LetsFG PFS OAuth + remote MCP connection foundation.

## 1. Summary

This sprint adds the operational outbound and consultant-facing layer to the WhatsApp foundation and introduces a user-authorized LetsFG PFS OAuth connection to the official hosted MCP endpoint (`https://letsfg.co/mcp`). Existing TAPI booking, approval, payment and supplier orchestration remain the system of record.

The implementation is deliberately split into verified foundations and gated integrations. WhatsApp can send supported message types when Meta credentials and approved templates are configured. The support console can manage escalations and send human replies. LetsFG OAuth and MCP tool discovery are implemented, but the live supplier-tool mapping is not enabled until a real connected account's tool schemas are inspected and TAPI's payment-ownership decision is approved.

## 2. WhatsApp Cloud API and outbound delivery

### Implemented

- `src/services/whatsappClient.js` wraps the Meta Graph API for:
  - text messages;
  - interactive buttons/lists;
  - WhatsApp Flows launch messages;
  - document/media upload and document messages;
  - approved message templates.
- API version, phone-number ID and access token are required at runtime; no credentials are embedded in source.
- `src/services/whatsappOutbound.js` persists outbound message state and provider IDs.
- Session sends are checked against the 24-hour customer-service window.
- Template sends require an allowlisted template name and explicit transactional consent.
- Human free-form replies require human ownership, current assignment (or admin role), and an open customer-service window.
- AI sends require the AI ownership/version guard.
- Ambiguous network/timeout/5xx outcomes are marked `unknown`; the system does not automatically resend a message that Meta may already have accepted.
- Meta delivery events are visible in the support transcript.

### Agent adapter

- `src/services/whatsappAgentAdapter.js` now invokes the existing TAPI `runAgentTurn` loop.
- The model receives a bounded, sanitized transcript; passport/card/CVV identifiers are redacted.
- AI replies go through the ownership guard and outbound sender. The model cannot bypass the channel send boundary.
- No supplier, trip, booking, payment, cancellation or refund tools are exposed in this WhatsApp adapter yet. Until the LetsFG MCP tool schemas are verified and wired into the existing supplier orchestration, the WhatsApp agent is limited to general travel assistance and must not claim live availability or completed actions.
- If no model is configured, messages remain deferred instead of receiving invented responses.

### Human Support Desk

- New `src/routes/supportDesk.routes.js` exposes tenant-scoped staff endpoints for:
  - queue filters and active consultant list;
  - ticket transcript, handoff audit, notes and trip/booking/order inspection;
  - assignment and takeover;
  - human replies and approved-template sends;
  - release-to-AI and resolution.
- All Support Desk endpoints require an authenticated staff session; API-key-only sessions are not accepted.
- Human replies are guarded by a row lock and current assignment check. AI replies are guarded by the ownership version. External Meta calls run inside the bounded ownership window; message persistence occurs after the lock to avoid a cross-connection database deadlock.
- Internal notes are redacted for passport/payment identifiers before storage.
- `web/src/SupportDesk.jsx` adds a React console with queue filters, transcript, handover context, trip/booking/order panel, assignment, internal notes, takeover/release, human replies and template composition.
- Free-form replies are disabled when the 24-hour window is closed. Template sends are restricted to the configured approved-template allowlist and transactional consent.

### Still pending for WhatsApp

- Meta app/phone-number credentials, webhook registration and live test messages.
- A Meta-approved template inventory and production template parameter mapping.
- Automated booking/document notification dispatch through WhatsApp (the current booking notifications remain email best-effort; support staff can send configured templates from the console).
- Server-side WhatsApp Flow response validation and structured passenger-data processing. Flow launch is supported by the client, but Flow responses are not yet connected to search/revalidation/booking services.
- Separate step-up verification before private trip/passenger actions. Account linking alone still does not satisfy step-up verification.
- A generated AI handover summary. The console currently displays a redacted handover-context snapshot, not an LLM-generated summary.
- Live browser E2E and Meta sandbox verification.

## 3. LetsFG PFS OAuth + remote MCP

### Implemented

- Migration `027_letsfg_oauth_mcp_connections.sql` adds:
  - short-lived, single-use OAuth state records;
  - per-agency/per-user LetsFG connections;
  - encrypted access and refresh token fields;
  - expiry, granted scopes and connection status.
- `src/services/letsfgOAuth.js` implements:
  - PKCE S256 authorization URL generation;
  - one-time state binding and expiry;
  - authorization-code exchange;
  - access-token refresh before expiry;
  - refresh-token rotation and encrypted persistence;
  - local disconnect and reauthorization-required state.
- `scripts/letsfg-register-oauth-client.js` registers the TAPI OAuth client using LetsFG dynamic client registration. It is an explicit operator-run script and has not been executed in this environment.
- `src/services/letsfgMcpClient.js` connects to the official HTTPS `letsfg.co` MCP endpoint using the per-user bearer token and supports tool discovery and generic tool invocation. It refuses non-official MCP hosts.
- Account routes provide connect, callback, status, tool-inventory and disconnect operations.
- The traveller profile includes a LetsFG connection panel and **Inspect MCP tools** action.
- OAuth tokens are encrypted at rest and are never returned to the browser or logged.
- Default requested scope is `flights:search` only. Booking scopes are not requested.

### Important supplier boundary

The uploaded LetsFG agent guide says:

- `https://letsfg.co/mcp` is the intended hosted connector;
- OAuth approval does not require a card;
- the same PFS bearer token is used for flights and hotels;
- hotel search requires a payment method on the connected account;
- booking is asynchronous and must be polled; `needs_attention` / `attention` is a human-review state and must not be retried as a second booking;
- the paid Developer API account-registration/payment-setup endpoints are not the agent path.

Accordingly:

- The historical paid Developer API adapter is disabled by default in `supplierRegistry.js` unless `LETSFG_LEGACY_DEVELOPER_API_ENABLED=true` is explicitly set for a controlled migration environment.
- The old Developer API sandbox smoke script is also gated and is not part of normal PFS/MCP operation.
- TAPI does **not** yet map the live MCP tool names and schemas into its `FlightSupplier` / `HotelSupplier` interfaces. The TAPI profile's tool-discovery action must first run against a real connected account; the returned schemas then ground the adapter mapping.
- The TAPI payment-ownership decision remains unresolved. Search-only scopes are the safe default. Do not enable `flights:book` or `hotels:book` until it is decided whether the traveller or agency owns the LetsFG payment account/card, and how TAPI reconciles holds, charges, failures and supplier confirmations.
- `hotels:search` may be added to `LETSFG_OAUTH_SCOPES` only when the product accepts that LetsFG requires a payment method on file for hotel search.

### Still pending for LetsFG

- Set the production callback URL, run dynamic OAuth client registration and store `LETSFG_OAUTH_CLIENT_ID` in the deployment secret/config store.
- A real traveller must approve OAuth in a browser.
- Inspect and capture the live MCP tool inventory and exact input schemas.
- Implement and test the supplier adapter mapping for search, polling, offer normalization, revalidation and booking status.
- Resolve payer ownership and only then request booking scopes and implement the booking adapter. TAPI's approval-first booking executor remains authoritative.
- No OAuth client registration, OAuth consent, remote MCP request or supplier transaction was performed in this sandbox.

## 4. ChatGPT's own LetsFG connector (separate from TAPI)

The uploaded LetsFG guide says a ChatGPT user adds the custom MCP server from `chatgpt.com` in a browser: open Plugins in the sidebar, choose Add, then Add custom MCP server and enter `https://letsfg.co/mcp`; approve the OAuth connection in the browser. The guide says the ChatGPT iOS app cannot add a custom MCP server itself, but a connection added in the browser can then be used in the phone app.

This ChatGPT-side connection is separate from the OAuth connection TAPI stores for its own travellers. This sprint did not install the connector into the user's ChatGPT account.

## 5. Files added or changed

### Added

- `src/services/whatsappClient.js`
- `src/services/whatsappOutbound.js`
- `src/services/whatsappAgentAdapter.js`
- `src/routes/supportDesk.routes.js`
- `web/src/SupportDesk.jsx`
- `src/db/migrations/027_letsfg_oauth_mcp_connections.sql`
- `src/services/letsfgOAuth.js`
- `src/services/letsfgMcpClient.js`
- `scripts/letsfg-register-oauth-client.js`
- `tests/unit/whatsappClient.test.js`
- `tests/unit/whatsappOutbound.test.js`
- `tests/unit/whatsappAgentAdapter.test.js`
- `tests/unit/supportDeskRoutes.test.js`
- `tests/unit/letsfgOAuth.test.js`
- `tests/unit/letsfgMcpClient.test.js`
- `web/test/support-and-letsfg-api.test.js`

### Modified

- `src/app.js`
- `src/routes/account.routes.js`
- `src/routes/supportDesk.routes.js`
- `src/services/conversationRouter.js`
- `src/services/humanSupportService.js`
- `src/scripts/processWhatsAppMessages.js`
- `src/services/supplierRegistry.js`
- `src/services/adapters/letsfgHotelAdapter.js`
- `web/src/App.jsx`
- `web/src/Profile.jsx`
- `web/src/api.js`
- `web/src/styles.css`
- `.env.example`
- `package.json`
- `README.md`
- `GO_LIVE_CHECKLIST.md`
- `SETUP_AND_WALKTHROUGH.md`
- existing WhatsApp and migration unit tests.

## 6. Verification

| Check | Result |
|---|---:|
| Backend unit tests (`node --test "tests/unit/**/*.test.js"`) | **270 passed, 0 failed** |
| Frontend unit tests (`cd web && node --test test/**/*.test.js`) | **14 passed, 0 failed** |
| Backend syntax checker | **183 files, 0 failures** |
| JSX parser (TypeScript parser, all `web/src/*.jsx`) | **16 files, 0 diagnostics** |
| Migration-chain static tests | Passed, including migration 027 |

### Verification limitations

- `npm ci --offline --ignore-scripts` could not install dependencies because the local npm cache lacks `zod-to-json-schema@3.25.2` (`ENOTCACHED`). There is no `node_modules` tree in this isolated workspace.
- The tests above were run directly with Node's built-in test runner; they do not replace the full runtime/integration suite.
- The production frontend bundle was not built because `esbuild` is not installed in this environment.
- No PostgreSQL database was available; migration 027 and prior migrations were not applied.
- No Express route-level HTTP integration test, browser E2E, Docker build or deployment was performed.
- No live Meta Graph API call, WhatsApp webhook, LetsFG OAuth flow or remote MCP handshake was performed.
- No live booking, payment, cancellation, refund or production migration occurred.

## 7. Required next actions

1. Configure Meta credentials and the supported Graph API version in the deployment secret manager; register the Meta phone-number ID to the TAPI agency; test in Meta's sandbox.
2. Configure `LETSFG_OAUTH_REDIRECT_URI`, run `npm run letsfg:register-oauth`, store the returned client ID and deploy migration 027 through the approved release process.
3. Sign in as a test traveller, connect LetsFG from **My details**, then inspect the MCP tool inventory. Share the returned tool names/schemas with the product development team or use the TAPI endpoint to capture them.
4. Approve the LetsFG payment-account ownership model before enabling booking scopes.
5. Complete the supplier adapter mapping and automated WhatsApp transactional-notification/Flow workflows, then run full PostgreSQL, browser E2E and live sandbox verification.

No production or live transaction action is authorized by this sprint package.
