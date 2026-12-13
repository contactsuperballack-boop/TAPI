const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { PaystackPaymentProvider } = require("../../src/services/adapters/paystackPaymentProvider");

function response(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(data) };
}

test("Paystack initialises NGN checkout in kobo with backend-owned reference and metadata", async () => {
  let request;
  const provider = new PaystackPaymentProvider({ secretKey: "sk_test_example", fetchImpl: async (url, options) => {
    request = { url, options };
    return response({ status: true, data: { reference: JSON.parse(options.body).reference, authorization_url: "https://checkout.paystack.com/example", access_code: "abc" } });
  } });
  const checkout = await provider.createCheckout({ orderId: "order-1", amount: "1250.50", currency: "NGN", idempotencyKey: "key-1", customerEmail: "traveller@example.com" });
  const body = JSON.parse(request.options.body);
  assert.equal(request.url, "https://api.paystack.co/transaction/initialize");
  assert.equal(body.amount, 125050);
  assert.equal(body.currency, "NGN");
  assert.match(body.reference, /^TAPI-[a-f0-9]{40}$/);
  assert.equal(body.metadata.tapi_order_id, "order-1");
  assert.equal(checkout.checkoutUrl, "https://checkout.paystack.com/example");
  assert.equal(checkout.providerRef, body.reference);
});

test("Paystack rejects foreign currency and missing email before network call", async () => {
  let calls = 0;
  const provider = new PaystackPaymentProvider({ secretKey: "sk_test_example", fetchImpl: async () => { calls++; return response({}); } });
  await assert.rejects(provider.createCheckout({ orderId: "o", amount: 10, currency: "USD", idempotencyKey: "k", customerEmail: "a@b.com" }), /NGN only/);
  await assert.rejects(provider.createCheckout({ orderId: "o", amount: 10, currency: "NGN", idempotencyKey: "k" }), /email/);
  assert.equal(calls, 0);
});

test("Paystack-Signature verifies timestamped HMAC-SHA512 over timestamp and exact raw body", () => {
  const secret = "whsec_test_secret";
  const now = 1764140000000;
  const body = Buffer.from('{"event":"charge.success","data":{"amount":1000}}');
  const t = String(Math.floor(now / 1000));
  const signature = crypto.createHmac("sha512", secret).update(`${t}.`).update(body).digest("hex");
  const provider = new PaystackPaymentProvider({ secretKey: "sk_test_x", webhookSecret: secret, now: () => now });
  assert.equal(provider.verifyWebhookSignature(body, { "Paystack-Signature": `t=${t},v1=whk_key:${signature}` }), true);
  assert.equal(provider.verifyWebhookSignature(Buffer.from(`${body.toString()} `), { "Paystack-Signature": `t=${t},v1=whk_key:${signature}` }), false);
  assert.equal(provider.verifyWebhookSignature(body, { "Paystack-Signature": `t=${Number(t) - 301},v1=whk_key:${signature}` }), false);
});

test("legacy X-Paystack-Signature is verified against raw body during signing-secret migration", () => {
  const secret = "sk_test_secret";
  const body = Buffer.from('{"event":"charge.success"}');
  const signature = crypto.createHmac("sha512", secret).update(body).digest("hex");
  const provider = new PaystackPaymentProvider({ secretKey: secret });
  assert.equal(provider.verifyWebhookSignature(body, { "x-paystack-signature": signature }), true);
  assert.equal(provider.verifyWebhookSignature(body, { "x-paystack-signature": "bad" }), false);
});

test("Paystack charge and refund webhook events map to explicit lifecycle states", () => {
  const provider = new PaystackPaymentProvider({ secretKey: "sk_test_x" });
  const charge = provider.parseWebhookEvent(Buffer.from(JSON.stringify({ event: "charge.success", data: { id: 55, reference: "TAPI-abc", amount: 12345, currency: "NGN" } })));
  assert.equal(charge.status, "captured");
  assert.equal(charge.amount, "123.45");
  assert.equal(charge.providerRef, "TAPI-abc");
  const refund = provider.parseWebhookEvent(Buffer.from(JSON.stringify({ event: "refund.processed", data: { id: 9, reference: "TAPIREF-abc", amount: 12345, currency: "NGN", transaction: { reference: "TAPI-abc" } } })));
  assert.equal(refund.status, "refund_processed");
  assert.equal(refund.refundReference, "TAPIREF-abc");
});

test("Paystack verifies transactions server-side and returns normalized major units", async () => {
  const provider = new PaystackPaymentProvider({ secretKey: "sk_test_x", fetchImpl: async (url, options) => {
    assert.equal(url, "https://api.paystack.co/transaction/verify/TAPI-abc");
    assert.match(options.headers.Authorization, /^Bearer sk_test_/);
    return response({ status: true, data: { id: 10, reference: "TAPI-abc", status: "success", amount: 12345, currency: "NGN" } });
  } });
  const verified = await provider.verifyTransaction("TAPI-abc");
  assert.deepEqual(verified, { providerRef: "TAPI-abc", status: "success", amountMinor: 12345, amount: "123.45", currency: "NGN", transactionId: 10 });
});

test("Paystack refund uses deterministic unique reference and returns asynchronous status", async () => {
  let sent;
  const provider = new PaystackPaymentProvider({ secretKey: "sk_test_x", fetchImpl: async (url, options) => {
    sent = { url, body: JSON.parse(options.body) };
    return response({ status: true, data: { reference: sent.body.reference, status: "pending", amount: sent.body.amount, currency: "NGN" } });
  } });
  const result = await provider.refund({ providerRef: "TAPI-payment", amountMinor: 50000, idempotencyKey: "refund-key" });
  assert.equal(sent.url, "https://api.paystack.co/refund");
  assert.equal(sent.body.transaction, "TAPI-payment");
  assert.equal(sent.body.amount, 50000);
  assert.match(sent.body.reference, /^TAPIREF-[a-f0-9]{40}$/);
  assert.equal(result.status, "pending");
  assert.equal(result.refundReference, sent.body.reference);
});

test("Paystack duplicate refund reference is fetched instead of creating a second refund", async () => {
  const calls = [];
  const provider = new PaystackPaymentProvider({ secretKey: "sk_test_x", fetchImpl: async (url, options) => {
    calls.push({ url, method: options.method });
    if (options.method === "POST") return response({ status: false, message: "A refund with reference already exists" }, 409);
    return response({ status: true, data: [{ reference: url.split("reference=")[1], status: "processing", amount: 4000, currency: "NGN" }] });
  } });
  const result = await provider.refund({ providerRef: "TAPI-payment", amountMinor: 4000, idempotencyKey: "same-refund-key" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[1].method, "GET");
  assert.equal(result.status, "processing");
  assert.equal(result.alreadyExists, true);
});
