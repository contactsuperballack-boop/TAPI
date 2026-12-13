const { Pool, types } = require("pg");

// node-postgres returns NUMERIC columns (price, total_price, markup_amount,
// etc.) as strings by default — this is documented driver behavior, not a
// bug in postgres itself, but it silently breaks the OpenAPI contract
// (which declares these fields as `number`) and any test asserting
// `res.body.totalPrice === 555` rather than `"555"`. Fixed once, centrally,
// here — NOT at each call site, so a new NUMERIC column added later doesn't
// require remembering to convert it everywhere it's read.
// OID 1700 = NUMERIC. parseFloat is fine for money at this scale; if TAPI
// ever needs exact decimal arithmetic beyond what float64 safely represents
// (very large totals, many currencies with odd minor-unit rules), revisit
// with a proper decimal library instead of parseFloat.
types.setTypeParser(1700, (val) => (val === null ? null : parseFloat(val)));

const { createDatabase } = require("./tenantContext");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
// Row-level security (migration 039): requests run as the restricted role when RLS_MODE=enforce. See ./tenantContext.js.
const rlsMode = process.env.RLS_MODE === "enforce" ? "enforce" : "off";
const appPool = rlsMode === "enforce" && process.env.DATABASE_URL_APP ? new Pool({ connectionString: process.env.DATABASE_URL_APP }) : null;
if (rlsMode === "enforce" && !appPool) throw new Error("RLS_MODE=enforce needs DATABASE_URL_APP (the restricted tapi_app connection).");
const database = createDatabase({ ownerPool: pool, appPool, mode: rlsMode });

// query() and withTransaction() are tenant-aware (see ./tenantContext.js): same call shape as before.
// withTransaction(fn): BEGIN/COMMIT around fn, ROLLBACK on error, for state changes that must not partly succeed.
module.exports = {
  query: database.query,
  withTransaction: database.withTransaction,
  runWithTenant: database.runWithTenant,
  currentTenant: database.currentTenant,
  rlsMode,
  pool,
  appPool,
};
