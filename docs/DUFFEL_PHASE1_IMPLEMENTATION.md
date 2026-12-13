# Duffel integration — Phase 1 and Phase 2 implementation status

## Phase 1: test-mode search

Implemented: v2 client, strict test/live token-prefix validation, search request mapping, cursor pagination, offer normalisation, registry opt-in and search-only default. LetsFG MCP remains the default search provider.

## Phase 2: test-mode booking lifecycle

Implemented in this sprint:
- explicit offer revalidation before a booking row is created;
- a second offer revalidation immediately before order creation;
- exact price and currency comparison; changed prices are rejected for fresh approval;
- passenger ID binding to the IDs returned in Duffel offers;
- child/infant age capture for Duffel search, with age verification against the booked passenger's date of birth;
- passenger-specific email and E.164 phone validation;
- passport document mapping only when the offer requires identity documents;
- encrypted passport-number retrieval from the traveller profile just in time for fulfilment;
- Duffel instant order creation using the prepaid Balance payment type in test mode;
- TAPI submission key sent as an Idempotency-Key and stored in order metadata, without assuming Duffel's idempotency guarantees;
- order polling and evidence-aware states: PNR alone is `ticketing_pending`; PNR plus electronic ticket evidence is `confirmed`; missing PNR is `needs_attention`;
- Duffel order creation timeout set to 130 seconds, consistent with Duffel's response-handling guidance.

### Safety gates

- `DUFFEL_ENABLED=true` is required to construct the supplier.
- `DUFFEL_ENVIRONMENT` must remain `test`.
- `DUFFEL_ACCESS_TOKEN` must have the `duffel_test_` prefix.
- `DUFFEL_TEST_BOOKING_ENABLED=true` is additionally required before the adapter advertises `bookable=true`.
- Live booking remains blocked in the registry. No PSP collection, FX approval binding, treasury float register or live Duffel Balance funding has been implemented by this sprint.
- Cancellation remains disabled. A human must not infer a cancellation/refund from an order state alone.

### Local configuration

```dotenv
DUFFEL_ENABLED=true
DUFFEL_ENVIRONMENT=test
DUFFEL_ACCESS_TOKEN=duffel_test_REPLACE_WITH_YOUR_TOKEN
DUFFEL_BASE_URL=https://api.duffel.com
DUFFEL_TEST_BOOKING_ENABLED=true
FLIGHT_SUPPLIER_CODE=duffel
```

Do not commit real tokens. Never set `DUFFEL_TEST_BOOKING_ENABLED=true` in a live deployment.

### External verification still required

Run a real Duffel test-token search and test order, capture sanitised response fixtures, and confirm the actual passenger/document/ticket response shapes. Automated tests use fixtures and do not prove account access, airline inventory, or live readiness.
