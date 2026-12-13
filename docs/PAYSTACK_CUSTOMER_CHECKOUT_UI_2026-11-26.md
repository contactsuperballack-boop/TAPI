# Paystack Customer Checkout UI — 26 November 2026

## Scope

Connect the existing Paystack order/payment API to the traveller's trip journey without moving payment authority into the browser.

## Delivered

- Confirmed trip items now expose a customer-payment panel in the Journey tab.
- The traveller supplies or confirms the receipt email address.
- The web client creates an order for the confirmed booking through `POST /v1/orders` using a deterministic idempotency key.
- The client starts Paystack checkout through `POST /v1/orders/:orderId/pay` with a stable order payment key.
- The server remains authoritative for the NGN amount, FX-approved customer total, provider initialization and payment verification.
- The server returns persisted payment state through `GET /v1/orders/:orderId`, allowing the UI to poll after Paystack redirects back.
- A trip-specific callback URL is accepted only when it matches the configured `PUBLIC_APP_URL` origin and the `/app` path; otherwise the configured static callback is used.
- The browser stores only the pending order/booking identifiers in `sessionStorage`; it does not store payment credentials or card data.
- Payment is shown as received only when the server reports the order paid or the payment captured.

## Payment lifecycle and important distinction

The current order model requires the supplier booking to be `confirmed` before an order can be created. Therefore this UI collects customer payment **after supplier confirmation**. It does not reserve inventory, book a flight, issue a ticket, or pay the supplier. Supplier booking and customer collection remain separate state machines.

## Validation

- `npm run ci`: passed — 219 syntax-checked JS files; 365 unit tests passed.
- `node --test web/test/api.test.js`: passed — 14 tests, including order creation, Paystack initialization, idempotency headers, callback URL forwarding and order payment-state retrieval.
- The web production bundle was not built in this environment because the web workspace dependencies (React/esbuild) could not be installed before the package-install timeout. No browser/device acceptance test was performed.
- No Paystack sandbox transaction, PostgreSQL migration application, or live webhook was performed.

## Remaining validation

1. Install the web workspace dependencies and run `npm run build` from `web/`.
2. Apply the existing migrations to a development PostgreSQL database.
3. Set `PUBLIC_APP_URL` to the exact public application origin and configure the Paystack test keys/webhook.
4. Complete a confirmed test booking, initiate checkout, pay with Paystack test credentials, and verify the webhook-driven status.
5. Test callback return, pending payment, failed payment, duplicate clicks and webhook redelivery on a real browser/device.
6. Review the commercial exposure of collecting customer funds after the supplier booking is already confirmed and funded.
