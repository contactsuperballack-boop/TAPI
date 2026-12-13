// The passport reveal is the ONE endpoint allowed to send a full passport number. These tests pin that exception down:
// the guard lets exactly one named top-level field through for exactly one response, and nothing else does.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { responseGuard } = require("../../src/middleware/responseGuard");

function send(body, { allow, method = "POST", url = "/v1/fulfilment/x/reveal" } = {}) {
  const sent = []; const logs = []; const res = { json: (b) => { sent.push(b); return res; } };
  responseGuard({ log: (m) => logs.push(m) })({ method, originalUrl: url }, res, () => {});
  if (allow) res.allowSecretField(allow);
  res.json(body);
  return { body: sent[0], logs };
}
const full = () => ({ firstName: "Chi", passportNumber: "B7654321", passport_number_enc: "CIPHER", password_hash: "h", nested: { passportNumber: "NESTED1", token_hash: "t" } });

test("without an allowance the passport number is removed everywhere (the safety net is unchanged)", () => {
  const { body } = send(full());
  assert.equal("passportNumber" in body, false);
  assert.equal("passportNumber" in body.nested, false);
  assert.equal(body.firstName, "Chi");
});

test("allowing passportNumber lets only that top-level field through; every other protected field is still removed", () => {
  const { body, logs } = send(full(), { allow: "passportNumber" });
  assert.equal(body.passportNumber, "B7654321");
  assert.equal("passport_number_enc" in body, false);
  assert.equal("password_hash" in body, false);
  assert.equal("passportNumber" in body.nested, false, "the same name nested deeper is still removed");
  assert.equal("token_hash" in body.nested, false);
  assert.ok(logs.length === 1 && !/B7654321|CIPHER/.test(logs[0]), "removals are still reported, never with values");
});

test("the allowance covers one response only, not later responses on other requests", () => {
  send(full(), { allow: "passportNumber" });
  const { body } = send(full());
  assert.equal("passportNumber" in body, false);
});

test("the allowance names exactly one field, once", () => {
  const sent = []; const res = { json: (b) => { sent.push(b); return res; } };
  responseGuard({ log: () => {} })({ method: "POST", originalUrl: "/x" }, res, () => {});
  assert.throws(() => res.allowSecretField(["passportNumber", "passport_number_enc"]));
  assert.throws(() => res.allowSecretField(""));
  res.allowSecretField("passportNumber");
  assert.throws(() => res.allowSecretField("passport_number_enc"), "a second, different field is refused");
  res.json({ passportNumber: "B1", passport_number_enc: "C" });
  assert.deepEqual(sent[0], { passportNumber: "B1" });
});

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (e.name.endsWith(".js")) out.push(p);
  }
  return out;
}
const root = path.join(__dirname, "../..");

test("only the reveal route calls allowSecretField, and only for passportNumber", () => {
  const users = walk(path.join(root, "src")).filter((f) => /allowSecretField\s*\(/.test(fs.readFileSync(f, "utf8")) && !f.endsWith(path.join("middleware", "responseGuard.js")));
  assert.deepEqual(users.map((f) => path.relative(root, f)), [path.join("src", "routes", "fulfilment.routes.js")]);
  const calls = fs.readFileSync(users[0], "utf8").match(/allowSecretField\s*\([^)]*\)/g);
  assert.deepEqual(calls, ['allowSecretField("passportNumber")']);
});

test("the reveal handler keeps its assignment check, its audit log and its no-store header, and logs before it responds", () => {
  const src = fs.readFileSync(path.join(root, "src/routes/fulfilment.routes.js"), "utf8");
  const start = src.indexOf('router.post("/:id/reveal"');
  assert.ok(start > 0, "reveal route exists");
  const next = src.indexOf("\nrouter.", start + 10);
  const block = src.slice(start, next === -1 ? undefined : next);
  assert.match(block, /mustWork\(req, r\)/, "only the agent working the request");
  const logAt = block.indexOf('"pii_revealed"'); const sendAt = block.indexOf("res.json(");
  assert.ok(logAt > 0 && sendAt > logAt, "pii_revealed is recorded before the response is sent");
  assert.match(block, /res\.set\("Cache-Control", "no-store"\)/);
  assert.match(block, /allowSecretField\("passportNumber"\)/);
});

test("the fulfilment routes stay behind admin/agent auth in the app", () => {
  const app = fs.readFileSync(path.join(root, "src/app.js"), "utf8");
  assert.match(app, /app\.use\("\/v1\/fulfilment", authenticate, requireRole\("admin", "agent"\)/);
});
