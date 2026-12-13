const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"); const path = require("path");
const { bodyGuard, rejectUnknown } = require("../../src/middleware/bodyGuard");
const { responseGuard, strip } = require("../../src/middleware/responseGuard");
const { redactString, redactValue, safeError } = require("../../src/utils/redact");
const { errorHandler } = require("../../src/middleware/errorHandler");
const { travellerMayCall } = require("../../src/domain/access");
const SRC = path.join(__dirname, "../../src"); const read = (f) => fs.readFileSync(path.join(SRC, f), "utf8");

const run = (mw, body) => { let out = "next"; mw({ body }, {}, (e) => { out = e || "next"; }); return out; };

test("bodyGuard refuses prototype-pollution keys, deep nesting, long lists, long strings and field floods", () => {
  const g = bodyGuard();
  assert.equal(run(g, JSON.parse('{"a":1,"__proto__":{"isAdmin":true}}')).status, 400);
  assert.equal(run(g, JSON.parse('{"x":{"constructor":{"prototype":{"y":1}}}}')).status, 400);
  let deep = {}; let cur = deep; for (let i = 0; i < 10; i++) { cur.n = {}; cur = cur.n; }
  assert.equal(run(g, deep).status, 400);
  assert.equal(run(g, { list: new Array(501).fill(1) }).status, 400);
  assert.equal(run(g, { note: "x".repeat(10_001) }).status, 400);
  assert.equal(run(g, Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`k${i}`, 1]))).status, 400);
  assert.equal(run(g, { title: "London", passengers: { adults: 1, childrenAges: [4, 7] } }), "next");
  assert.equal(run(g, Buffer.from("%PDF")), "next", "raw uploads are not JSON-inspected");
  assert.equal(run(g, undefined), "next");
});

test("rejectUnknown turns field tampering into a visible 400 and names the fields", () => {
  const strict = rejectUnknown(["email", "fullName", "role"]);
  assert.equal(run(strict, { email: "a@b.co", fullName: "A", role: "agent" }), "next");
  const e = run(strict, { email: "a@b.co", role: "agent", agencyId: "other", isAdmin: true });
  assert.equal(e.status, 400); assert.match(e.detail, /agencyId/); assert.match(e.detail, /isAdmin/);
  assert.equal(run(strict, ["not", "an", "object"]).status, 400);
});

test("responseGuard removes secret-bearing fields at any depth, keeps legitimate one-time secrets, and never logs values", () => {
  const logs = []; const sent = []; const res = { json: (b) => { sent.push(b); return res; } };
  responseGuard({ log: (m) => logs.push(m) })({ method: "GET", originalUrl: "/v1/travelers?x=1" }, res, () => {});
  res.json({ travelers: [{ id: "t1", firstName: "Ngozi", passport_number_enc: "SECRETCIPHER", passport_last4: "4567", nested: { password_hash: "scrypt$abc", ok: 1 } }], key_hash: "h", apiKeyHash: "x", passwordHash: "y", token: "tps_visible", key: "tapi_live_new", createdAt: new Date("2026-12-07T00:00:00Z") });
  const body = sent[0]; const text = JSON.stringify(body);
  assert.ok(!/SECRETCIPHER|scrypt\$abc/.test(text), "values removed");
  assert.ok(!("key_hash" in body) && !("passwordHash" in body) && !("passport_number_enc" in body.travelers[0]) && !("password_hash" in body.travelers[0].nested));
  assert.equal(body.token, "tps_visible"); assert.equal(body.key, "tapi_live_new"); assert.equal(body.travelers[0].passport_last4, "4567"); assert.equal(body.travelers[0].nested.ok, 1);
  assert.ok(body.createdAt instanceof Date);
  assert.equal(logs.length, 1); assert.match(logs[0], /\/v1\/travelers/); assert.ok(!/SECRETCIPHER|scrypt/.test(logs[0]) && !logs[0].includes("?x=1"));
});
test("responseGuard strip() copes with null, primitives and arrays", () => { assert.equal(strip(null, "", []), null); assert.equal(strip(5, "", []), 5); assert.deepEqual(strip([{ a_hash: 1, b: 2 }], "", []), [{ b: 2 }]); });

test("log redaction masks emails, tokens, card-like and phone numbers, and sensitive keys", () => {
  assert.equal(redactString("user ngozi@example.com failed"), "user [email] failed");
  assert.ok(!/tps_[a-z0-9]{10}/.test(redactString("Authorization: Bearer tps_abcdef1234567890")));
  assert.match(redactString("card 4111 1111 1111 1111 declined"), /card \[number\] declined/);
  assert.match(redactString("call +2348035550142 now"), /call \[(phone|number)\] now/);
  const v = redactValue({ passportNumber: "A01234567", password: "x", authorization: "Bearer abc", note: "mail me ada@x.com", count: 3 });
  assert.equal(v.passportNumber, "[redacted]"); assert.equal(v.password, "[redacted]"); assert.equal(v.authorization, "[redacted]"); assert.equal(v.note, "mail me [email]"); assert.equal(v.count, 3);
});
test("safeError drops the database detail, SQL text and parameters that errors normally carry", () => {
  const e = Object.assign(new Error('duplicate key value: Key (email)=(ngozi@example.com) already exists'), { code: "23505", detail: "Key (email)=(ngozi@example.com)", query: "INSERT INTO users ...", parameters: ["ngozi@example.com"] });
  const s = JSON.stringify(safeError(e)); assert.ok(!s.includes("ngozi@example.com") && !s.includes("INSERT") && s.includes("23505"));
});
test("the error handler logs the safe form of unexpected errors, not the raw error", () => {
  const seen = []; const orig = console.error; console.error = (...a) => seen.push(a.join(" "));
  try {
    const e = Object.assign(new Error("boom for ngozi@example.com"), { detail: "Key (email)=(ngozi@example.com)" });
    const res = { statusCode: 0, set() { return res; }, status(s) { res.statusCode = s; return res; }, type() { return res; }, json(b) { res.body = b; return res; } };
    errorHandler(e, { correlationId: "c1", originalUrl: "/v1/x" }, res, () => {});
    assert.equal(res.statusCode, 500); assert.equal(res.body.detail, "An unexpected error occurred.");
  } finally { console.error = orig; }
  assert.ok(seen.length === 1 && !seen[0].includes("ngozi@example.com"), seen.join("|"));
});

test("no log statement in src prints a request body, header set, password, passport or token", () => {
  const bad = [];
  const walk = (d) => fs.readdirSync(path.join(SRC, d), { withFileTypes: true }).forEach((e) => { const p = `${d}/${e.name}`; if (e.isDirectory()) return walk(p); if (!e.name.endsWith(".js")) return; read(p).split("\n").forEach((line, i) => { if (/console\.(log|info|warn|error|debug)\(/.test(line) && /req\.body|req\.headers|\bpassword\b(?!_hash)|passport(Number)?\b|authorization|rawToken|\.token\b|api[_-]?key/i.test(line) && !/\/\/ ok-to-log/.test(line)) bad.push(`${p}:${i + 1}`); }); });
  walk(".");
  assert.deepEqual(bad, [], "these lines may log a secret; use safeError()/redactValue() or add `// ok-to-log` with a reason");
});

test("production wiring: guards are mounted, the dev console is off in production, readiness leaks nothing", () => {
  const app = read("app.js");
  assert.ok(app.indexOf("app.use(express.json(") < app.indexOf("app.use(bodyGuard())") && app.indexOf("app.use(bodyGuard())") < app.indexOf("app.use(responseGuard())"));
  assert.match(app, /NODE_ENV !== "production" \|\| process\.env\.ENABLE_DEV_CONSOLE === "true"\) app\.use\("\/console"/);
  assert.ok(!/detail:\s*err\.message/.test(app), "readyz must not echo error messages");
  assert.match(app, /READYZ_DETAILS/);
});
test("sensitive routes refuse unknown fields", () => {
  const need = { "routes/account.routes.js": 3, "routes/staff.routes.js": 2, "routes/trips.routes.js": 3, "routes/treasury.routes.js": 2 };
  for (const [f, n] of Object.entries(need)) assert.ok((read(f).match(/rejectUnknown\(\[/g) || []).length >= n, `${f} needs ${n} strict routes`);
});
test("sign out everywhere: travellers may call it, and it revokes every session of that user", async () => {
  assert.equal(travellerMayCall("POST", "/v1/account/logout-all"), true);
  const { createAuthService } = require("../../src/services/authService"); const { createMailer } = require("../../src/services/mailer");
  const revoked = []; const svc = createAuthService({ repo: { revokeAllSessions: async (id) => revoked.push(id) }, mailer: createMailer("memory") });
  await svc.logoutAll("u-1"); assert.deepEqual(revoked, ["u-1"]);
  assert.match(read("routes/account.routes.js"), /router\.post\("\/logout-all", authenticate/);
});
