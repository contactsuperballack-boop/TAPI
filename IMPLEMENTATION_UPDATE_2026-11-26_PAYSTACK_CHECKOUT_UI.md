# TAPI Implementation Update — Paystack Customer Checkout UI

Date: 26 November 2026

Implemented the customer checkout UI on top of the Paystack backend integration.

- Added an order/payment API client flow with deterministic idempotency keys.
- Added payment-state retrieval to the order GET response.
- Added safe callback URL validation against `PUBLIC_APP_URL` and `/app`.
- Added a checkout card for supplier-confirmed bookings in the Journey view.
- Added post-redirect payment polling and server-authoritative captured/paid messaging.
- Added API tests for the new client methods.

Validation: `npm run ci` passed (365 unit tests; 219 JS syntax checks). `node --test web/test/api.test.js` passed (14 tests). Web bundle build and live Paystack sandbox/browser testing remain outstanding because the web dependency install timed out and no connected sandbox environment was available.

The current workflow is post-supplier-confirmation customer collection, not pre-booking authorization. This distinction must be included in operational and financial risk review before pilot launch.
