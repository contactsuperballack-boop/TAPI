# TAPI (tapi-next, migrations 001–027): Inspection, Test Results and Pilot-Readiness Audit

Date: 21 November 2026 · Package audited: `tapi-whatsapp-support-letsfg-mcp-2026-11-21.zip`
Evidence levels: **RAN** = executed here and reproduced · **READ** = source read, not executed · **NOT RUN** = needs PostgreSQL, Express, a browser, Meta or LetsFG, none of which exist in the audit environment.

---

## 1. Verdict

The package is a serious, mostly well-engineered step forward. The WhatsApp webhook, durable inbox, ownership-version guard, human support desk and OAuth/PKCE design are sound, and the documentation is unusually honest about what is unverified. **But it is not pilot-ready, for three reasons:**

1. **Three real defects**, each reproduced here, would have broken the first pilot week: travellers could not reach the WhatsApp-link or LetsFG-connect endpoints at all; a failed or ambiguous WhatsApp send was automatically re-sent (up to 8 times); and two simultaneous requests could burn LetsFG's rotating refresh token and lock the user out. All three are **fixed in the accompanying package**, with regression tests.
2. **There is currently no flight or hotel supply.** The legacy LetsFG Developer API is disabled by default and the OAuth/MCP adapter is not mapped yet, so every search returns `SUPPLIER_NOT_CONFIGURED`. This is the pilot's critical path.
3. **Nothing has run against a real database, HTTP stack, browser, Meta or LetsFG.** The 270 passing tests are unit tests with fakes. My audit found bugs the unit tests structurally could not catch (see §4: the tests exercised each piece in isolation, and the bugs were in how the pieces connect).

Recommended pilot shape (§6): a **concierge pilot**: search and support first, a human consultant completes bookings in the supplier portal, payment handled outside the system, documents uploaded and delivered through the platform you already built. That uses what exists and avoids unverified automation.

---

## 2. What I did

| Check | Result |
|---|---|
| Re-ran their backend unit suite | **270 / 270 pass** (claim reproduced) |
| Re-ran their web tests | **14 / 14 pass** (reproduced) |
| Syntax check, all source files | 183 files, 0 failures (reproduced) |
| JSX parse (TypeScript parser) of every web file, including the new screens | 0 syntax errors |
| Static SQL-vs-schema cross-check (every `INSERT`/`UPDATE`/alias column used in code against the migrations) | **Clean**: 9 flags, all false positives of my checker |
| Every `ON CONFLICT` target matched to a unique index in the migrations | **All 13 match** (a mismatch is a runtime SQL error the unit tests cannot see) |
| Compared the tree to my last package (Sprint 12) | **Divergent lineage**: see D5 |
| Targeted reproductions of suspected defects using their own code with scripted fakes | 3 confirmed (D1–D3) |
| Ran everything again after fixes and the Sprint 12 port | **299 / 299 backend, 14 / 14 web, 193 files syntax-clean, 20 JSX files parse-clean** |

**Not run (and why it matters):** migrations against PostgreSQL (none available), any Jest/DB suite, any Express route, the production web build (no `esbuild`), a browser, Meta's webhook or Graph API, LetsFG OAuth or MCP. The first CI run on a real database will very likely surface more.

---

## 3. What is built and sound

| Area | Assessment (READ unless noted) |
|---|---|
| WhatsApp webhook (`whatsapp.routes.js`, `whatsappSignature.js`) | Raw-body HMAC-SHA256 with constant-time compare; GET handshake; mounted outside the `/v1` limiter; payload **encrypted at rest** and de-duplicated by fingerprint; 500 on storage failure so Meta retries. Better than my own PRD in places. |
| Durable inbox and message queues (migrations 024–025) | Atomic claims with `FOR UPDATE SKIP LOCKED`, leases, backoff, dead-lettering, tenant resolved through a phone-number mapping table (never guessed). |
| Account linking | Hashed single-use codes, expiry, per-number failure counter with lockout, identity bound to one user. |
| Ownership guard | Per-conversation `ownership_version` checked **under a row lock at send time**; a human takeover prevents a stale AI reply. This is the most important correctness rule in the channel and it is implemented. |
| Human Support Desk | Staff-session only, tenant-scoped, takeover/release/resolve, internal notes (redacted), approved-template allowlist, 24-hour window enforced server-side. |
| LetsFG OAuth | PKCE S256, one-time state bound to user and agency, encrypted tokens, host allow-list for MCP (`redirect: "error"`), search-only default scope. |
| Supplier documents | PDF signature + size + SHA-256 + duplicate rejection, private `no-store` downloads, access through trip ownership; upload only after a confirmation reference exists. |
| Booking-state mirroring and email templates | `ticketing_pending` correctly treated as "reserved, not ticketed". |
| Honesty of the documentation | Every report lists what was not verified. The legacy-supplier gating and the "do not request booking scopes yet" stance are the right defaults. |
| Brand/UI foundation | Teal/mint tokens (light and dark), logo and wordmark, landing page, Discover, Journey, Offer review, Support Desk. |

---

## 4. Defects found

### Fixed in the accompanying package

| # | Sev | Defect | Evidence | Fix |
|---|---|---|---|---|
| **D1** | **Critical** | **Travellers cannot reach the new self-service endpoints.** `POST /v1/account/whatsapp/link-challenge` and `/v1/account/letsfg/{connect,status,tools,disconnect}` require a traveller session, but the auth middleware is deny-by-default for travellers and the allowlist (`domain/access.js`) did not include them. Result: **403 for the only role allowed to call them**; WhatsApp linking and LetsFG connect/tool-inspection were unusable. Unit tests missed it because they test routes without the middleware. | **RAN**: `travellerMayCall()` returned BLOCKED for all five | Allowlist extended (exact methods and paths); new test derives every `/whatsapp` and `/letsfg` route from `account.routes.js` and asserts each is reachable, so a future route cannot be forgotten |
| **D2** | **High** | **A failed or ambiguous WhatsApp send is re-sent, contradicting the stated guarantee.** The outbound layer correctly marks a timeout "unknown", but then **throws**; the message queue treats the throw as a processing failure and retries the whole inbound message: a **new AI turn and a new Graph send, up to 8 times**. If Meta had accepted the first send, the customer receives duplicates; a definitive refusal (window closed, consent withdrawn) is retried pointlessly and burns model tokens. | **RAN** with their real worker: 4 retries, 4 AI turns, 4 sends | Send errors (`WHATSAPP_*`) finish the turn instead of failing it; infrastructure errors before sending (database down) still retry. 4 regression tests including one through the real router and worker proving **1 turn, 1 send** |
| **D3** | **High** | **Concurrent token refresh burns LetsFG's rotating refresh token.** Two requests that both find the access token expired both refresh with the same refresh token. The second gets `invalid_grant`, and the code marks the connection `reauthorization_required` **although the first refresh succeeded**. LetsFG's own documentation warns that reusing a rotated token can revoke the grant. | **RAN**: one call ok, one `INVALID_GRANT`, connection flipped to reauthorisation | Refresh is serialised per connection with an advisory lock and a re-read after the lock; the invalid-grant status update is kept outside the transaction so it is not rolled back. Also: token calls had **no timeout** (a hung LetsFG would hold the lock forever); now 15 s |
| **D4** | High | **The WhatsApp workers never run.** `whatsapp:inbox` and `whatsapp:messages` process one batch and exit, and neither is in `docker-compose.yml` (only poller/outbox/settle are). Webhooks would be stored and never processed. | **READ** | `--loop` mode (graceful SIGTERM) and two compose services |
| **D5** | High | **This tree forked from my Sprint 11 package and lacks Sprint 12**, so: no operations queue (an unresolved booking has no owner), hotels and buses still treat any unexpected error as a *definite failure* (the duplicate-booking hazard), and a second booking for an offer returns a raw 500 instead of a 409. The two lineages also collide on migration number 022 (`trip_documents` vs `ops_cases`). | **READ**, file diff | Ported onto this tree; my migration renumbered **028**; 20 tests ported; hotel/bus guard, fail-safe classifier, orphan escalation and the Needs-attention screen all wired in |

### Not fixed (decisions or larger work)

| # | Sev | Finding | Why it matters |
|---|---|---|---|
| **D6** | **Critical for the pilot** | **No flight or hotel supply. UPDATE: a search-only LetsFG-over-MCP flight adapter now exists in this package (see `docs/LETSFG_MCP_SEARCH.md`); it is unit-tested against assumed result shapes and awaits the first real search. Hotels still have no supply.** Original finding:  `LETSFG_LEGACY_DEVELOPER_API_ENABLED` defaults to false; the MCP adapter is not mapped; nothing else is connected. Every search fails. | Without supply there is nothing to pilot. Resolved by capturing the MCP tool inventory (now possible after D1) and building the adapter, or by a deliberately enabled alternative supplier. |
| **D7** | Medium | **Silent WhatsApp.** No reply is sent after a link attempt (success or failure), after `STOP`, or after a human-handoff request. The customer sees nothing. | Confusing for users; a `STOP` acknowledgement is also standard practice. |
| **D8** | Medium | **One global WhatsApp number.** The inbox maps `phone_number_id` to an agency, but outbound always uses the single `WHATSAPP_PHONE_NUMBER_ID` and token from the environment. | Fine for a single-agency pilot; wrong for multi-tenant. |
| **D9** | Medium | **A database connection and row lock are held across the external Graph API call** (up to ~10 s per send). Under bursts this can exhaust the pool. | Acceptable at pilot volume; needs redesign before scale. |
| **D10** | Medium | **Account linking does not satisfy step-up**, as they note. Private trip actions over WhatsApp need a separate verification step before they are enabled. | Currently safe because the WhatsApp agent has no tools and sees no private data. |
| **D11** | Low | Link codes are 10 numeric digits. With per-number lockout this is acceptable, but a distributed guesser with many numbers has a non-zero chance during a code's 10-minute life. | Consider longer alphanumeric codes. |
| **D12** | Low | OAuth disconnect is local only (tokens are not revoked at LetsFG); "Inspect MCP tools" is exposed to every traveller. | Tidy before wider rollout. |
| **D13** | Info | The OAuth endpoints (`/connect`, `/developers/api/oauth/token`) and the dynamic-client-registration script are unverified against LetsFG. The AI "handover summary" is a redacted snapshot, not a generated summary. | Verify during the first real connection. |

---

## 5. Gaps against the design guide

Built: tokens (light and dark), logo/wordmark, landing page, Discover, trip Journey, offer review and comparison, Support Desk, Needs-attention queue.
**Not built:** photography and hero search, popular destinations, bottom navigation and the central "TAPI AI" tab, customer dashboard (upcoming trip, quick actions), flight results filters/expanded fare view, booking-state confirmation screens per the design table, hotel flows, transfers, the 69-screen Figma inventory. None of this blocks a concierge pilot; the dashboard and results experience matter for the public launch. Fonts fall back to the system stack (Inter is not bundled).

---

## 6. What is left for an MVP, launch-ready pilot

### Recommended pilot shape: "concierge pilot"
- **In scope:** traveller signs in, searches (flights, then hotels), adds offers to a trip, asks for an agent; a **consultant books through the supplier portal**, records the confirmation reference, **uploads the ticket PDF** (built), traveller gets the email and downloads from the Journey tab; WhatsApp used for support with a human desk; the AI answers general travel questions only.
- **Out of scope for the pilot:** automated booking, card payments in the app, cancellations/refunds automation, WhatsApp booking, Flows, multi-currency.
- **Payment:** handled outside the system for the pilot (bank transfer or a payment link a consultant sends), recorded manually. This removes the largest unresolved risk (who pays the supplier, provider choice, settlement) without blocking learning.

### Must-do before any pilot user (P0)
| # | Item | Who |
|---|---|---|
| 1 | **Run it for real once.** Disposable PostgreSQL, `npm ci`, migrate 001–028 from zero and again, all Jest suites, web build, CI green. Expect failures: that is the point. | you run CI, send me the output |
| 2 | **Supply:** connect a test traveller to LetsFG, run *Inspect MCP tools* (unblocked by D1), send me the real tool names and schemas; I build and test the search/poll/normalise adapter. Or decide on an alternative supplier. | you + me |
| 3 | **Meta setup** (long lead time, start now): business verification, WhatsApp Business Account, a number, display name, webhook, approved templates for the pilot (support follow-up, document available). | you |
| 4 | **Deploy foundation:** hosting, TLS, secrets, backups and a restore test, log redaction, alerting. Workers running (compose now includes the WhatsApp loops). | you + me |
| 5 | **Operations:** who watches *Needs attention* and the Support Desk, hours, SLA, an out-of-hours message; alerts (email/Slack) because nothing pages anyone yet. | you |
| 6 | **Privacy and terms:** privacy notice covering WhatsApp, Meta and the AI provider as processors; retention period for messages; consent wording; NDPA review. | you + counsel |
| 7 | **First live conversation** with the Claude assistant and the safety probes in the checklist; platform-policy check that the WhatsApp assistant stays travel-specific. | you + me |

### Should-do for the pilot (P1)
WhatsApp feedback messages (link result, STOP acknowledgement, handoff acknowledgement, "a consultant will reply"); queue alert notifications; step-up verification before private data over WhatsApp; a hotel poller (hotels still resolve only when polled); browser E2E for the main journey; the 1,000-booking load test (R15); a per-agency WhatsApp number mapping if a second agency joins; document storage off PostgreSQL and malware scanning before volume.

### Later
Automated booking (needs the payer-ownership decision and booking scopes), payments provider integration, FX in orders, WhatsApp Flows and voice notes, full dashboard and results UI from the design guide, Tiqwa after commercial terms.

### Pilot go / no-go criteria
Migrations apply cleanly twice; every Jest suite green; web build green; a sandbox search returns real offers; a full concierge journey works end to end with a test traveller (search → trip → agent request → consultant confirms with reference → PDF uploaded → traveller downloads); one WhatsApp conversation handed from AI to human and back with no duplicate or stale replies; a booking forced into `reconciliation_required` appears in *Needs attention* and can be resolved; backup restored once; named owners for both queues.

---

## 7. What the accompanying package changes

`tapi-next-audited-2026-11-21.zip` is their tree plus:
- **Fixes:** `domain/access.js` (D1), `services/whatsappAgentAdapter.js` (D2), `services/letsfgOAuth.js` (D3), `scripts/processWhatsAppInbox.js`, `scripts/processWhatsAppMessages.js`, `docker-compose.yml` (D4).
- **Sprint 12 port (D5):** `services/bookingGuards.js`, `domain/opsCase.js`, `repositories/opsCases.js`, `services/opsCaseService.js`, `routes/ops.routes.js`, migration `028_ops_cases.sql`, hotel/bus route hardening, classifier shim, orphan escalation for all verticals, outbox and settlement wiring, `web/src/Attention.jsx` with nav.
- **Tests added:** traveller self-service reachability, no-resend (adapter and end to end), refresh-race and timeout, ops queue, hotel/bus hardening, plus updated expectations. Backend suite: **299 passing**.
- **Still unrun:** every migration, `tests/ops.db.test.js`, all Express routes, the web build.

**Things to know when applying it:** my migration is 028 (their 022 is `trip_documents`); the Attention screen has never been compiled; the WhatsApp worker scripts now accept `--loop`; set `LETSFG_OAUTH_TIMEOUT_MS` only if 15 s is wrong for you.
