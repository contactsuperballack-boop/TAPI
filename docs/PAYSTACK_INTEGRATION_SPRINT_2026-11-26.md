# TAPI Paystack Integration — 26 November 2026

## Decision

Paystack is the selected Nigerian customer-collection provider. The payment-provider interface remains provider-neutral; the local mock remains the default until an operator explicitly sets `PAYMENT_PROVIDER=paystack` and configures Paystack test credentials.

## Implemented

- `PaystackPaymentProvider` for server-side transaction initialization, transaction verification, refund creation, webhook signature verification and event normalization.
- NGN-only checkout. Amounts are converted to kobo using TAPI's integer minor-unit money helpers. Foreign-currency bookings are rejected unless the booking has a consumed, exact NGN customer-price approval created from the Sprint 4 FX quote. Direct NGN supplier offers can be charged in NGN without FX conversion.
- Customer email is taken from the order's customer record, with a request-supplied email allowed only as a fallback when the order has no stored email.
- Stable TAPI-generated Paystack transaction references derived from the TAPI idempotency key. Ambiguous initialization results persist the reference and are returned as reconciliation-required; TAPI does not blindly create a second charge.
- Webhooks are mounted using `express.raw()` before JSON parsing. Supports the current timestamped `Paystack-Signature` HMAC-SHA512 format (including multiple `v1` signatures during key rotation) and the legacy `X-Paystack-Signature` HMAC-SHA512 format during migration.
- `charge.success` is verified again using Paystack's server-side Verify Transaction endpoint before TAPI marks an order paid. TAPI checks transaction reference, status, exact amount and currency against both the webhook and its stored payment.
- Paystack refund references are deterministic and unique. HTTP 409 duplicate-reference responses are reconciled using `GET /refund?reference=...` rather than creating a second refund.
- Refunds are asynchronous. A queued/pending refund does not mark the payment refunded or order cancelled. A signed `refund.processed` event finalises the local ledger, payment, order and booking state. `refund.failed` moves bookings to `refund_failed` and leaves the customer payment captured.
- New migration `032_paystack_payment_refunds.sql` persists provider refund references, idempotency and lifecycle state.

## Configuration

```env
PAYMENT_PROVIDER=paystack
PAYSTACK_ENABLED=true
PAYSTACK_SECRET_KEY=sk_test_...
PAYSTACK_WEBHOOK_SECRET=whsec_...
PAYSTACK_CALLBACK_URL=https://your-domain.example/payment/return
PAYSTACK_TIMEOUT_MS=15000
```

Keep all keys server-side. Configure the Paystack dashboard webhook URL as:

`https://YOUR_PUBLIC_API_HOST/v1/payments/webhook`

Generate a webhook signing secret in Paystack Dashboard → Developers → API configuration. Verify that the webhook carries `Paystack-Signature`; until that is available, the adapter supports the legacy `X-Paystack-Signature` signed with the secret key.

Apply database migrations with `npm run migrate` after configuring `DATABASE_URL`.

## Important boundaries

- Paystack charges immediately; it does not provide the manual authorise/capture/void flow represented by the generic provider interface. The adapter advertises those capabilities as false.
- Paystack checkout currently accepts NGN only. A foreign supplier offer must have an exact NGN FX quote and customer approval bound to its booking before the checkout endpoint will initialize a charge.
- Paystack payment success does not book a supplier itinerary. Supplier booking and customer payment remain separate state machines; a failed supplier fulfilment after a successful customer charge requires the refund workflow.
- Paystack refund creation returns a queued/pending state. TAPI waits for the final webhook before recording the refund as completed.
- No live customer collection is enabled by this code. Use test keys and a public HTTPS test webhook first.

## External validation still required

1. Apply migrations 029–032 to a development PostgreSQL database.
2. Configure a Paystack test integration and webhook signing secret.
3. Test checkout initialization and complete a test payment.
4. Confirm signed webhook delivery and server-side transaction verification.
5. Test duplicate webhook delivery, invalid signatures, wrong amount/currency and callback spoofing.
6. Test refund pending → processing → processed, plus refund.failed and duplicate refund-reference recovery.
7. Verify the test payment and refund against the Paystack Dashboard and TAPI ledger.
8. Add a browser/device checkout experience and run end-to-end acceptance; this sprint provides the backend checkout URL/API flow, not a complete in-app payment screen.

## Official Paystack references

- Transaction initialization and verification: https://paystack.com/docs/api/transaction/
- Webhook signature verification: https://paystack.com/docs/payments/webhooks/
- Refund creation and unique refund references: https://paystack.com/docs/payments/refunds/
