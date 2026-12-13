const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { checkProductionConfig } = require("../../src/config/productionChecks");
const { PATTERNS } = require("../../scripts/security-check");

const good = () => ({ NODE_ENV: "production", DATABASE_URL: "postgres://app@db.internal:5432/tapi?sslmode=require", FIELD_ENCRYPTION_KEYS: `k1:${crypto.randomBytes(32).toString("base64")}`,
  INTERNAL_SERVICE_TOKEN: "s".repeat(40), PUBLIC_APP_URL: "https://app.tapi.example", ALLOWED_ORIGINS: "https://app.tapi.example", TRUST_PROXY: "1", MAIL_TRANSPORT: "postmark", RATE_LIMIT_STORE: "redis", RLS_MODE: "enforce", DATABASE_URL_APP: "postgres://tapi_app@db.internal:5432/tapi?sslmode=require" });
const codes = (env, level) => checkProductionConfig(env).filter((i) => !level || i.level === level).map((i) => i.code);

test("a correct production configuration has no errors and no warnings", () => { assert.deepEqual(checkProductionConfig(good()), []); });
test("outside production nothing is enforced", () => { assert.deepEqual(checkProductionConfig({ NODE_ENV: "development" }), []); });
test("missing database, encryption key, service token and https URL are all startup errors", () => {
  const c = codes({ NODE_ENV: "production", PUBLIC_APP_URL: "http://x" }, "error");
  for (const code of ["DATABASE_URL_MISSING", "FIELD_KEY_MISSING", "SERVICE_TOKEN_WEAK", "PUBLIC_URL_NOT_HTTPS"]) assert.ok(c.includes(code), code);
});
test("an invalid field encryption key is an error that never echoes the key", () => {
  const env = { ...good(), FIELD_ENCRYPTION_KEYS: "k1:not-32-bytes" };
  const issues = checkProductionConfig(env); assert.ok(issues.some((i) => i.code === "FIELD_KEY_INVALID"));
  assert.ok(!JSON.stringify(issues).includes("not-32-bytes"));
});
test("test-only switches cannot be left on in production", () => {
  const c = codes({ ...good(), DISABLE_RATE_LIMIT: "true", LOGIN_GUARD_DISABLED: "true" }, "error");
  assert.ok(c.includes("RATE_LIMIT_DISABLED") && c.includes("LOGIN_GUARD_DISABLED"));
});
test("wildcard CORS is an error; a non-https origin is a warning", () => {
  assert.ok(codes({ ...good(), ALLOWED_ORIGINS: "*" }, "error").includes("CORS_WILDCARD"));
  assert.ok(codes({ ...good(), ALLOWED_ORIGINS: "http://evil.example" }, "warn").includes("CORS_NOT_HTTPS"));
});
test("payments: enabled without keys fails; a test key with live payments fails", () => {
  const c = codes({ ...good(), PAYSTACK_ENABLED: "true" }, "error"); assert.ok(c.includes("PAYSTACK_KEY_MISSING") && c.includes("PAYSTACK_WEBHOOK_SECRET_MISSING"));
  assert.ok(codes({ ...good(), PAYSTACK_ENABLED: "true", PAYSTACK_SECRET_KEY: "sk_test_" + "a".repeat(20), PAYSTACK_WEBHOOK_SECRET: "w", PAYSTACK_LIVE_PAYMENTS_ENABLED: "true" }, "error").includes("PAYSTACK_TEST_KEY_LIVE"));
});
test("a supplier token without its webhook secret is an error", () => {
  assert.ok(codes({ ...good(), DUFFEL_ACCESS_TOKEN: "t" }, "error").includes("DUFFEL_WEBHOOK_SECRET_MISSING"));
  assert.ok(codes({ ...good(), WHATSAPP_ACCESS_TOKEN: "t" }, "error").includes("WHATSAPP_APP_SECRET_MISSING"));
});
test("warnings: proxy hops, mail and per-instance rate limits", () => {
  const w = codes({ ...good(), TRUST_PROXY: "", MAIL_TRANSPORT: "", RATE_LIMIT_STORE: "" }, "warn");
  for (const code of ["TRUST_PROXY_UNSET", "MAIL_NOT_CONFIGURED", "RATE_LIMIT_PER_INSTANCE"]) assert.ok(w.includes(code), code);
});
test("the secret scanner recognises real-looking secrets but not obvious placeholders", () => {
  const hit = (s) => PATTERNS.some(([, re]) => re.test(s));
  assert.ok(hit("const k = 'sk_live_" + "A1b2C3d4E5f6G7h8I9j0" + "'"));
  assert.ok(hit("-----BEGIN " + "PRIVATE KEY-----"));
  assert.ok(hit("DATABASE_URL=postgres://app:Sup3rSecretPw@db.prod.example.com:5432/tapi"));
  assert.ok(!hit("DATABASE_URL=postgres://postgres:postgres@localhost:5432/tapi"));
  assert.ok(!hit("postgres://user:password@localhost/db"));
});

test("row-level security: enforce needs a separate restricted connection; leaving it off is a warning", () => {
  assert.ok(codes({ ...good(), DATABASE_URL_APP: "" }, "error").includes("RLS_APP_URL_MISSING"));
  assert.ok(codes({ ...good(), DATABASE_URL_APP: good().DATABASE_URL }, "error").includes("RLS_SAME_ROLE"));
  assert.ok(codes({ ...good(), RLS_MODE: "" }, "warn").includes("RLS_OFF"));
});
