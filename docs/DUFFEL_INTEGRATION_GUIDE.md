# Duffel integration: step-by-step build and implementation guide for TAPI

Status: plan, nothing built yet. Written 23 November 2026 against the current tapi-next code (migrations 001–028) and Duffel's public documentation. Items marked **[verify]** could not be confirmed from public sources and must be checked in Duffel's test mode, your dashboard, or with Duffel directly before you commit money or promises.

---

## 1. Why Duffel changes the plan

Duffel is a flight (and hotel "Stays") selling API: search, book, pay, cancel and change through one REST API. Unlike LetsFG-over-MCP (search only) it can **book**, which resolves the biggest open decision in the project, *who pays the supplier*:

| Open decision | With Duffel |
|---|---|
| Who pays the supplier? | **TAPI pays Duffel from a prepaid Duffel Balance** (a wallet funded by bank transfer). Customers pay TAPI through a payment provider (PSP) you choose. TAPI is the merchant; there is no per-traveller supplier account. |
| Customer card payments | Duffel's own card product (Payment Intents) is **not accepting new customers** and Duffel Links is limited to countries where Duffel Payments is supported. Plan on your own PSP (e.g. Paystack or Flutterwave for NGN). |
| Hold vs pay now | Orders can be **instant** (paid immediately) or **hold** (airline-dependent: reserve now, pay later via the Payments API). Hold fits TAPI's "approve, then pay, then ticket" flow and removes float risk where the airline allows it. |
| Ticketing accreditation | Duffel sells under its own accreditation ("managed content"); you may also use your own IATA/ARC accreditation. You do not need your own IATA accreditation to start. |

What it does **not** change: TAPI stays the system of record for approvals, idempotency, one-live-booking-per-offer, the ledger, settlement, FX quotes, the attention queue and the support desk. Duffel becomes one more `FlightSupplier` behind the existing abstraction.

## 2. Verified facts (and what is still unknown)

| Topic | What the public docs say | Confidence |
|---|---|---|
| Base URL and headers | `https://api.duffel.com`; `Authorization: Bearer <token>`; `Duffel-Version: v2`; `Accept: application/json`. Test and live use the **same API**; only the token differs. | high |
| Tokens | Test tokens start `duffel_test_` and only see test-mode data; live tokens appear after account activation. Test balance is unlimited; bookings use Duffel's simulated airlines. | high |
| Core flow | `POST /air/offer_requests` (slices, passengers, cabin) → list `GET /air/offers?offer_request_id=…&sort=total_amount` → optional re-price `GET /air/offers/{id}` → `POST /air/orders` with `selected_offers`, `passengers`, `payments`. | high |
| Order types | `type: "instant"` with `payments: [{type:"balance", currency, amount}]`, or `type: "hold"` then pay later with `POST /air/payments` (hold availability depends on airline) | high / hold details **[verify]** |
| Batch (long-poll) search | `batch_offer_requests` stream offers as they arrive; expire after one minute | high |
| Cancellations | two-step: create `order_cancellations` (returns a refund preview), then confirm | high |
| Changes | `order_change_requests` → change offers → confirm; airline schedule changes arrive as webhooks | high |
| Webhooks | `X-Duffel-Signature: t=<unix>,v1=<hex>`; `v1` = HMAC-SHA256 of `"<t>.<raw body>"` keyed with the secret string **as returned (not base64-decoded)**. Events include `order.created`, `order.creation_failed`, `order.airline_initiated_change_detected`, `order_cancellation.confirmed`, `payment.succeeded`, `ping.triggered`. Retries can duplicate; dedupe on the event id / `idempotency_key`. | high |
| Pricing | Per confirmed order fee (public pricing shows about **$3**), **1% of order value** for managed content, about **$2** per paid ancillary, an excess-search fee beyond a **1,500 : 1** search-to-book ratio (about $0.005 per search), and an **FX margin** when a currency conversion is needed. Billed monthly. | medium: confirm on duffel.com/pricing and in your agreement |
| Go-live | Verification (KYC/KYB) of the business, then live tokens; to pay for flights you **top up Duffel Balance by bank transfer** (hours to days, longer if international). Low-balance notifications exist. The balance is advertised for businesses in "over 20 countries". | medium. **Is Nigeria supported for your entity? [verify first]** |
| Idempotency | Duffel client libraries send an `Idempotency-Key` header on every POST, but Duffel's documentation does not clearly describe how it treats a repeated key. | **Do not rely on it.** TAPI's own pre-intent and recovery stay mandatory. |
| Airline coverage | 300+ airlines (LCC, NDC, GDS); Duffel lists Ethiopian Airlines as sellable. Whether **Air Peace, Arik, Ibom Air, United Nigeria, Kenya Airways, ASKY, Africa World Airlines** are available is **unknown**. | **[verify with a live search or Duffel's team before building further]** |
| Balance API | No public way found to read your balance programmatically. | **[verify]**; plan a float register in TAPI |
| Stays (hotels) | Duffel also sells hotel stays (search, quote, book). | medium; terms and Africa coverage **[verify]**; a later phase |

**Two gating questions to answer before any code beyond the test-mode adapter:** (1) can your legal entity onboard and fund a balance, and (2) does live inventory cover the routes you care about (ABV/LOS domestic, West Africa, LOS/ABV to LHR, DXB, ADD, NBO, JNB)? Open the dashboard, request live access, and ask Duffel for the airline list for those routes in writing.

---

## 3. Target design

```
Traveller / consultant (web, later WhatsApp)
   -> TAPI API  -> search fan-out -> [LetsFG MCP (search only)] [Duffel (search + book)]
   -> trip -> approval (price-bound, single use) -> customer pays TAPI via PSP (NGN)
   -> booking executor (existing: idempotent, one-live-booking, fail-safe) -> DuffelAdapter.book
   -> Duffel order (paid from Duffel Balance, USD/GBP/EUR) -> airline
   <- webhooks (order.created, schedule change, cancellation) -> outbox -> ops queue / notifications
Money: customer PSP charge (NGN) -> TAPI ledger -> supplier-side ledger entries -> treasury tops up Duffel Balance by bank transfer
```

Two money models; the guide assumes **A** for the pilot and keeps **B** as the upgrade:
- **A. Charge first, then book.** The PSP charges the customer, then TAPI creates an *instant* order from the float. If booking definitively fails, TAPI refunds. Simple, and it fits the existing "captured then refund" settlement path. Cost: you need float in Duffel Balance and you carry the refund obligation.
- **B. Hold, then pay.** For offers whose airline allows a hold (Duffel offers carry payment requirements **[verify the field names in test mode]**), create a *hold* order, collect the customer's money, then pay the order. Lower float risk; a deadline applies (`payment_required_by`).

---

## 4. Step by step

Sizes: **S** (hours to a day), **M** (a few days), **L** (a week or more). Every step lists the acceptance test that proves it.

### Phase 0: Business and account (start now; runs in parallel with Phase 1)
1. **Create a Duffel account and a test token** (S). Store it as `DUFFEL_ACCESS_TOKEN` in the secret manager, never in the repo. *Accept:* `GET /air/airports` or a test offer request returns data.
2. **Request live access and ask the two gating questions** (M; Duffel's timeline). Provide business documents for verification. Ask Duffel in writing: supported countries for your entity, Balance funding rules (currencies, bank details, minimum, speed), airline coverage for your routes, hold-order availability, idempotency behaviour on `POST /air/orders`, rate limits, and whether a balance read API exists. *Accept:* written answers filed in `docs/`.
3. **Commercial model** (M). Build a per-order margin sheet: Duffel fee (about $3 + 1% + any FX margin) + PSP fee + FX buffer + payment-failure and refund risk vs your service fee. Decide the TAPI fee. *Accept:* a number for the minimum viable service fee per order.
4. **Choose the customer PSP** (M). Needs NGN card/transfer collection, webhooks, refunds. It will implement the existing `PaymentProvider` interface (`createCheckout`, `verifyWebhook`, `parseWebhookEvent`, `refund`; automatic capture). *Accept:* sandbox account and a decision recorded.
5. **Treasury process** (M, with your bank and an adviser). How NGN revenue becomes USD/GBP/EUR in Duffel Balance: authorised bank, FX rules, timing (top-ups take hours to days), float size for N days of sales, who approves top-ups. Take advice on Nigerian FX and tax rules. *Accept:* a one-page SOP and a float target.
6. **Legal and privacy** (M). Duffel services agreement and data-processing terms (passport data goes to Duffel as a processor), consumer terms (refunds, changes, fare conditions), privacy notice update. *Accept:* signed or approved documents.

### Phase 1: Test-mode adapter, search only (M)
1. **Config and guards.** New env: `DUFFEL_ENABLED`, `DUFFEL_ACCESS_TOKEN`, `DUFFEL_ENVIRONMENT=test|live`, `DUFFEL_BASE_URL` (default official), `DUFFEL_WEBHOOK_SECRET`. Refuse to start if the token prefix (`duffel_test_` / `duffel_live_`) does not match `DUFFEL_ENVIRONMENT`. *Accept:* unit test for the mismatch refusal.
2. **`src/services/duffelClient.js`** (M). One function per call: headers above, a timeout per call (search 25 s, booking 60 s; note the API's global 30 s request timeout), JSON handling, **error mapping** from Duffel's error schema to TAPI's classes:

   | Duffel outcome | TAPI class |
   |---|---|
   | `validation_error`, `invalid_state` (offer expired/gone), airline rejection on create | **definitive failure** (nothing booked) |
   | `authentication_error`, 4xx before any processing | definitive, and page the operator (config problem) |
   | `rate_limit_error` (429) | not created; safe to retry later |
   | timeout, connection drop, 5xx, unparseable body **on `POST /air/orders` or payments** | **ambiguous** → `reconciliation_required` (existing path) |

   Never log the token, passenger data or full responses; log request ids and counts. *Accept:* table-driven unit tests for every row.
3. **`src/services/adapters/duffelFlightAdapter.js`** implementing `FlightSupplier` (extend the existing contract test). Capabilities: `bookable: true`, `asyncBooking: false` (orders are created synchronously), `reserveThenTicket: true` (**[verify]** whether ticket numbers can arrive after the order), `offerValidation: "explicit"`, `lookupByKey: false` (until Phase 5 proves otherwise), `supportsCancel: true`.
4. **`search(criteria, ctx)`:** map TAPI criteria to slices (`origin`, `destination`, `departure_date`; add the return slice for round trips), passengers (`adult`, children by age, infants), `cabin_class` (`economy|premium_economy|business|first`; TAPI's `premium` maps to `premium_economy`), `return_offers: false`. Reference format `duffel:<offer_request_id>`.
5. **`pollSearch(ref)`:** list offers (`sort=total_amount`, `limit=50`, follow `after` cursors). Whether a listing right after creation is complete or partial **[verify in test mode]**. Reuse the age-aware poll state machine already written for LetsFG (hold partial snapshots while young; settle when stable or old; bounded timeout). Consider batch offer requests later for streaming.
6. **Normaliser:** Duffel offer → TAPI offer: id, airline (`owner`), `total_amount` and `total_currency` **exactly as given**, base/tax split, segments (origin, destination, `departing_at`, `arriving_at`, marketing carrier + flight number, aircraft, duration), baggage allowances, fare conditions (change/refund allowed and penalties), `expires_at`, passenger ids, payment requirements. Prices may be in the airline's currency; never convert silently (the FX quote engine converts for the customer). Clamp supplier text. *Accept:* fixtures from Duffel's API reference and from real test-mode responses; a test that no field is invented.
7. **Registry:** `duffel` in `KNOWN_FLIGHT_SUPPLIERS`, enabled only with the env flag; default stays as is. *Accept:* contract test passes; `bookable` true.

**Phase 1 exit:** a test-mode search returns normalised offers in the Find flights screen.

### Phase 2: Passengers, revalidation and booking in test mode (L)
1. **Passenger mapping.** TAPI traveller → Duffel passenger: `id` (from the offer's passenger list), `title` (`mr|ms|mrs|miss|dr`), `gender` (`m|f`), `given_name`, `family_name`, `born_on`, `email`, `phone_number` (E.164), `identity_documents` for international/regulated routes (type `passport`, `unique_identifier`, `issuing_country_code`, `expires_on`), infants linked to an adult. Decrypt passport data **just in time inside the adapter**, pass it only in the HTTPS request body, never log it. Validate completeness *before* creating any booking row. *Accept:* tests that logs/errors never contain document numbers; incomplete data is rejected up front with a clear message.
2. **`validateOffer(ref)`:** re-price via `GET /air/offers/{id}`; compare to the approved price using the existing approval tolerance; refuse if expired or gone (`OFFER_EXPIRED`, `PRICE_INCREASED`). The booking executor must call it **after** payment capture and **before** the order (extend the executor; today it does not call `validateOffer` for explicit suppliers). *Accept:* tests for price up, price down, expired.
3. **`book(...)`:** `POST /air/orders` with `type: instant`, `selected_offers`, `passengers`, `payments: [{type: "balance", currency: offer.total_currency, amount: offer.total_amount}]`, and `metadata` carrying `tapi_booking_id` and the submission key. Send `Idempotency-Key` = the server-owned submission key as a courtesy, but **do not depend on it**. Existing protections stay: intent saved before the call, fail-safe classification, atomic acceptance, one live booking per offer.
4. **Evidence rule for confirmation.** `confirmed` needs the order's `booking_reference` (PNR) **and** proof of ticketing (documents/ticket numbers) when the airline issues them; a PNR without tickets maps to `ticketing_pending` and is completed by polling `GET /air/orders/{id}` and by webhook. *Accept:* tests for PNR-only, PNR+tickets, and missing PNR (→ attention, never confirmed). **[verify]** exact field names in test mode.
5. **State mapping:** order created and ticketed → `confirmed`; created, tickets pending → `ticketing_pending`; definitive error → `failed`; ambiguous → `reconciliation_required` (case opens in the attention queue). *Accept:* failure-injection tests in the style of `tests/unit/failureScenarios.test.js`: timeout after the order was created (R04), 5xx, expired offer between approval and order (R09), price change (R10), double click (R05).
6. **Sandbox rehearsal:** book against Duffel's simulated airline in test mode end to end through the UI: search → trip → approval → (mock PSP) → order → confirmation → document upload.

**Phase 2 exit:** a full test-mode booking, with every failure scenario covered by a test.

### Phase 3: Webhooks and post-booking (M)
1. **`POST /webhooks/duffel`** mounted like the WhatsApp/payment webhooks (raw body, before `express.json`, outside the `/v1` limiter): parse `X-Duffel-Signature`, build `"{t}.{raw}"`, HMAC-SHA256 with the secret string as-is, constant-time compare, reject stale timestamps (for example older than 5 minutes), 200 fast. Store the raw event (encrypted) in a new `supplier_webhook_events` table with a unique `(provider, event_id)`; a worker (loop mode, like the WhatsApp ones) processes it. *Accept:* signature, replay, duplicate and out-of-order tests.
2. **Event handling:** `order.created` → attach evidence/tickets and confirm; `order.creation_failed` → definitive failure; `order.airline_initiated_change_detected` → open an attention case ("airline changed the schedule") and notify the traveller; `order_cancellation.confirmed` → continue the refund; `payment.succeeded` → reconcile. Always idempotent. *Accept:* each handler tested with fixtures.
3. **Cancellations:** consultant-driven first. Create the cancellation (get the refund preview: refund amount and destination), show it, confirm only with explicit consultant action, then feed the existing refund state machine and settlement (customer refund = supplier refund less non-refundable amounts and TAPI policy). *Accept:* a test-mode cancel end to end; refund never exceeds the refundable balance (existing guard).
4. **Changes** (voluntary changes by the traveller): out of pilot scope; handle through the support desk and the supplier's dashboard at first.

### Phase 4: Money (L; mostly TAPI work, not Duffel work)
1. **PSP adapter** implementing `PaymentProvider`; webhook verification; automatic capture; refunds. Replace the mock provider in the pilot environment.
2. **FX in orders.** The engine and quote table exist but are not wired into order creation or approval. Wire them: quote supplier cost (Duffel `total_currency`) into the customer's NGN price with the buffer; the **approval binds the quote id**; consume the quote at order creation; a changed supplier price or expired quote requires new consent. Close the "approval not bound to quote" gap from the gap matrix. *Accept:* tests that an old approval cannot be reused after a price or quote change.
3. **Supplier-side ledger.** Extend `ledger_entries.kind` (new migration) with `supplier_charge` (order paid from Duffel Balance), `supplier_refund`, `supplier_fee` (Duffel order fee and managed-content percentage, booked when invoiced) and `fx_adjustment`. Every booking's "who owes whom" then reconciles: customer money in (PSP) vs supplier money out (Duffel). *Accept:* a reconciliation query that shows zero unexplained difference per booking.
4. **Float controls.** Because no balance API is confirmed **[verify]**, keep a float register in TAPI (top-ups in, supplier charges out) with alerts at thresholds; refuse new orders when the register says the float cannot cover the offer; set Duffel's low-balance notification too. *Accept:* an order is refused (and the traveller told "booking is temporarily unavailable, a consultant will help") when the float is short, rather than failing at the airline.
5. **Settlement rules** stay as built: hold while ambiguous; capture/refund based on confirmed bookings; escalate what the provider cannot do.

### Phase 5: Make recovery authoritative (M)
The crash-window recovery today escalates to a human unless the supplier supports `lookupByKey`. With `metadata.tapi_booking_id` on every order, test in test mode whether orders can be listed and filtered or scanned by creation time. If a bounded scan of orders created since the submission started reliably finds or excludes the booking, implement `findBookingByKey` and set `lookupByKey: true`. If not, keep escalation. Also test: does a repeated `Idempotency-Key` return the original order, or create a second one? Record the answer in this document. *Accept:* a documented result and a test for whichever behaviour is real.

### Phase 6: Multi-supplier search (M)
Today a search runs against one default supplier. With LetsFG (search-only) and Duffel (bookable), add a small orchestrator: one TAPI search fans out to the enabled suppliers, results merge with provenance (`supplier`, price, bookable flag), cheapest-first, and the UI marks offers a consultant must book manually. Keep per-supplier failures isolated (one down ≠ search down). *Accept:* tests for partial failure and for merged ordering.

### Phase 7: Pilot hardening and go-live
1. **Feature flags and limits:** per-agency enable, max order value, daily order and spend caps, optional route/airline allowlist from the coverage probe, kill switch (`DUFFEL_ENABLED=false` stops new bookings instantly, leaves read access).
2. **Dual control for the first live orders:** consultant presses "Book through Duffel" after the traveller's approval and payment; a second person approves the first N orders.
3. **Live read-only coverage probe** (after activation): a script that runs real searches for your target routes and reports airlines and prices without booking.
4. **Live smoke order:** one real, low-value, refundable-or-changeable ticket booked and cancelled by the team, before any customer.
5. **Monitoring:** order success rate, ambiguous count, ticketing-pending age, float level, webhook lag, refund backlog, attention-queue age.
6. **Runbook:** ambiguous order (look up in the Duffel dashboard by the TAPI booking id), airline schedule change, failed refund, low float, Duffel outage.

---

## 5. Code and data map (indicative)

```
src/services/duffelClient.js             HTTP, headers, timeouts, error mapping
src/services/adapters/duffelFlightAdapter.js   FlightSupplier implementation
src/services/duffelMapping.js            offer/passenger/order mapping (pure, fixture-tested)
src/services/duffelWebhook.js            signature check + event parsing (pure)
src/routes/duffelWebhook.routes.js       raw-body webhook endpoint
src/scripts/processSupplierEvents.js     worker (loop mode)
src/services/supplierSearchOrchestrator.js   multi-supplier fan-out (Phase 6)
src/db/migrations/029_supplier_webhook_events.sql
src/db/migrations/030_supplier_ledger_kinds.sql   supplier_charge / supplier_refund / supplier_fee / fx_adjustment
src/services/pspAdapter*.js              customer PSP (Paystack/Flutterwave)
tests/unit/duffel*.test.js               client, mapping, adapter, webhook, failure scenarios
scripts/duffel-coverage-probe.js         live read-only route/airline coverage report
docs/                                    Duffel answers, float SOP, runbook
```

Environment: `DUFFEL_ENABLED`, `DUFFEL_ENVIRONMENT`, `DUFFEL_ACCESS_TOKEN`, `DUFFEL_WEBHOOK_SECRET`, `DUFFEL_BASE_URL`, `DUFFEL_MAX_ORDER_VALUE`, `DUFFEL_DAILY_ORDER_CAP`, plus PSP keys. All secrets through the secret manager.

## 6. First week, concretely

1. Day 1: create the Duffel account; create a **test** token; run a raw test-mode search and order with `curl` (offer request → offers → order with `type: instant` and a `balance` payment) to learn the real response shapes. Save the responses as fixtures.
2. Day 1–2: email Duffel the Phase 0 questions; request live access.
3. Day 2–4: build `duffelClient` and the mapping with fixtures; write the error-classification tests first.
4. Day 4–5: adapter search and poll; Find flights shows test offers.
5. Week 2: passengers, revalidation, booking, failure tests, test-mode rehearsal.
6. In parallel, start the PSP and treasury decisions: they are the longest lead times.

## 7. Risks and what to watch

- **Coverage may be thin for domestic Nigeria and West Africa.** If so, Duffel serves international and Ethiopian/Kenyan routes while a regional source (for example Tiqwa, still unverified) covers domestic. Decide with the coverage probe, not assumptions.
- **Float and FX risk.** You pay the airline from a prepaid USD/GBP/EUR balance while collecting NGN, so price quotes, buffers, top-up delays and customer chargebacks all create exposure. The FX engine and ledger help; treasury discipline is the real control.
- **Ticketing latency and airline-initiated changes** produce traveller-facing states ("reserved, ticket pending") that must never be shown as "booked".
- **Idempotency is unproven**, so ambiguous outcomes route to a person until Phase 5 shows otherwise.
- **Duffel fees vs your margin**: a $3 order fee, 1% managed content and an FX margin matter on cheap domestic fares.
- **Data protection:** passport data leaves TAPI for Duffel; document the processor relationship and keep the vault and log-redaction rules.
- **Search ratio:** the excess-search fee applies beyond 1,500 searches per booking; cache nothing you should not, but avoid wasteful polling and test-mode bots.

## 8. Decisions needed from you

1. Is your entity eligible to open and fund a Duffel Balance, and in which currencies?
2. Which PSP for NGN collection?
3. Charge-first (model A) for the pilot, accepting the float, or wait for hold orders where available (model B)?
4. The service fee and minimum order value that clear the Duffel, PSP and FX costs.
5. Float size and who approves top-ups; who owns the treasury SOP.
6. First routes to open (suggest international routes and Ethiopian first until domestic coverage is proven).
7. Do you want Duffel **Stays** evaluated as the hotel source after flights?
