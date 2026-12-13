// Broken-access-control guard (static, needs no database or running server). It reads how the API is wired and fails
// if a route is added without authentication, a role gate, rate limiting or audit, or if a webhook stops verifying its caller.
// It is a tripwire for the mistakes people actually make (forgetting `authenticate` on a new router), not a substitute
// for a penetration test; see docs/security/04_THREAT_MAP_AND_PENTEST.md.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"); const path = require("path");
const SRC = path.join(__dirname, "../../src");
const read = (f) => fs.readFileSync(path.join(SRC, f), "utf8");
const app = read("app.js");

const mounts = [...app.matchAll(/^app\.use\("(\/v1\/[a-z]+)",\s*(.+)\);\s*$/gm)].map((m) => ({ path: m[1], line: m[2] }));
const PUBLIC_MOUNTS = new Set(["/v1/account", "/v1/payments"]);           // each verifies callers itself (see below)
const ADMIN_ONLY = new Set(["/v1/auth", "/v1/staff", "/v1/treasury"]);
const STAFF_ONLY = new Set(["/v1/fulfilment", "/v1/ops", "/v1/support"]);

test("every /v1 router is mounted behind authenticate, a tenant rate limit and mutation auditing (except the two that verify callers themselves)", () => {
  assert.ok(mounts.length >= 14, `found ${mounts.length} mounts`);
  for (const m of mounts) {
    if (PUBLIC_MOUNTS.has(m.path) || /express\.raw/.test(m.line)) continue;
    assert.match(m.line, /\bauthenticate\b/, `${m.path} is missing authenticate`);
    assert.match(m.line, /perTenantLimiter\(/, `${m.path} is missing a tenant rate limit`);
    assert.match(m.line, /\bauditMutations\b/, `${m.path} is missing mutation auditing`);
  }
});

test("admin-only and staff-only areas carry the right role gate", () => {
  for (const m of mounts) {
    if (ADMIN_ONLY.has(m.path)) assert.match(m.line, /requireRole\("admin"\)/, `${m.path} must be admin only`);
    if (STAFF_ONLY.has(m.path)) assert.match(m.line, /requireRole\("admin", "agent"\)/, `${m.path} must be staff only`);
  }
});

test("a global per-IP limiter runs before authentication on /v1", () => {
  const limiter = app.indexOf('app.use("/v1", perIpLimiter(');
  assert.ok(limiter > 0 && limiter < app.indexOf('app.use("/v1/account"'), "global limiter must come first");
});

test("account routes: only the known public ones skip authenticate, and each public one is rate limited per IP", () => {
  const PUBLIC = new Set(["/signup", "/login", "/verify-email", "/password-reset/request", "/password-reset/confirm", "/letsfg/callback"]);
  const routes = [...read("routes/account.routes.js").matchAll(/^router\.(get|post|put|patch|delete)\("([^"]+)",(.*)$/gm)].map((m) => ({ method: m[1], p: m[2], rest: m[3] }));
  assert.ok(routes.length >= 12);
  for (const r of routes) {
    if (PUBLIC.has(r.p)) { if (r.p !== "/letsfg/callback") assert.match(r.rest, /perIpLimiter\(/, `${r.p} is public and must be rate limited`); }
    else assert.match(r.rest, /\bauthenticate\b/, `${r.method.toUpperCase()} ${r.p} must authenticate`);
  }
  const found = new Set(routes.map((r) => r.p)); for (const p of PUBLIC) assert.ok(found.has(p), `public route ${p} disappeared; update the allowlist deliberately`);
});

test("sign-in and reset also have per-email limits, so one address cannot be flooded from many IPs", () => {
  const src = read("routes/account.routes.js");
  for (const name of ["acct-login-email", "acct-reset-email", "acct-signup-email"]) assert.ok(src.includes(name), name);
});

test("webhooks verify the caller before trusting the body", () => {
  assert.match(read("routes/whatsapp.routes.js"), /whatsappSignature\(/);
  assert.match(read("routes/duffelWebhook.routes.js"), /verifyDuffelSignature\(/);
  assert.match(read("routes/payments.routes.js"), /verifyWebhookSignature\(/);
});

test("the app sends security headers and has no wildcard CORS", () => {
  assert.match(app, /app\.use\(helmet\(\)\)/);
  assert.ok(!/origin:\s*(true|"\*"|'\*')/.test(app), "CORS must come from ALLOWED_ORIGINS, never a wildcard");
});

test("no route file builds SQL by concatenating request data", () => {
  const dirs = ["routes", "repositories", "services"];
  const bad = [];
  for (const d of dirs) for (const f of fs.readdirSync(path.join(SRC, d)).filter((x) => x.endsWith(".js"))) {
    const text = read(`${d}/${f}`);
    for (const m of text.matchAll(/(?:db|q|client)\.query\(\s*(`[^`]*\$\{[^}]*(?:req\.|body\.|params\.|query\.)[^}]*\}[^`]*`|"[^"]*"\s*\+\s*(?:req|body|params|query)\b)/g)) bad.push(`${d}/${f}: ${m[0].slice(0, 80)}`);
  }
  assert.deepEqual(bad, []);
});
