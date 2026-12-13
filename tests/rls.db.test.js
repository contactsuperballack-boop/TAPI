// Row-level security acceptance test. Needs a real Postgres with the restricted role (see docs/security/rls_roles.sql):
//   RLS_MODE=enforce DATABASE_URL_APP=postgres://tapi_app:...@host/db TEST_DATABASE_URL=... npm test -- rls
// Skipped when DATABASE_URL_APP is not set. CI runs it in the "integration-rls" job.
const { resetDatabase, seedAgency, closeDb } = require("./setup");
const enabled = !!process.env.DATABASE_URL_APP && process.env.RLS_MODE === "enforce";
const maybe = enabled ? describe : describe.skip;
let db, A, B;

maybe("row-level security (enforced)", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
    await resetDatabase();
    db = require("../src/db");
    A = await seedAgency("RLS Agency A"); B = await seedAgency("RLS Agency B");
    await db.pool.query(`INSERT INTO customers (agency_id, full_name, email) VALUES ($1,'Ada A','a@example.test'), ($2,'Bola B','b@example.test')`, [A.agencyId, B.agencyId]);
  });
  afterAll(async () => { await closeDb(); });

  test("a request in agency A sees only agency A's rows", async () => {
    const rows = await db.runWithTenant(A.agencyId, async () => (await db.query(`SELECT full_name FROM customers`)).rows);
    expect(rows.map((r) => r.full_name)).toEqual(["Ada A"]);
  });
  test("asking for another agency's row by id returns nothing, even without an agency filter in the SQL", async () => {
    const other = (await db.pool.query(`SELECT id FROM customers WHERE agency_id=$1`, [B.agencyId])).rows[0].id;
    const rows = await db.runWithTenant(A.agencyId, async () => (await db.query(`SELECT id FROM customers WHERE id=$1`, [other])).rows);
    expect(rows).toEqual([]);
  });
  test("writing a row for another agency is refused by the database", async () => {
    await expect(db.runWithTenant(A.agencyId, () => db.query(`INSERT INTO customers (agency_id, full_name, email) VALUES ($1,'Sneaky','s@example.test')`, [B.agencyId]))).rejects.toThrow(/row-level security/i);
  });
  test("updating or deleting another agency's rows touches zero rows", async () => {
    const u = await db.runWithTenant(A.agencyId, () => db.query(`UPDATE customers SET full_name='hacked' WHERE agency_id=$1`, [B.agencyId]));
    const d = await db.runWithTenant(A.agencyId, () => db.query(`DELETE FROM customers WHERE agency_id=$1`, [B.agencyId]));
    expect([u.rowCount, d.rowCount]).toEqual([0, 0]);
    expect((await db.pool.query(`SELECT full_name FROM customers WHERE agency_id=$1`, [B.agencyId])).rows[0].full_name).toBe("Bola B");
  });
  test("transactions are scoped too", async () => {
    const rows = await db.runWithTenant(B.agencyId, () => db.withTransaction(async (q) => (await q.query(`SELECT full_name FROM customers`)).rows));
    expect(rows.map((r) => r.full_name)).toEqual(["Bola B"]);
  });
  test("the context does not leak between requests that run at the same time", async () => {
    const [a, b] = await Promise.all([A, B].map((t) => db.runWithTenant(t.agencyId, async () => { await new Promise((r) => setTimeout(r, 20)); return (await db.query(`SELECT full_name FROM customers`)).rows.map((r) => r.full_name); })));
    expect([a, b]).toEqual([["Ada A"], ["Bola B"]]);
  });
  test("outside a request (workers, migrations) the owner connection still sees everything", async () => {
    expect((await db.query(`SELECT count(*)::int AS n FROM customers`)).rows[0].n).toBe(2);
  });
});
