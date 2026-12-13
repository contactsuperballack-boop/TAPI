const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { verifyWhatsAppSignature } = require("../../src/middleware/whatsappSignature");

test("WhatsApp signature accepts exact raw bytes and valid SHA-256 HMAC", () => {
  const body = Buffer.from('{"object":"whatsapp_business_account"}');
  const secret = "test-app-secret";
  const signature = `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;
  assert.equal(verifyWhatsAppSignature(body, signature, secret), true);
});

test("WhatsApp signature rejects missing, malformed, wrong-secret and altered-body signatures", () => {
  const body = Buffer.from('{"entry":[]}');
  const signature = `sha256=${crypto.createHmac("sha256", "secret").update(body).digest("hex")}`;
  assert.equal(verifyWhatsAppSignature(body, null, "secret"), false);
  assert.equal(verifyWhatsAppSignature(body, "sha256=xyz", "secret"), false);
  assert.equal(verifyWhatsAppSignature(body, signature, "wrong"), false);
  assert.equal(verifyWhatsAppSignature(Buffer.from('{"entry":[1]}'), signature, "secret"), false);
  assert.equal(verifyWhatsAppSignature({}, signature, "secret"), false);
});
