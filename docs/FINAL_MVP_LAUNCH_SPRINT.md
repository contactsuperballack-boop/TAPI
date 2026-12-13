# TAPI — Final MVP Launch Sprint

**Status:** execution plan + Duffel Phase 1 search, Phase 2 test-mode booking code, and Sprint 3 webhook/cancellation code implemented. Actual Duffel test-token rehearsal, database migrations, UI acceptance, PSP/treasury integration and live launch gates remain outstanding. This document is the single launch sequence for the remaining MVP work. It does not imply live supplier, PSP, or WhatsApp activation.

## Product and supplier decisions locked

- TAPI remains the system of record for traveller identity, trip/offer approval, booking idempotency, payment state, FX quote, ledger, settlement, support and operations.
- LetsFG MCP remains the default flight-search path and remains search-only. Do not re-enable the legacy Developer API by default.
- Duffel is added as an opt-in second flight supplier. Phase 1 search and Phase 2 code-level test booking are implemented. The simulated booking path is bookable only when `DUFFEL_ENVIRONMENT=test` and `DUFFEL_TEST_BOOKING_ENABLED=true`; live booking remains disabled.
- Duffel live mode is locked in the registry until account eligibility, Balance funding, route coverage, commercial terms, PSP and treasury gates are documented.
- Google Gemini Developer API Free tier (`gemini-3.8-flash`) is the selected assistant model. Free-tier data-use disclosure, customer consent/privacy review and a live synthetic-data smoke test are required before customer use.
- Hotel booking is outside this flight MVP sprint. Keep the existing hotel sandbox restrictions.
- No production supplier calls, real payments or bookings are part of this code sprint.

## Sprint 1 — Supplier foundations and test-mode search (implemented)

**Scope**
- Duffel v2 HTTP client with token-prefix validation, required headers, bounded timeout, response parsing and error classification.
- TAPI-to-Duffel search request mapping for one-way and return journeys, with explicit age fields for children and infants.
- Duffel offer normalisation preserving supplier currency and supplied base/tax, segment, baggage, fare-condition, expiry and passenger data.
- Cursor pagination (up to 10 pages × 50 offers) and supplier reference namespacing.
- Lazy supplier registry entry, opt-in flag and explicit test-only environment guard.
- Supplier adapter defaults to `bookable: false`; test-mode booking requires a second explicit flag.

**Acceptance**
- Client configuration rejects test/live token mismatch and non-HTTPS base URLs.
- HTTP client tests cover required headers, response parsing, rate limiting, definitive 4xx, ambiguous 5xx and malformed JSON.
- Mapping tests cover one-way/return, premium-economy mapping, age-data guard, source currency preservation and expiry rejection.
- Adapter contract, search and cursor-pagination tests pass.
- No secrets or passenger data are logged.

**Outstanding external verification**
- Create Duffel account and test token; keep it in the server secret manager, never in source control.
- Run the first real test-mode search and save sanitised response fixtures. The adapter's response shapes must be checked against actual test responses before Phase 2.
- Duffel's immediate search completion semantics must be verified; current adapter returns the current paginated offer snapshot as completed.

## Sprint 2 — Test-mode booking lifecycle (code implementation completed; external rehearsal outstanding)

Implemented:
- Offer retrieval/repricing and exact numeric price/currency comparison before a booking row is created, then a second repricing immediately before supplier order creation.
- Age-aware API search fields for children and infants. The current web search UI is still adult-only; family age inputs remain a UI task.
- Passenger ID binding to the IDs Duffel returned on the offer, date-of-birth/age consistency checks, adult gender/name/DOB, passenger-specific email and E.164 phone validation, and infant-to-adult linking.
- Passport issuing country and expiry fields in traveller profiles; passport number remains encrypted and is decrypted in memory only when the offer requires identity documents. Passenger validation happens before the booking row is created.
- Instant test-mode Duffel Balance order creation with TAPI submission metadata and idempotency header. Duffel's idempotency behaviour remains untrusted; TAPI's pre-intent and reconciliation protections remain mandatory.
- Order polling: PNR-only becomes `ticketing_pending`; only PNR plus electronic-ticket evidence becomes `confirmed`; missing PNR escalates to attention.
- 130-second order request deadline, held through response-body consumption.

Still required for Sprint 2 exit:
- Apply migration 029 on a real development database.
- Run a real Duffel test-token search and order; save sanitised response fixtures and confirm the actual passenger/document/ticket response shapes.
- Complete the application/UI rehearsal. The current app does not yet collect child/infant ages in its flight search form.
- Confirm the Duffel simulated order and ticket documents can be polled through TAPI and uploaded through the existing booking-document workflow.

No real customer payment is collected in this test-mode flow. The PSP, approval-bound FX quote, treasury and live-order controls are Sprint 4/8 gates.

## Sprint 3 — Supplier events and cancellation support (code implemented; external rehearsal outstanding)

Implemented:
- Raw-body `/webhooks/duffel` endpoint mounted before JSON middleware; timestamped HMAC-SHA256 signature verification, five-minute freshness window and constant-time comparison.
- Migration 030 for encrypted webhook inbox, event-ID deduplication, processing leases/retries and persisted cancellation quotes.
- `npm run duffel:webhooks -- --loop` worker for durable asynchronous processing; it ignores live-mode events while live booking remains locked.
- Order creation success/failure and order updates trigger safe supplier-state reconciliation. Airline-initiated schedule changes are recorded for support review. Supplier payment events never alter TAPI customer-payment state.
- Consultant-driven two-step cancellation: supplier quote is persisted with refund amount/currency/recipient/expiry, then a separate idempotent confirmation endpoint confirms the exact quote. Ambiguous results escalate to reconciliation; no blind retry.
- Supplier refund to Duffel's payment source is distinct from refunding the TAPI customer. Customer PSP refund remains Sprint 4.

Still required for Sprint 3 exit:
- Apply migration 030 to a real development database.
- Create a Duffel test-mode webhook endpoint, securely configure its one-time signing secret and verify ping/event delivery over deployed HTTPS.
- Run real order-created, schedule-change and cancellation-quote/confirmation rehearsals; retain sanitised event fixtures.
- Verify webhook redelivery, duplicate event handling, out-of-order events, worker restart/retry and dead-letter operations.
- Confirm actual Duffel cancellation response shape and supported cancellation availability for test orders.

Voluntary ticket changes remain out of pilot; route through support desk and supplier dashboard.

## Sprint 4 — NGN payment, FX and supplier treasury

**Implemented in Sprint 4 code (external configuration and rehearsal still pending):**
- Added an authenticated FX quote API with short-lived, exact-amount quotes. Static rates are development-only and refused in production; a production market-rate source is not yet selected.
- Added exact offer + amount binding, NGN conversion, configured markup and service-fee inclusion, buffer, expiry and single-use consumption. Foreign-currency approvals now require the exact acknowledged NGN total and are atomically bound to the consumed FX quote.
- Added migration 031 for append-only supplier charges/refunds/fees/FX adjustments and an append-only supplier float movement register.
- Added admin-only treasury endpoints for recording float movements and supplier ledger entries, reading recorded float, and an opt-in Duffel pre-booking funds guard. This register is not represented as a live Duffel balance API.
- Updated the traveller approval UI to fetch and display the NGN total, markup, service fee, FX rate and expiry before approval.

**Paystack implementation added after the original Sprint 4 build:**
- Paystack is the selected Nigerian customer-collection provider. The provider adapter supports NGN checkout initialization, server-side transaction verification, current and legacy webhook signatures, and deterministic refund references.
- Foreign-currency bookings require a consumed NGN FX quote and exact customer approval before Paystack checkout; NGN-native bookings can be paid directly in NGN.
- Charge success is fulfilled only after a signed webhook and Paystack Verify Transaction agree on reference, status, amount and currency.
- Paystack refunds are asynchronous. TAPI records a refund request and waits for `refund.processed` before marking the payment refunded, order cancelled or bookings refunded. Failed refunds remain visible for support.
- Migration 032 adds durable Paystack refund tracking. The mock remains the default unless Paystack is explicitly enabled in server configuration.

**Still required before Sprint 4 exit / any real customer collection:**
- Configure Paystack test keys and `whsec_` webhook signing secret; apply migrations 029–032 and rehearse test checkout, charge verification, webhook retries, and refund lifecycle against the Paystack dashboard.
- Add a complete browser/device checkout UI; current work provides the backend checkout URL/API flow.
- Select a production FX market-rate source and verify its freshness, executable rate, outage behaviour and reconciliation process. `FX_STATIC_RATES` is never a production source.
- Define and approve the commercial markup/service-fee policy, FX buffer, customer payment model and charge-first vs hold-then-pay sequence. Current defaults remain zero markup and zero flat fee; configured values are captured in each quote.
- Apply migrations 031–032 to a development database; rehearse quote expiry, approval mismatch, single-use concurrency, treasury movements, idempotent ledger posting and low-float rejection.
- Establish float thresholds and top-up approvals with treasury. Do not assume a Duffel balance-read API exists.
- Reconcile Paystack collections, customer refunds, supplier charges/refunds and FX deltas per booking.

## Sprint 5 — Multi-supplier discovery and booking orchestration

**Code implemented; database, supplier and browser acceptance pending.** See `docs/MULTI_SUPPLIER_DISCOVERY_SPRINT_2026-11-27.md`.

Implemented:
- `POST /v1/flights/search/multi` fans out concurrently to configured suppliers; `GET /v1/flights/search/multi/:groupId` independently polls each supplier and returns partial results.
- Migration 033 adds a search-group envelope and per-supplier status records while preserving the existing supplier-specific `searches` and `offers` records.
- LetsFG MCP remains the default search-only provider. Duffel is included only when explicitly enabled in test mode. Legacy LetsFG is opt-in; Tiqwa and Nigerian domestic scaffolds are excluded.
- Every offer retains supplier provenance, original offer reference, expiry, price/currency and a booking-capability indicator. The existing booking executor continues to use the selected offer's original supplier code.
- Equivalent itineraries are annotated, not collapsed. Offers from different suppliers remain separately selectable because fare conditions and baggage may differ.
- Ranking is cheapest-first only within the same currency. Discovery does not invent an FX conversion or NGN total.
- Partial supplier failures are isolated and visible in the UI; offers distinguish consultant-assisted search-only results from Duffel test-mode booking.

Still required for Sprint 5 exit:
- Apply migration 033 to a development PostgreSQL database.
- Run concurrent LetsFG MCP and Duffel test searches with real credentials and compare returned itinerary/fare shapes.
- Verify mixed-currency ranking, duplicate itinerary annotation, partial failure, all-supplier failure, expiry and selected-offer supplier preservation through the booking flow.
- Complete web production build and browser/device acceptance.
- Add further suppliers only after their API, route coverage and commercial readiness are verified.

## Sprint 6 — AI assistant and customer journey

- Use Gemini Free (`gemini-3.8-flash`) as selected default; `GEMINI_API_KEY` stays server-side and `GEMINI_FREE_TIER_DATA_USE_ACKNOWLEDGED=true` is required. Keep model-provider abstraction for future switching.
- Verify model factory, agent loop, tool allowlist, trip context, conversation persistence, timeout and daily usage limits in a deployed environment.
- Assistant can explain itineraries, compare offers, collect missing preferences, prepare trips and hand off to an agent.
- Assistant must not claim a flight is booked, paid or ticketed unless the booking state and evidence support that claim.
- Add end-to-end tests for tool failures, supplier outages, stale offers, payment approval boundaries and human handoff.

## Sprint 7 — Operations, security and pilot deployment

- Complete production configuration and secret management; rotate any development credentials.
- Verify PostgreSQL migrations 001–037 on a clean database (migration 037 repairs the trip-item status CHECK; pay-first DB tests must pass in PostgreSQL 16 CI) and backup/restore rehearsal.
- Configure TLS, CORS allowlist, trusted proxy, rate limits, audit logging, request IDs, health/readiness, graceful shutdown and process supervision.
- Verify PII/passport encryption, just-in-time decryption, log redaction, retention/deletion and privacy notice / processor terms.
- Run full CI, API integration, web UI tests, browser/device acceptance and accessibility pass.
- Run operations rehearsal: ambiguous booking, low Duffel float, supplier outage, PSP webhook replay, refund failure, airline schedule change and account recovery.
- Add monitoring for search latency, booking success, ticketing-pending age, reconciliation backlog, webhook lag, PSP refunds, float and support queue age.

## Sprint 8 — Controlled pilot launch gate

**Business gates**
- Written Duffel confirmation of Nigerian entity onboarding, supported Balance currencies/funding route, live account activation, target airline/route coverage, pricing, idempotency semantics and rate limits.
- Approved PSP, fee schedule, FX/treasury process, float target and authorised top-up approvers.
- Approved supplier contract, data-processing terms, customer terms, cancellation/refund policy and privacy notice.

**Technical gates**
- All Sprint 1–7 acceptance tests pass on the release commit.
- Duffel test-mode booking and recovery rehearsal passes; no booking path is enabled before this.
- Live coverage probe is read-only and records target routes (LOS/ABV domestic, West Africa and selected international routes).
- Feature flags, per-agency limits, max order value, daily order/spend caps, route allowlist and global Duffel kill switch are verified.
- First live smoke booking/cancellation is conducted by the team under dual control, only after all business gates pass.

**Launch scope**
- Pilot only with a small, named set of agencies and routes supported by live coverage.
- LetsFG MCP search and consultant-assisted fulfilment remain available as fallback.
- Duffel bookings are enabled only for verified bookable offers and after explicit traveller approval/payment.
- No hotel/Stays booking, voluntary ticket changes, unsupported domestic routes or automated supplier retry on ambiguous outcomes in MVP.

## Known blockers / decisions still required

1. Duffel legal entity eligibility in Nigeria and currencies/funding method for Duffel Balance.
2. Duffel live route/airline coverage, especially Nigerian domestic and West Africa.
3. Customer PSP selection and sandbox credentials.
4. Charge-first vs hold-then-pay based on verified offer payment requirements.
5. Service fee, minimum order value, FX buffer, float size and top-up approvers.
6. Child/infant age collection in the TAPI search UI: form inputs added 2026-11-30 (unbuilt; needs web build and browser acceptance).
7. Live Duffel test-mode API response fixtures and confirmed offer-search completion behaviour.
8. Gemini API key, Free-tier data-use/privacy acceptance and deployed synthetic-data assistant smoke test.

## Release rule

A sprint can be code-complete while the MVP remains not launch-ready. TAPI is pilot-launch-ready only when the technical tests and external business/compliance gates above are evidenced. No test token, mocked PSP, static FX rate or unit test is a substitute for live activation evidence.
