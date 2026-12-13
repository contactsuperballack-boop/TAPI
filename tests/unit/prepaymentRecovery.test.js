const test = require("node:test");
const assert = require("node:assert/strict");
const { recoverOne } = require("../../src/services/prepaymentRecovery");

const base = {
  checkout_id: "checkout-1", booking_id: "booking-1", payment_id: "payment-1", order_id: "order-1",
  payment_due_at: "2026-11-29T15:00:00.000Z", provider_ref: "TAPI-ref-1", amount: "12500.00", currency: "NGN",
};
const now = () => new Date("2026-11-29T15:30:00.000Z");

test("verify-by-reference: successful exact Paystack transaction is captured and queued", async () => {
  const calls = [];
  const result = await recoverOne(base, {
    now, provider: { async verifyTransaction(ref) { return { providerRef: ref, status: "success", amountMinor: 1250000, currency: "NGN", transactionId: 99 }; } },
    Payments: { async markCapturedAndOrderPaid(...args) { calls.push(args); } },
  });
  assert.equal(result.action, "captured_and_queued");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "payment-1");
  assert.equal(calls[0][1], "order-1");
  assert.equal(calls[0][2], "verify-api:99");
  assert.deepEqual(calls[0][3], { verificationSource: "verify_api" });
});

test("verify-by-reference: amount or currency mismatch is escalated, never captured", async () => {
  let attention = 0;
  let capture = 0;
  const result = await recoverOne(base, {
    now, provider: { async verifyTransaction(ref) { return { providerRef: ref, status: "success", amountMinor: 1249999, currency: "NGN" }; } },
    Payments: { async markCapturedAndOrderPaid() { capture++; } },
    markAttentionFn: async () => { attention++; return { action: "attention_required" }; },
  });
  assert.equal(result.action, "attention_required");
  assert.equal(attention, 1);
  assert.equal(capture, 0);
});

test("verify-by-reference: unresolved transaction past deadline is escalated", async () => {
  let attentionReason;
  const result = await recoverOne(base, {
    now, provider: { async verifyTransaction(ref) { return { providerRef: ref, status: "pending" }; } },
    Payments: {}, markAttentionFn: async (_candidate, reason) => { attentionReason = reason; return { action: "attention_required" }; },
  });
  assert.equal(result.action, "attention_required");
  assert.match(attentionReason, /after the checkout deadline/);
});

test("verify-by-reference: failed or abandoned transactions expire without booking", async () => {
  const calls = [];
  const result = await recoverOne(base, {
    now, provider: { async verifyTransaction(ref) { return { providerRef: ref, status: "abandoned" }; } },
    Payments: {}, expireUnpaidFn: async (_candidate, opts) => { calls.push(opts); return { action: "expired" }; },
  });
  assert.equal(result.action, "expired");
  assert.deepEqual(calls, [{ verificationSource: "verify_api" }]);
});

test("verify-by-reference: missing initialization reference after deadline is held for manual reconciliation", async () => {
  let reason;
  const result = await recoverOne({ ...base, provider_ref: null }, {
    now, provider: {}, Payments: {},
    markAttentionFn: async (_candidate, detail) => { reason = detail; return { action: "attention_required" }; },
  });
  assert.equal(result.action, "attention_required");
  assert.match(reason, /no persisted transaction reference/);
});

test("verify-by-reference: a temporary verify outage before deadline is retried, not expired", async () => {
  const result = await recoverOne({ ...base, payment_due_at: "2026-11-29T16:00:00.000Z" }, {
    now, provider: { async verifyTransaction() { throw Object.assign(new Error("network"), { code: "NETWORK" }); } }, Payments: {},
  });
  assert.equal(result.action, "verification_retry");
  assert.equal(result.errorCode, "NETWORK");
});
