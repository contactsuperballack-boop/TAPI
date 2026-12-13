const test = require("node:test");
const assert = require("node:assert/strict");
const { createLoginGuard, createMemoryThrottleStore, DEFAULT_POLICY } = require("../../src/services/loginGuard");
const { createAuthService } = require("../../src/services/authService");
const { createMailer } = require("../../src/services/mailer");
const { errorHandler } = require("../../src/middleware/errorHandler");

function rig() {
  let t = new Date("2026-12-07T09:00:00Z"); const store = createMemoryThrottleStore();
  const guard = createLoginGuard({ store, now: () => t, pepper: "test" });
  return { guard, store, advance: (ms) => { t = new Date(t.getTime() + ms); } };
}
const fail = async (g, email, ip, n = 1) => { for (let i = 0; i < n; i++) await g.recordFailure({ email, ip }); };
const blocked = async (g, email, ip) => { try { await g.check({ email, ip }); return null; } catch (e) { return e; } };

test("5 failures for one email from one IP lock that pair for 15 minutes, with a Retry-After", async () => {
  const { guard, advance } = rig();
  await fail(guard, "ada@x.com", "1.1.1.1", 4); assert.equal(await blocked(guard, "ada@x.com", "1.1.1.1"), null);
  await fail(guard, "ada@x.com", "1.1.1.1", 1);
  const e = await blocked(guard, "ada@x.com", "1.1.1.1");
  assert.equal(e.status, 429); assert.equal(e.code, "TOO_MANY_ATTEMPTS"); assert.ok(e.retryAfterSeconds > 800 && e.retryAfterSeconds <= 900);
  advance(15 * 60_000 + 1000); assert.equal(await blocked(guard, "ada@x.com", "1.1.1.1"), null);
});

test("unknown emails are throttled exactly like real ones, so lockout reveals nothing about which accounts exist", async () => {
  const a = rig(), b = rig();
  await fail(a.guard, "real@x.com", "2.2.2.2", 5); await fail(b.guard, "nobody-here@x.com", "2.2.2.2", 5);
  const ea = await blocked(a.guard, "real@x.com", "2.2.2.2"), eb = await blocked(b.guard, "nobody-here@x.com", "2.2.2.2");
  assert.equal(ea.status, eb.status); assert.equal(ea.detail, eb.detail); assert.equal(ea.retryAfterSeconds, eb.retryAfterSeconds);
});

test("lockout from one IP does not lock the real owner out from another IP (limits lockout abuse)", async () => {
  const { guard } = rig();
  await fail(guard, "ada@x.com", "6.6.6.6", 5);
  assert.ok(await blocked(guard, "ada@x.com", "6.6.6.6"));
  assert.equal(await blocked(guard, "ada@x.com", "9.9.9.9"), null);
});

test("a distributed guess at one account (many IPs) locks the account, except for IPs that recently signed in successfully", async () => {
  const { guard } = rig();
  await guard.recordSuccess({ email: "ada@x.com", ip: "8.8.8.8" }); // the owner's usual network
  for (let i = 0; i < 15; i++) await fail(guard, "ada@x.com", `10.0.0.${i}`, 1);
  assert.ok(await blocked(guard, "ada@x.com", "10.0.1.1"), "a new IP is locked out of that account");
  assert.equal(await blocked(guard, "ada@x.com", "8.8.8.8"), null, "the trusted IP still gets in");
});

test("credential stuffing: 30 failures from one IP across many emails blocks that IP for everyone it tries", async () => {
  const { guard } = rig();
  for (let i = 0; i < 30; i++) await fail(guard, `user${i}@x.com`, "7.7.7.7", 1);
  assert.ok(await blocked(guard, "user99@x.com", "7.7.7.7"));
  assert.equal(await blocked(guard, "user99@x.com", "7.7.7.8"), null);
});

test("repeat offenders wait longer: each new lock doubles, capped at 24 hours", async () => {
  const { guard, advance } = rig();
  await fail(guard, "ada@x.com", "1.1.1.1", 5); const first = (await blocked(guard, "ada@x.com", "1.1.1.1")).retryAfterSeconds;
  advance(first * 1000 + 1000); await fail(guard, "ada@x.com", "1.1.1.1", 5);
  const second = (await blocked(guard, "ada@x.com", "1.1.1.1")).retryAfterSeconds;
  assert.ok(second > first * 1.8 && second < first * 2.2, `${first} -> ${second}`);
  for (let i = 0; i < 12; i++) { advance(25 * 3600_000); await fail(guard, "ada@x.com", "1.1.1.1", 5); }
  assert.ok((await blocked(guard, "ada@x.com", "1.1.1.1")).retryAfterSeconds <= 24 * 3600);
});

test("a success clears the pair and account counters; an old failure window expires on its own", async () => {
  const { guard, advance } = rig();
  await fail(guard, "ada@x.com", "1.1.1.1", 4); await guard.recordSuccess({ email: "ada@x.com", ip: "1.1.1.1" });
  await fail(guard, "ada@x.com", "1.1.1.1", 4); assert.equal(await blocked(guard, "ada@x.com", "1.1.1.1"), null);
  advance(16 * 60_000); await fail(guard, "ada@x.com", "1.1.1.1", 4); assert.equal(await blocked(guard, "ada@x.com", "1.1.1.1"), null, "failures older than the window do not add up");
});

test("email case and ::ffff: IPv4-mapped addresses cannot be used to dodge the counters", async () => {
  const { guard } = rig();
  await fail(guard, "Ada@X.com", "::ffff:1.1.1.1", 3); await fail(guard, " ada@x.COM ", "1.1.1.1", 2);
  assert.ok(await blocked(guard, "ada@x.com", "1.1.1.1"));
});

test("storage never holds an email address or an IP in clear", async () => {
  const { guard, store } = rig(); await fail(guard, "ada@x.com", "1.1.1.1", 1);
  const dump = JSON.stringify([...store.rows.values()]);
  assert.ok(!dump.includes("ada@x.com") && !dump.includes("1.1.1.1"));
});

test("Retry-After header is sent with the 429 problem response", () => {
  const e = Object.assign(new (require("../../src/domain/errors").ApiError)("TOO_MANY_ATTEMPTS", 429, "Too many attempts", "wait"), { retryAfterSeconds: 120 });
  const headers = {}; const res = { set: (k, v) => { headers[k] = v; return res; }, status() { return res; }, type() { return res; }, json() { return res; } };
  errorHandler(e, { originalUrl: "/v1/account/login", correlationId: "c" }, res, () => {});
  assert.equal(headers["Retry-After"], "120");
});

test("password reset by email lifts the account lock (the owner proved control of the inbox)", async () => {
  const { guard } = rig();
  for (let i = 0; i < 15; i++) await fail(guard, "ada@x.com", `10.0.0.${i}`, 1);
  assert.ok(await blocked(guard, "ada@x.com", "10.0.9.9")); await guard.clearAccount({ email: "ada@x.com" });
  assert.equal(await blocked(guard, "ada@x.com", "10.0.9.9"), null);
});

test("policy defaults are the documented ones", () => {
  assert.deepEqual([DEFAULT_POLICY.acct_ip.max, DEFAULT_POLICY.acct.max, DEFAULT_POLICY.ip.max], [5, 15, 30]);
});

test("staff sessions end after 12 idle hours; traveller sessions are not cut by the idle rule", async () => {
  const { createAuthService, STAFF_IDLE_MS } = require("../../src/services/authService");
  let t = new Date("2026-12-07T09:00:00Z");
  const row = (role) => ({ id: "s", user_id: "u", role, expires_at: new Date("2026-12-14T00:00:00Z"), revoked_at: null, last_used_at: new Date("2026-12-07T09:00:00Z"), user_status: "active", membership_status: "active", agency_status: "active", agency_id: "a", full_name: "N", email: "n@x.com", email_verified_at: new Date() });
  let current = row("agent");
  const svc = createAuthService({ repo: { findSession: async () => current, touchSession: async () => {} }, mailer: createMailer("memory"), now: () => t });
  assert.ok(await svc.authenticateSession("tps_x"), "fresh staff session works");
  t = new Date(t.getTime() + STAFF_IDLE_MS + 60_000); assert.equal(await svc.authenticateSession("tps_x"), null, "idle staff session is rejected");
  current = row("traveller"); assert.ok(await svc.authenticateSession("tps_x"), "traveller is not subject to the staff idle rule");
  assert.equal(STAFF_IDLE_MS, 12 * 3600_000);
});
