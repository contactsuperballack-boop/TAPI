// Sign-in guard: account lockout and per-IP failure blocking, designed to work WITH the token-bucket IP rate
// limiter (middleware/rateLimiter.js), not instead of it.
//
//   layer 1  token bucket per IP     (rateLimiter)     smooths bursts, cheap, runs before anything else
//   layer 2  this guard              counts FAILED sign-ins and locks, with memory across requests and instances
//
// Three counters, all tracked even for emails that do not exist, so the answer never reveals whether an account exists:
//   acct_ip  one email from one IP        5 failures / 15 min -> locked 15 min      stops guessing from one machine
//   acct     one email from any IP       15 failures / 60 min -> locked 30 min      stops a distributed guess at one account
//   ip       one IP across all emails    30 failures / 15 min -> locked 15 min      stops credential stuffing
// Repeat offenders are locked for longer (doubling, capped at 24 h). A success clears acct_ip and acct.
//
// Lockout can itself be abused to lock a real person out. Two things limit that:
//   - the per-account lock ('acct') does not apply to an IP that recently signed in to that account successfully
//     ("trusted" for 30 days), so the owner still gets in during an attack from elsewhere;
//   - password reset by email (which proves control of the inbox) clears the account counters.
const crypto = require("crypto");
const { ApiError } = require("../domain/errors");

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const DEFAULT_POLICY = {
  acct_ip: { max: 5, windowMs: 15 * MIN, lockMs: 15 * MIN },
  acct: { max: 15, windowMs: 60 * MIN, lockMs: 30 * MIN },
  ip: { max: 30, windowMs: 15 * MIN, lockMs: 15 * MIN },
  maxLockMs: DAY,
  trustMs: 30 * DAY,
};

const normEmail = (e) => String(e || "").trim().toLowerCase().slice(0, 254);
const normIp = (ip) => String(ip || "unknown").replace(/^::ffff:/, "").slice(0, 64);

function createLoginGuard({ store, now = () => new Date(), policy = DEFAULT_POLICY, pepper = process.env.LOGIN_GUARD_PEPPER || "" }) {
  const digest = (scope, value) => crypto.createHash("sha256").update(`${pepper}|${scope}|${value}`).digest("hex");
  const keys = ({ email, ip }) => {
    const e = normEmail(email), i = normIp(ip);
    return { acct_ip: digest("acct_ip", `${e}|${i}`), acct: digest("acct", e), ip: digest("ip", i), trust: digest("trust", `${e}|${i}`) };
  };
  const locked = (retryAfterSeconds) => Object.assign(
    new ApiError("TOO_MANY_ATTEMPTS", 429, "Too many attempts", "Too many sign-in attempts. Wait a while and try again, or reset your password by email."),
    { retryAfterSeconds });

  return {
    // Throws a 429 if any applicable lock is active. Call BEFORE checking the password.
    async check({ email, ip }) {
      const k = keys({ email, ip }); const t = now();
      const [aip, acct, byIp, trust] = await Promise.all([store.get(k.acct_ip), store.get(k.acct), store.get(k.ip), store.get(k.trust)]);
      const isTrusted = !!(trust && trust.trusted_until && new Date(trust.trusted_until) > t);
      const active = [aip, byIp, isTrusted ? null : acct].filter((r) => r && r.locked_until && new Date(r.locked_until) > t);
      if (active.length) {
        const until = Math.max(...active.map((r) => new Date(r.locked_until).getTime()));
        throw locked(Math.max(1, Math.ceil((until - t.getTime()) / 1000)));
      }
    },
    // Call after a wrong password OR an unknown email (identical treatment).
    async recordFailure({ email, ip }) {
      const k = keys({ email, ip }); const t = now();
      for (const scope of ["acct_ip", "acct", "ip"]) await store.recordFailure(k[scope], scope, { ...policy[scope], maxLockMs: policy.maxLockMs, now: t });
    },
    async recordSuccess({ email, ip }) {
      const k = keys({ email, ip }); const t = now();
      await store.clear(k.acct_ip); await store.clear(k.acct);
      await store.markTrusted(k.trust, "trust", new Date(t.getTime() + policy.trustMs), t);
    },
    // After a verified password reset the owner has proved control of the inbox: lift the account counters.
    async clearAccount({ email }) { const e = normEmail(email); await store.clear(digest("acct", e)); },
    keys,
  };
}

// Shared by every store: given the stored row (or none) and a failure at time `now`, produce the next row.
function nextFailureState(row, { max, windowMs, lockMs, maxLockMs, now }) {
  const t = now.getTime();
  const windowStarted = row ? new Date(row.window_started_at).getTime() : t;
  const fresh = !row || t - windowStarted > windowMs;
  // A long quiet period forgets earlier lockouts, so escalation does not follow someone forever.
  const quiet = !row || !row.last_failure_at || t - new Date(row.last_failure_at).getTime() > maxLockMs;
  const failures = fresh ? 1 : row.failures + 1;
  let lockCount = quiet ? 0 : row.lock_count;
  let lockedUntil = row && row.locked_until && new Date(row.locked_until) > now ? row.locked_until : null;
  if (failures >= max && !lockedUntil) {
    lockedUntil = new Date(t + Math.min(lockMs * 2 ** lockCount, maxLockMs));
    lockCount += 1;
    return { failures: 0, window_started_at: now, last_failure_at: now, lock_count: lockCount, locked_until: lockedUntil };
  }
  return { failures, window_started_at: fresh ? now : row.window_started_at, last_failure_at: now, lock_count: lockCount, locked_until: lockedUntil };
}

// In-memory store: tests and single-process development. Production uses repositories/authThrottles.js (Postgres).
function createMemoryThrottleStore() {
  const rows = new Map();
  return {
    rows,
    async get(key) { return rows.get(key) || null; },
    async recordFailure(key, scope, args) { rows.set(key, { key_hash: key, scope, trusted_until: null, ...rows.get(key), ...nextFailureState(rows.get(key), args) }); },
    async clear(key) { rows.delete(key); },
    async markTrusted(key, scope, until, now) { rows.set(key, { key_hash: key, scope, failures: 0, window_started_at: now, last_failure_at: null, lock_count: 0, locked_until: null, trusted_until: until }); },
  };
}

module.exports = { createLoginGuard, createMemoryThrottleStore, nextFailureState, DEFAULT_POLICY, normEmail, normIp };
