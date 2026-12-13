const test = require("node:test");
const assert = require("node:assert/strict");
const registry = require("../../src/services/paymentProviderRegistry");

const KEYS = ["NODE_ENV", "PAYMENT_PROVIDER", "PAYSTACK_ENABLED", "PAYSTACK_SECRET_KEY", "PAYSTACK_WEBHOOK_SECRET", "PAYSTACK_LIVE_PAYMENTS_ENABLED"];
function withEnv(values, fn) {
  const before = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, values);
  registry.resetPaymentProviderForTests();
  try { return fn(); }
  finally {
    for (const k of KEYS) { delete process.env[k]; if (before[k] !== undefined) process.env[k] = before[k]; }
    registry.resetPaymentProviderForTests();
  }
}

test("payment provider registry defaults to the mock in development", () => withEnv({ NODE_ENV: "test" }, () => {
  assert.equal(registry.getPaymentProvider().code, "mock");
}));

test("Paystack requires explicit enablement and a valid server-side key", () => withEnv({ NODE_ENV: "test", PAYMENT_PROVIDER: "paystack" }, () => {
  assert.throws(() => registry.getPaymentProvider(), /PAYSTACK_ENABLED/);
}));

test("Paystack test key activates the real adapter without enabling live charges", () => withEnv({
  NODE_ENV: "test", PAYMENT_PROVIDER: "paystack", PAYSTACK_ENABLED: "true", PAYSTACK_SECRET_KEY: "sk_test_example",
}, () => {
  assert.equal(registry.getPaymentProvider().code, "paystack");
}));

test("live Paystack key remains blocked without separate live-payment approval", () => withEnv({
  NODE_ENV: "test", PAYMENT_PROVIDER: "paystack", PAYSTACK_ENABLED: "true", PAYSTACK_SECRET_KEY: "sk_live_example",
}, () => {
  assert.throws(() => registry.getPaymentProvider(), /PAYSTACK_LIVE_PAYMENTS_ENABLED/);
}));
