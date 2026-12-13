# Sprint 5 — Multi-Supplier Discovery and Booking Orchestration

**Implementation status:** code implemented; database, supplier and browser acceptance pending.

## Supplier policy

- LetsFG MCP remains the default flight-search provider and remains search-only. Each search uses the signed-in traveller's own LetsFG connection.
- Duffel is an optional second search provider. It is included only when `DUFFEL_ENABLED=true` and `DUFFEL_ENVIRONMENT=test`; booking remains independently gated by `DUFFEL_TEST_BOOKING_ENABLED=true`.
- Legacy LetsFG Developer API search is excluded unless `LETSFG_LEGACY_DEVELOPER_API_ENABLED=true`.
- Tiqwa and Nigerian domestic adapters are deliberately excluded: their current adapters are scaffolds, not verified production search integrations.

## Architecture

- `POST /v1/flights/search/multi` creates a flight-search group and fans out concurrently to configured suppliers.
- `GET /v1/flights/search/multi/:groupId` polls each child search independently, persists offers through the existing supplier-specific search and offer tables, and returns partial results when one supplier fails.
- Migration `033_multi_supplier_discovery.sql` adds the orchestration group and per-supplier status records. Existing `searches`, `offers`, offer IDs, supplier refs and booking executor remain the source of truth for each supplier.
- Every returned offer carries `supplierCode`, `bookable`, and `supplierSandbox`. Offers are never re-keyed to another supplier.
- Equivalent itineraries are identified using segment airports, departure/arrival timestamps and flight number. Equivalent offers are not collapsed; supplier fare rules, baggage and price differences remain visible.
- Prices are ranked only within the same currency. No FX conversion or implied NGN total is calculated by discovery.
- One supplier's failure does not erase another supplier's completed results. Client-visible failure messages are generic; internal provider errors are not returned in the API response.

## Configuration

```env
# Default: LetsFG MCP only. Add Duffel only after its test token is configured.
MULTI_SUPPLIER_CODES=letsfg_mcp,duffel
LETSFG_MCP_SEARCH_ENABLED=true
DUFFEL_ENABLED=true
DUFFEL_ENVIRONMENT=test
DUFFEL_TEST_BOOKING_ENABLED=false
```

If `MULTI_SUPPLIER_CODES` is omitted, the service defaults to `letsfg_mcp`. A configured supplier that is disabled or misconfigured is isolated as a failed supplier result while other enabled suppliers can still return offers.

## API response behaviour

- `processing`: at least one supplier search is still processing.
- `completed`: at least one supplier completed; the `suppliers` array shows failures or successes individually.
- `failed`: all configured supplier searches failed.
- Each offer retains the existing TAPI `offerId`, supplier provenance, supplier offer ref in its private persisted payload, price/currency and expiry.

## Booking and payment safety

- Existing offer-to-booking route continues to load the exact supplier code from the selected offer row. The orchestrator does not route an offer through a different supplier.
- `bookable=false` offers remain addable to a trip for consultant-assisted fulfilment but cannot be booked through the automated supplier booking executor.
- Duffel test booking still requires its separate test-only flag. Search aggregation does not unlock live booking.
- Customer Paystack payment remains independent from supplier booking confirmation and ticket issuance.
- FX conversion is not performed in the search aggregator. The existing approval-bound FX quote flow remains mandatory where relevant.

## Validation still required

1. Apply migration 033 to a development PostgreSQL database.
2. Confirm LetsFG OAuth/MCP connected-account search using a real connected test user.
3. Configure Duffel test token and run the same route/date/passenger search through both suppliers.
4. Test partial supplier timeout/failure, all-supplier failure, duplicate itineraries, mixed currencies and expired offers.
5. Verify the selected offer retains its supplier through add-to-trip, approval, booking and reconciliation.
6. Build the web client and run browser/device acceptance.

No real booking, payment, FX conversion or live supplier request is performed by the code validation suite.
