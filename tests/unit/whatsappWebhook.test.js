const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const route = fs.readFileSync(path.join(__dirname, "../../src/routes/whatsapp.routes.js"), "utf8");
const app = fs.readFileSync(path.join(__dirname, "../../src/app.js"), "utf8");

test("WhatsApp webhook exposes Meta challenge verification and signed POST ingestion", () => {
  assert.match(route, /req\.query\["hub\.mode"\]/);
  assert.match(route, /req\.query\["hub\.verify_token"\]/);
  assert.match(route, /req\.query\["hub\.challenge"\]/);
  assert.match(route, /whatsappSignature\(/);
  assert.match(route, /INVALID_WEBHOOK_JSON/);
});

test("WhatsApp webhook encrypts payload before durable idempotent inbox insert", () => {
  assert.match(route, /cryptoService\.encrypt\(req\.body\.toString\("base64"\)/);
  assert.match(route, /INSERT INTO whatsapp_webhook_inbox/);
  assert.match(route, /ON CONFLICT \(event_fingerprint\) DO NOTHING/);
  assert.match(route, /duplicate: result\.rows\.length === 0/);
});

test("WhatsApp webhook raw-body parser is mounted before global JSON parser", () => {
  const rawAt = app.indexOf('app.use("/webhooks/whatsapp", express.raw');
  const jsonAt = app.indexOf("app.use(express.json(");
  assert.ok(rawAt >= 0 && jsonAt > rawAt);
});
