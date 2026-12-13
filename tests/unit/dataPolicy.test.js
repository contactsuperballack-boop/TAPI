const test = require("node:test");
const assert = require("node:assert/strict");
const { RETENTION, retentionFromEnv, DATA_INVENTORY, rulesFor, strictestRules } = require("../../src/domain/dataPolicy");
const { createRetentionService } = require("../../src/services/retention");
const { createDataSubjectService } = require("../../src/services/dataSubject");

const NOW = new Date("2026-12-07T00:00:00Z");
const recorder = (extra = {}) => { const calls = []; return { calls, query: async (t, p) => { calls.push({ t, p }); return { rows: [{ n: 4 }], rowCount: 4, ...extra }; } }; };
const KEPT = /\b(orders|payments|payment_refund_requests|ledger_entries|supplier_ledger_entries|audit_events|audit_logs|prepayment_checkouts|agent_trip_items|agent_trip_approvals|bookings)\b/;

test("retention dry run only counts; it never writes", async () => {
  const db = recorder(); const report = await createRetentionService({ db, now: () => NOW }).run();
  assert.equal(report.length, 8); assert.ok(report.every((r) => r.applied === false && r.rows === 4));
  assert.ok(db.calls.every((c) => /^SELECT count\(\*\)/.test(c.t)), "dry run must be SELECT only");
});
test("retention apply deletes or redacts, and never touches records kept for legal reasons", async () => {
  const db = recorder(); await createRetentionService({ db, now: () => NOW }).run({ apply: true });
  assert.ok(db.calls.every((c) => /^(DELETE|UPDATE)/.test(c.t)));
  for (const c of db.calls) { const target = c.t.match(/^(?:DELETE FROM|UPDATE)\s+(\w+)/)[1]; assert.ok(!KEPT.test(target), `must not modify ${target}`); }
});
test("cut-off dates come from the policy: 30-day sessions, 180-day passports", async () => {
  const db = recorder(); await createRetentionService({ db, now: () => NOW }).run();
  const sessions = db.calls.find((c) => /user_sessions/.test(c.t)).p[0]; assert.equal(sessions.toISOString(), "2026-11-07T00:00:00.000Z");
  const passport = db.calls.find((c) => /travelers/.test(c.t)).p[0]; assert.equal(passport.toISOString(), "2026-06-10T00:00:00.000Z");
});
test("passport purging can be switched off and is configurable by environment", async () => {
  assert.equal(retentionFromEnv({}).passportAfterLastTripDays, 180); assert.equal(retentionFromEnv({ PASSPORT_RETENTION_DAYS: "90" }).passportAfterLastTripDays, 90);
  const off = createRetentionService({ db: recorder(), now: () => NOW, policy: retentionFromEnv({ PASSPORT_RETENTION_DAYS: "0" }) });
  assert.ok(!off.rules().some((r) => r.id === "passports"));
});
test("the passport rule keeps a passport while a trip is undated or recent", () => {
  const r = createRetentionService({ db: recorder(), now: () => NOW }).rules().find((x) => x.id === "passports");
  assert.match(r.where, /t\.end_date IS NULL OR t\.end_date >= /); assert.match(r.where, /NOT EXISTS/);
});
test("every table the retention job touches appears in the data inventory", () => {
  const inventoried = new Set(DATA_INVENTORY.flatMap((d) => d.tables));
  const touched = createRetentionService({ db: recorder(), now: () => NOW }).rules().map((r) => r.table.split(" ")[0]);
  for (const t of touched) assert.ok(inventoried.has(t), `${t} is deleted from but not documented in DATA_INVENTORY`);
});
test("legal-duty records are retained for the financial period", () => { assert.equal(RETENTION.financialRecordYears, 7); assert.ok(DATA_INVENTORY.filter((d) => d.basis === "legal").every((d) => /keep/.test(d.onErasure))); });

test("country rules: Nigeria 72h breach notice; EU and UK map to their regimes; unknown countries get the strict default", () => {
  assert.equal(rulesFor("ng").breachNoticeHours, 72); assert.match(rulesFor("NG").regime, /NDPA/);
  assert.match(rulesFor("FR").regime, /GDPR/); assert.match(rulesFor("GB").regime, /UK GDPR/); assert.equal(rulesFor("KE").breachNoticeHours, 72);
  const u = rulesFor("ZZ"); assert.equal(u.breachNoticeHours, 72); assert.match(u.regime, /strictest/);
});
test("when several countries are involved the shortest clock wins", () => {
  const s = strictestRules(["NG", "US", "GB"]); assert.equal(s.dsarDays, 30); assert.equal(s.breachNoticeHours, 72); assert.equal(s.countries.length, 3);
});

test("erasure anonymises in one transaction, scoped to the agency, and never deletes legal records", async () => {
  const calls = []; let started = 0;
  const db = { withTransaction: async (fn) => { started++; return fn({ query: async (t, p) => { calls.push({ t, p }); return t.startsWith("SELECT") ? { rows: [{ customer_id: "c1", user_id: "u1" }] } : { rows: [], rowCount: 1 }; } }); } };
  const out = await createDataSubjectService({ db }).eraseTraveller({ agencyId: "a1", travelerId: "t1", requestedBy: "user:u9" });
  assert.equal(started, 1); assert.equal(out.erased, true); assert.equal(out.accountClosed, true);
  const all = calls.map((c) => c.t).join("\n");
  assert.match(all, /UPDATE travelers SET first_name='Deleted'/); assert.match(all, /passport_number_enc=NULL/); assert.match(all, /UPDATE users SET status='disabled'/);
  assert.match(all, /UPDATE user_sessions SET revoked_at/); assert.match(all, /INSERT INTO audit_events/);
  for (const c of calls) { assert.ok(!/DELETE FROM (orders|payments|payment_refund_requests|ledger_entries|audit_events|bookings)/.test(c.t), c.t); if (/UPDATE|DELETE/.test(c.t) && !/users|user_sessions|user_tokens/.test(c.t.split("WHERE")[0])) assert.ok(c.p.includes("a1"), `unscoped write: ${c.t.slice(0, 60)}`); }
  assert.ok(!all.includes("DELETE FROM channel_identities"), "identity rows are scrambled, not deleted (database rule)");
});
test("erasure audit event holds no personal data", async () => {
  const calls = []; const db = { withTransaction: async (fn) => fn({ query: async (t, p) => { calls.push({ t, p }); return t.startsWith("SELECT") ? { rows: [{ customer_id: null, user_id: null }] } : { rows: [], rowCount: 0 }; } }) };
  await createDataSubjectService({ db }).eraseTraveller({ agencyId: "a1", travelerId: "t1", requestedBy: "user:u9" });
  const audit = calls.find((c) => /INSERT INTO audit_events/.test(c.t)); assert.deepEqual(JSON.parse(audit.p[3]), { reason: "data_subject_request", hadAccount: false });
});
test("erasing a traveller that is not in this agency is a 404, not a silent no-op", async () => {
  const db = { withTransaction: async (fn) => fn({ query: async () => ({ rows: [] }) }) };
  await assert.rejects(createDataSubjectService({ db }).eraseTraveller({ agencyId: "a1", travelerId: "t-other" }), (e) => e.status === 404);
});
