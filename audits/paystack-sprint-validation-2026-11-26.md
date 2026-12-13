# Paystack integration validation — 26 November 2026

## Result

**Backend implementation complete; external Paystack and database rehearsal pending.**

- Syntax check: 218 files, 0 failures.
- Unit suite: 365 tests passed, 0 failed, 0 skipped.
- Full command: `npm run ci` passed.
- New Paystack-specific tests cover NGN/kobo checkout initialization, currency/email guards, timestamped HMAC-SHA512 signatures, legacy signature fallback, webhook event mapping, server-side transaction verification, deterministic refund references and duplicate-refund retrieval.
- Registry tests verify that Paystack requires explicit enablement and a valid server-side key, while live keys require the separate `PAYSTACK_LIVE_PAYMENTS_ENABLED=true` gate.

## Implementation coverage

- Paystack selected as the Nigerian PSP; mock remains the default until configured.
- `POST /v1/orders/:orderId/pay` creates Paystack checkout for NGN only. For foreign supplier prices, the order must contain a consumed NGN customer approval bound to the booking. NGN-native offers can be paid directly. Amounts are computed in integer kobo.
- Paystack secret keys are used only by the backend. Production startup fails if the mock is selected or Paystack production signing configuration is missing.
- `POST /v1/payments/webhook` receives raw request bytes and verifies current `Paystack-Signature` or legacy `X-Paystack-Signature`.
- `charge.success` is followed by a server-side Paystack Verify Transaction request. TAPI checks reference, status, amount and currency before capturing the payment and marking the order paid.
- Paystack refunds use deterministic unique references. The request is durably recorded before the provider call; duplicate-reference responses retrieve the existing refund. Refund completion is asynchronous and finalised only by `refund.processed`.
- Migration `032_paystack_payment_refunds.sql` stores refund lifecycle state and references.

## Test configuration

```env
PAYMENT_PROVIDER=paystack
PAYSTACK_ENABLED=true
PAYSTACK_SECRET_KEY=sk_test_...
PAYSTACK_WEBHOOK_SECRET=whsec_...
PAYSTACK_LIVE_PAYMENTS_ENABLED=false
PAYSTACK_CALLBACK_URL=https://your-public-test-domain.example/payment/return
PAYSTACK_TIMEOUT_MS=15000
```

Configure the Paystack dashboard webhook URL to `https://YOUR_PUBLIC_API_HOST/v1/payments/webhook` and apply database migrations with `npm run migrate`.

## Not verified in this environment

- No `DATABASE_URL` was configured; migrations 029–032 have not been applied to PostgreSQL.
- No Paystack test secret or webhook signing secret was supplied; no external Paystack API call was made.
- No public HTTPS webhook delivery, test-card/bank checkout, refund settlement or Paystack dashboard reconciliation was performed.
- The web application does not yet include a complete payment checkout screen; this sprint returns the backend checkout URL and persists payment state.
- Live customer collection is explicitly disabled by default and must not be enabled until test-mode acceptance and business/legal approval are complete.

## Official documentation consulted

- https://paystack.com/docs/api/transaction/
- https://paystack.com/docs/payments/webhooks/
- https://paystack.com/docs/payments/refunds/
