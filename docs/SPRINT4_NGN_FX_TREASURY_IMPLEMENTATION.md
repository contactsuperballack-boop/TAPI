# TAPI Sprint 4 — NGN FX and supplier treasury implementation

**Date:** 26 November 2026  
**Status:** Backend and web code implemented; database/provider/treasury rehearsal pending.

## Implemented

### FX quote API

- `POST /v1/fx/quotes` creates an agency-scoped, short-lived quote for an exact supplier amount and offer ID.
- `GET /v1/fx/quotes/:quoteId` retrieves the quote without exposing any supplier secrets.
- Conversion uses integer minor units and rounds upward using the existing FX engine.
- The quote captures the base supplier amount, markup basis points, service fee in the supplier currency, FX mid-rate, protective buffer, resulting NGN amount, source and expiry.
- `StaticFxProvider` is development/test only. Quote creation returns unavailable in production until a production rate provider is selected.

### Approval binding

- Foreign-currency trip approvals require `fxQuoteId`, `acknowledgedCustomerTotal` and `customerCurrency: "NGN"`.
- The quote must match the exact trip offer, supplier currency and supplier amount.
- The customer-acknowledged NGN total must exactly match the stored converted total.
- Quote consumption and approval insertion happen in one PostgreSQL transaction. A failed approval insert does not burn the quote.
- The approval stores the quote ID, NGN total, markup and service-fee amounts. The short FX quote TTL can expire after approval because the approval retains the immutable agreed total.
- NGN-denominated offers continue to use the direct NGN approval path.

### Supplier treasury

- Migration `031_ngn_fx_supplier_treasury.sql` adds append-only supplier ledger entries for supplier charge, supplier refund, supplier fee and FX adjustment.
- It adds an append-only supplier float movement register for top-ups, charges, refunds and signed adjustments.
- Admin-only endpoints:
  - `POST /v1/treasury/float/movements`
  - `GET /v1/treasury/float/:supplierCode/:currency`
  - `POST /v1/treasury/supplier-ledger`
- The float guard can be enabled with `DUFFEL_FLOAT_GUARD_ENABLED=true`. It compares the required offer cost with TAPI's recorded movement balance before creating a booking intent. It does not claim to read Duffel's live balance.

### Web approval experience

- The approval sheet requests an exact-amount NGN quote for non-NGN offers.
- It displays customer total, markup, service fee, mid-rate, FX buffer and expiry.
- Approval is disabled until a current quote exists; the API sends the quote ID and exact acknowledged NGN total.

## API example

```http
POST /v1/fx/quotes
Authorization: Bearer <agency-key>
Content-Type: application/json

{
  "baseCurrency": "USD",
  "quoteCurrency": "NGN",
  "baseAmount": "100.00",
  "supplierOfferId": "<stored-offer-id>"
}
```

Then approve the matching trip item with:

```json
{
  "confirm": true,
  "acknowledgedPrice": 100,
  "currency": "USD",
  "fxQuoteId": "<quote-id>",
  "acknowledgedCustomerTotal": "<exact-customer-ngn-total>",
  "customerCurrency": "NGN"
}
```

## Configuration and gates

- `FX_STATIC_RATES` must only contain development/test values. It is not a production rate source.
- `FX_BUFFER_BPS` defaults to 100 (1%) and is bounded by the existing FX engine.
- `ORDER_MARKUP_PERCENT` and `ORDER_SERVICE_FEE_FLAT` default to zero. Their commercial values remain a Product Owner decision; service fee is denominated in the supplier currency for the FX quote.
- `DUFFEL_FLOAT_GUARD_ENABLED` defaults to false and should only be enabled after treasury reconciles the register.
- No Nigerian PSP was selected, no live customer checkout was enabled, and no real customer funds were collected.

## Validation

- `npm run ci`: 215 syntax checks and 352 unit tests passed.
- No PostgreSQL database was attached; migration 031 has not been applied to a real database.
- No live FX source, PSP sandbox, Duffel balance API, customer charge/refund or production treasury reconciliation was exercised.
- The web bundle was not built in this environment because the web package dependencies could not be installed within the available execution window; JSX changes are included in source and require a normal `npm ci` / web build verification.
