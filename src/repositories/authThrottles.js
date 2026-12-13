// Postgres store for the sign-in guard (services/loginGuard.js). Each failure is applied under a row lock so two
// concurrent wrong passwords cannot both read the same counter and undercount.
const db = require("../db");
const { nextFailureState } = require("../services/loginGuard");

const COLS = "key_hash, scope, failures, window_started_at, last_failure_at, lock_count, locked_until, trusted_until";

const AuthThrottles = {
  async get(key) { const { rows } = await db.query(`SELECT ${COLS} FROM auth_throttles WHERE key_hash=$1`, [key]); return rows[0] || null; },
  async recordFailure(key, scope, args) {
    await db.withTransaction(async (q) => {
      await q.query(`INSERT INTO auth_throttles (key_hash, scope, failures, window_started_at) VALUES ($1,$2,0,$3) ON CONFLICT (key_hash) DO NOTHING`, [key, scope, args.now]);
      const row = (await q.query(`SELECT ${COLS} FROM auth_throttles WHERE key_hash=$1 FOR UPDATE`, [key])).rows[0];
      // A row created a moment ago by the insert above has no failures yet: treat it as new.
      const next = nextFailureState(row.last_failure_at || row.failures ? row : null, args);
      await q.query(`UPDATE auth_throttles SET failures=$2, window_started_at=$3, last_failure_at=$4, lock_count=$5, locked_until=$6, updated_at=now() WHERE key_hash=$1`,
        [key, next.failures, next.window_started_at, next.last_failure_at, next.lock_count, next.locked_until]);
    });
  },
  async clear(key) { await db.query(`DELETE FROM auth_throttles WHERE key_hash=$1`, [key]); },
  async markTrusted(key, scope, until, now) {
    await db.query(`INSERT INTO auth_throttles (key_hash, scope, failures, window_started_at, trusted_until) VALUES ($1,$2,0,$4,$3)
                    ON CONFLICT (key_hash) DO UPDATE SET trusted_until=$3, updated_at=now()`, [key, scope, until, now]);
  },
  // Housekeeping for the retention job: forget idle rows.
  async purgeIdle(olderThan) { const { rowCount } = await db.query(`DELETE FROM auth_throttles WHERE updated_at < $1 AND (locked_until IS NULL OR locked_until < now()) AND (trusted_until IS NULL OR trusted_until < now())`, [olderThan]); return rowCount; },
};
module.exports = { AuthThrottles };
