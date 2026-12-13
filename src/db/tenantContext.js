// Per-request tenant context for row-level security (migration 039).
//
// Two connections to the same database:
//   ownerPool  DATABASE_URL      the table owner: migrations, background workers, webhooks, the sign-in path. Policies do not apply.
//   appPool    DATABASE_URL_APP  the restricted role tapi_app (NOBYPASSRLS): everything that runs for a signed-in request.
//
// `authenticate` wraps the rest of the request in runWithTenant(agencyId, ...). While that context is active and
// RLS_MODE=enforce, every query runs as tapi_app inside a transaction that first sets `app.agency_id`, so Postgres itself
// refuses rows of other agencies. Outside a request (no context) queries use the owner connection, as before.
// If the context were ever lost the query falls back to the owner connection: RLS is defence in depth, not the only wall.
const { AsyncLocalStorage } = require("node:async_hooks");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createDatabase({ ownerPool, appPool = null, mode = "off" }) {
  const als = new AsyncLocalStorage();
  const tenantId = () => { const s = als.getStore(); return s && s.agencyId ? s.agencyId : null; };
  const enforcing = () => mode === "enforce" && !!appPool && !!tenantId();
  const setTenant = (client, id) => {
    if (!UUID.test(String(id))) throw new Error("Refusing to set a tenant that is not a UUID."); // the setting is the security boundary
    return client.query("SELECT set_config('app.agency_id', $1, true)", [id]);                  // true = local to this transaction
  };

  async function query(text, params) {
    if (!enforcing()) return ownerPool.query(text, params);
    const id = tenantId(); const client = await appPool.connect();
    try {
      await client.query("BEGIN"); await setTenant(client, id);
      const result = await client.query(text, params);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try { await client.query("ROLLBACK"); } catch (_) { /* connection already broken */ }
      throw err;
    } finally { client.release(); }
  }

  async function withTransaction(fn) {
    const scoped = enforcing(); const id = scoped ? tenantId() : null;
    const client = await (scoped ? appPool : ownerPool).connect();
    try {
      await client.query("BEGIN"); if (scoped) await setTenant(client, id);
      const result = await fn({ query: (text, params) => client.query(text, params) });
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try { await client.query("ROLLBACK"); } catch (_) { /* connection already broken */ }
      throw err;
    } finally { client.release(); }
  }

  return { query, withTransaction, runWithTenant: (agencyId, fn) => als.run({ agencyId }, fn), currentTenant: tenantId, isEnforcing: enforcing, mode, ownerPool, appPool };
}
module.exports = { createDatabase, UUID };
