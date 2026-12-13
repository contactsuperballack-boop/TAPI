const test = require("node:test");
const assert = require("node:assert/strict");
const { DuffelClient, validateDuffelConfig } = require("../../src/services/duffelClient");

function response(status, payload, headers = {}) {
  return { ok: status >= 200 && status < 300, status, headers: { get: (key) => headers[key.toLowerCase()] || null }, text: async () => JSON.stringify(payload) };
}

test("Duffel config enforces test/live token prefixes and HTTPS", () => {
  assert.doesNotThrow(() => validateDuffelConfig({ token: "duffel_test_secret", environment: "test" }));
  assert.doesNotThrow(() => validateDuffelConfig({ token: "duffel_live_secret", environment: "live" }));
  assert.throws(() => validateDuffelConfig({ token: "duffel_live_secret", environment: "test" }), /must start with duffel_test_/);
  assert.throws(() => validateDuffelConfig({ token: "duffel_test_secret", environment: "live" }), /must start with duffel_live_/);
  assert.throws(() => validateDuffelConfig({ token: "x", environment: "sandbox" }), /must be 'test' or 'live'/);
  assert.throws(() => validateDuffelConfig({ token: "duffel_test_secret", environment: "test", baseUrl: "http://example.com" }), /HTTPS/);
});

test("Duffel client sends required v2 headers and unwraps data", async () => {
  let call;
  const client = new DuffelClient({ token: "duffel_test_secret", fetchImpl: async (url, options) => { call = { url, options }; return response(200, { data: { id: "orq_123" } }); } });
  const result = await client.request("POST", "/air/offer_requests", { data: {} });
  assert.deepEqual(result, { id: "orq_123" });
  assert.equal(call.url, "https://api.duffel.com/air/offer_requests");
  assert.equal(call.options.headers.Authorization, "Bearer duffel_test_secret");
  assert.equal(call.options.headers["Duffel-Version"], "v2");
  assert.equal(call.options.headers.Accept, "application/json");
});

test("Duffel maps rate limits to retryable supplier error without leaking response body", async () => {
  const client = new DuffelClient({ token: "duffel_test_secret", fetchImpl: async () => response(429, { errors: [{ type: "rate_limit_error", message: "secret supplier details" }] }, { "retry-after": "3" }) });
  await assert.rejects(() => client.request("GET", "/air/offers"), (err) => err.code === "SUPPLIER_RATE_LIMITED" && err.status === 429 && !err.message.includes("secret supplier details"));
});

test("Duffel maps definitive 4xx and ambiguous 5xx separately", async () => {
  const rejected = new DuffelClient({ token: "duffel_test_secret", fetchImpl: async () => response(422, { errors: [{ type: "validation_error", message: "invalid" }] }) });
  await assert.rejects(() => rejected.request("POST", "/air/orders", {}), (err) => err.code === "SUPPLIER_REJECTED" && err.httpStatus === 422);
  const unavailable = new DuffelClient({ token: "duffel_test_secret", fetchImpl: async () => response(503, { errors: [{ type: "server_error", message: "internal" }] }) });
  await assert.rejects(() => unavailable.request("POST", "/air/orders", {}), (err) => err.code === "SUPPLIER_UNAVAILABLE" && err.status === 502);
});

test("Duffel never includes credentials in errors for invalid JSON", async () => {
  const client = new DuffelClient({ token: "duffel_test_secret", fetchImpl: async () => ({ ok: true, status: 200, text: async () => "not-json" }) });
  await assert.rejects(() => client.request("GET", "/air/offers"), (err) => !err.message.includes("duffel_test_secret") && err.code === "SUPPLIER_UNAVAILABLE");
});

test("Duffel client preserves pagination metadata attached to the data array", async () => {
  const client = new DuffelClient({ token: "duffel_test_secret", fetchImpl: async () => response(200, { data: [{ id: "off_1" }], meta: { after: "next-page" } }) });
  const result = await client.request("GET", "/air/offers");
  assert.equal(Array.isArray(result), true);
  assert.equal(result[0].id, "off_1");
  assert.equal(result.meta.after, "next-page");
});


test("Duffel response-body read failures remain supplier errors instead of being treated as empty success", async () => {
  const client = new DuffelClient({ token: "duffel_test_secret", fetchImpl: async () => ({ ok: true, status: 200, text: async () => { throw new Error("socket closed while reading body"); } }) });
  await assert.rejects(() => client.request("POST", "/air/orders", { data: {} }), (err) => err.code === "SUPPLIER_UNAVAILABLE");
});
