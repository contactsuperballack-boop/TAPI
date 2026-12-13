const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"); const path = require("path");
const { createDatabase } = require("../../src/db/tenantContext");

const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222";
function fakePool(name, log) {
  return { query: async (t, p) => { log.push([name, "pool.query", t, p]); return { rows: [], rowCount: 0 }; },
    connect: async () => ({ query: async (t, p) => { log.push([name, "client", t.replace(/\s+/g, " ").slice(0, 60), p]); if (/FAIL_ME/.test(t)) throw new Error("boom"); return { rows: [], rowCount: 0 }; }, release: () => log.push([name, "release"]) }) };
}

test("mode off: everything uses the owner pool, tenant context or not", async () => {
  const log = []; const d = createDatabase({ ownerPool: fakePool("owner", log), appPool: fakePool("app", log), mode: "off" });
  await d.runWithTenant(A, () => d.query("SELECT 1")); await d.query("SELECT 2");
  assert.ok(log.every((l) => l[0] === "owner")); assert.equal(d.isEnforcing(), false);
});
test("enforce + tenant: query runs as the restricted pool inside BEGIN / set_config / query / COMMIT", async () => {
  const log = []; const d = createDatabase({ ownerPool: fakePool("owner", log), appPool: fakePool("app", log), mode: "enforce" });
  await d.runWithTenant(A, () => d.query("SELECT * FROM trips WHERE id=$1", ["t1"]));
  assert.deepEqual(log.map((l) => l[2] || l[1]), ["BEGIN", "SELECT set_config('app.agency_id', $1, true)", "SELECT * FROM trips WHERE id=$1", "COMMIT", "release"]);
  assert.ok(log.every((l) => l[0] === "app")); assert.deepEqual(log[1][3], [A]);
});
test("enforce without a tenant context uses the owner pool (workers, webhooks, sign-in)", async () => {
  const log = []; const d = createDatabase({ ownerPool: fakePool("owner", log), appPool: fakePool("app", log), mode: "enforce" });
  await d.query("SELECT 1"); assert.deepEqual(log.map((l) => l[0]), ["owner"]); assert.equal(d.currentTenant(), null);
});
test("a failing query rolls back, releases the connection and rethrows", async () => {
  const log = []; const d = createDatabase({ ownerPool: fakePool("owner", log), appPool: fakePool("app", log), mode: "enforce" });
  await assert.rejects(d.runWithTenant(A, () => d.query("SELECT FAIL_ME")), /boom/);
  const steps = log.map((l) => l[2] || l[1]); assert.ok(steps.includes("ROLLBACK") && steps.at(-1) === "release" && !steps.includes("COMMIT"));
});
test("withTransaction sets the tenant right after BEGIN and commits; on error it rolls back", async () => {
  const log = []; const d = createDatabase({ ownerPool: fakePool("owner", log), appPool: fakePool("app", log), mode: "enforce" });
  const out = await d.runWithTenant(B, () => d.withTransaction(async (q) => { await q.query("UPDATE x SET y=1"); return "done"; }));
  assert.equal(out, "done"); assert.deepEqual(log.map((l) => l[2] || l[1]), ["BEGIN", "SELECT set_config('app.agency_id', $1, true)", "UPDATE x SET y=1", "COMMIT", "release"]);
  const log2 = []; const d2 = createDatabase({ ownerPool: fakePool("owner", log2), appPool: fakePool("app", log2), mode: "enforce" });
  await assert.rejects(d2.runWithTenant(B, () => d2.withTransaction(async () => { throw new Error("nope"); })), /nope/); assert.ok(log2.some((l) => l[2] === "ROLLBACK"));
});
test("a tenant that is not a UUID is refused before it can reach the database setting", async () => {
  const log = []; const d = createDatabase({ ownerPool: fakePool("owner", log), appPool: fakePool("app", log), mode: "enforce" });
  await assert.rejects(d.runWithTenant("x'; DROP TABLE trips;--", () => d.query("SELECT 1")), /not a UUID/);
  assert.ok(!log.some((l) => /DROP/.test(String(l[2]))) && !log.some((l) => l[2] === "COMMIT"));
});
test("two requests running at the same time never see each other's tenant", async () => {
  const seen = []; const pool = { query: async () => ({ rows: [] }), connect: async () => ({ query: async (t, p) => { if (/set_config/.test(t)) seen.push(p[0]); return { rows: [] }; }, release() {} }) };
  const d = createDatabase({ ownerPool: pool, appPool: pool, mode: "enforce" });
  const results = await Promise.all([A, B, A, B].map((id, i) => d.runWithTenant(id, async () => { await new Promise((r) => setTimeout(r, 15 - i * 3)); await d.query("SELECT 1"); return d.currentTenant(); })));
  assert.deepEqual(results, [A, B, A, B]); assert.equal(seen.length, 4);
});

// ---- static checks on the migration and the wiring ----
const MIGS = path.join(__dirname, "../../src/db/migrations");
function tenantTablesFromMigrations() {
  const tables = new Set(), dropped = new Set();
  for (const f of fs.readdirSync(MIGS).filter((x) => x.endsWith(".sql")).sort()) {
    const s = fs.readFileSync(path.join(MIGS, f), "utf8");
    for (const m of s.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)\s*\(([\s\S]*?)\n\);/g)) if (/^\s*agency_id\s/m.test(m[2])) tables.add(m[1]);
    for (const m of s.matchAll(/ALTER TABLE (\w+)\s+ADD COLUMN (?:IF NOT EXISTS )?agency_id/g)) tables.add(m[1]);
    for (const m of s.matchAll(/DROP TABLE (?:IF EXISTS )?(\w+)/g)) dropped.add(m[1]);
  }
  return [...tables].filter((t) => !dropped.has(t)).sort();
}
test("migration 039 protects every table that has an agency_id, so a new tenant table cannot be forgotten", () => {
  const sql = fs.readFileSync(path.join(MIGS, "039_row_level_security.sql"), "utf8");
  const listed = [...sql.match(/ARRAY\[([\s\S]*?)\]/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]).sort();
  const wanted = tenantTablesFromMigrations().filter((t) => !listed.includes(t) || true);
  const later = fs.readdirSync(MIGS).filter((f) => f > "039_").map((f) => fs.readFileSync(path.join(MIGS, f), "utf8")).join("\n");
  const missing = wanted.filter((t) => !listed.includes(t) && !new RegExp(`ENABLE ROW LEVEL SECURITY[\\s\\S]*${t}|${t}[\\s\\S]*ENABLE ROW LEVEL SECURITY`).test(later));
  assert.deepEqual(missing, [], `tenant tables without row-level security: ${missing.join(", ")}`);
  assert.ok(listed.length >= 41);
  assert.match(sql, /USING \(agency_id = NULLIF\(current_setting\('app\.agency_id', true\), ''\)::uuid\)/); assert.match(sql, /WITH CHECK/);
  assert.ok(!/FORCE ROW LEVEL SECURITY/.test(sql), "owner must stay unrestricted (migrations, workers, sign-in)");
});
test("the restricted role is created without BYPASSRLS and the app wires both connections and the auth hook", () => {
  const roles = fs.readFileSync(path.join(__dirname, "../../docs/security/rls_roles.sql"), "utf8");
  assert.match(roles, /NOBYPASSRLS/); assert.match(roles, /NOSUPERUSER/); assert.ok(!/PASSWORD '[^<]/.test(roles), "no real password in the repository");
  const dbi = fs.readFileSync(path.join(__dirname, "../../src/db/index.js"), "utf8"); assert.match(dbi, /DATABASE_URL_APP/); assert.match(dbi, /createDatabase/);
  const auth = fs.readFileSync(path.join(__dirname, "../../src/middleware/auth.js"), "utf8"); assert.equal((auth.match(/inTenant\(db, req\.tenant\.agencyId, next\)/g) || []).length, 3, "all three credential paths set the tenant");
  const ci = fs.readFileSync(path.join(__dirname, "../../.github/workflows/ci.yml"), "utf8"); assert.match(ci, /integration-rls/); assert.match(ci, /RLS_MODE: enforce/);
});
