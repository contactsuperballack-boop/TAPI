const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { verifyDuffelSignature } = require("../../src/middleware/duffelSignature");

function signed(body, secret, timestamp) {
  const signature = crypto.createHmac("sha256", secret).update(Buffer.from(`${timestamp}.`)).update(body).digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

test("Duffel signature verifies exact raw bytes and current timestamp", () => {
  const body = Buffer.from('{"id":"wev_1","type":"order.created"}');
  const header = signed(body, "webhook-secret", 1_800_000_000);
  assert.deepEqual(verifyDuffelSignature(body, header, "webhook-secret", { now: () => 1_800_000_000_000 }), { valid: true, timestamp: 1_800_000_000 });
  assert.equal(verifyDuffelSignature(Buffer.from(`${body.toString()} `), header, "webhook-secret", { now: () => 1_800_000_000_000 }).valid, false);
});

test("Duffel signature rejects malformed, stale, missing and wrong-secret deliveries", () => {
  const body = Buffer.from("{}");
  const current = signed(body, "secret", 1_800_000_000);
  assert.equal(verifyDuffelSignature(body, current, "secret", { now: () => 1_800_000_000_000 }).valid, true);
  assert.equal(verifyDuffelSignature(body, current, "wrong", { now: () => 1_800_000_000_000 }).reason, "invalid_signature");
  assert.equal(verifyDuffelSignature(body, current, "secret", { now: () => 1_800_001_000_000 }).reason, "timestamp_out_of_tolerance");
  assert.equal(verifyDuffelSignature(body, "sha256=abc", "secret").reason, "invalid_format");
  assert.equal(verifyDuffelSignature(body, current, "").valid, false);
  assert.equal(verifyDuffelSignature("{}", current, "secret").valid, false);
});
