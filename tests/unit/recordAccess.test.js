// Record-level access: who may open which trip, and a ratchet on queries that fetch or change a tenant row by id alone.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"); const path = require("path");
const { canAccessTrip, checkApprover, travellerMayCall } = require("../../src/domain/access");
const ROOT = path.join(__dirname, "../..");

const A = "agency-a", B = "agency-b";
const trips = { own: { agency_id: A, traveler_id: "t1", status: "researching" }, other: { agency_id: A, traveler_id: "t2" }, unassigned: { agency_id: A, traveler_id: null }, foreign: { agency_id: B, traveler_id: "t1" } };
const who = {
  traveller1: { type: "session", role: "traveller", agencyId: A, travelerId: "t1", emailVerified: true },
  travellerNoProfile: { type: "session", role: "traveller", agencyId: A, travelerId: null },
  agentA: { type: "session", role: "agent", agencyId: A, emailVerified: true }, adminA: { type: "session", role: "admin", agencyId: A, emailVerified: true },
  agentB: { type: "session", role: "agent", agencyId: B, emailVerified: true }, keyA: { type: "api_key", role: "admin", agencyId: A },
};
// expected[principal] = [own, other traveller's, unassigned, other agency's]
const expected = { traveller1: [true, false, false, false], travellerNoProfile: [false, false, false, false], agentA: [true, true, true, false], adminA: [true, true, true, false], agentB: [false, false, false, true], keyA: [true, true, true, false] };

test("record access matrix: who can open which trip (cross-agency and cross-traveller are always refused)", () => {
  for (const [name, p] of Object.entries(who)) {
    const got = [trips.own, trips.other, trips.unassigned, trips.foreign].map((t) => canAccessTrip(p, t));
    assert.deepEqual(got, expected[name], `${name}: ${JSON.stringify(got)}`);
  }
});
test("missing principal or record is refused, never granted", () => { assert.equal(canAccessTrip(null, trips.own), false); assert.equal(canAccessTrip(who.agentA, null), false); assert.equal(canAccessTrip(undefined, undefined), false); });
test("approval follows record access: a traveller cannot approve someone else's trip, and staff must attest consent", () => {
  assert.equal(checkApprover(who.traveller1, trips.other).reason, "NOT_FOUND");
  assert.equal(checkApprover(who.traveller1, trips.own).ok, true);
  assert.equal(checkApprover({ ...who.traveller1, emailVerified: false }, trips.own).reason, "EMAIL_NOT_VERIFIED");
  assert.equal(checkApprover(who.traveller1, trips.own, { agencySelfBooking: false }).reason, "SELF_BOOKING_DISABLED");
  assert.equal(checkApprover(who.agentA, trips.own).reason, "CONSENT_REQUIRED");
  assert.equal(checkApprover(who.agentA, trips.own, { clientConsent: true }).ok, true);
  assert.equal(checkApprover(who.agentB, trips.own).reason, "NOT_FOUND");
  assert.equal(checkApprover({ ...who.agentA, emailVerified: false }, trips.own, { clientConsent: true }).reason, "EMAIL_NOT_VERIFIED", "unverified staff cannot approve spending either");
});
test("travellers cannot reach staff, admin, other travellers' or path-tricked endpoints", () => {
  for (const [m, p] of [["GET", "/v1/staff"], ["POST", "/v1/staff"], ["GET", "/v1/auth/api-keys"], ["GET", "/v1/treasury/float"], ["GET", "/v1/ops"], ["GET", "/v1/support"], ["GET", "/v1/fulfilment"], ["GET", "/v1/orders/abc"], ["PATCH", "/v1/travelers/abc"], ["GET", "/v1/trips/../staff"], ["GET", "/v1/trips/%2e%2e/staff"], ["GET", "/v1//staff"]]) assert.equal(travellerMayCall(m, p), false, `${m} ${p}`);
  for (const [m, p] of [["GET", "/v1/trips"], ["GET", "/v1/trips/1b4e28ba-2fa1-11d2-883f-0016d3cca427"], ["PATCH", "/v1/travelers/me"], ["GET", "/v1/travelers"], ["POST", "/v1/account/logout-all"]]) assert.equal(travellerMayCall(m, p), true, `${m} ${p}`);
});

test("a traveller who lists travellers gets only themselves (the list is allowed, so the route must narrow it)", () => {
  const src = fs.readFileSync(path.join(ROOT, "src/routes/travelers.routes.js"), "utf8");
  assert.match(src, /const isTraveller = \(req\) => req\.principal && req\.principal\.role === "traveller"/);
  assert.match(src, /router\.get\("\/", async[\s\S]{0,200}if \(isTraveller\(req\)\) \{ const r = await load\(req\.principal\.travelerId, agencyId\); return res\.json\(\{ travelers: r \? \[view\(r\)\] : \[\] \}\); \}/);
});

test("every /:tripId handler loads the trip through loadTrip(), which answers 404 for trips the caller may not see", () => {
  const src = fs.readFileSync(path.join(ROOT, "src/routes/trips.routes.js"), "utf8");
  const parts = src.split(/\n(?=router\.(?:get|post|patch|put|delete)\()/);
  const handlers = parts.filter((p) => /^router\.\w+\("\/:tripId/.test(p));
  assert.ok(handlers.length >= 14, `found ${handlers.length}`);
  const missing = handlers.filter((h) => !/loadTrip\(req\)/.test(h)).map((h) => h.split("\n")[0].slice(0, 70));
  assert.deepEqual(missing, [], "these handlers must call loadTrip(req) before touching the trip");
  assert.match(src, /async function loadTrip[\s\S]{0,300}canAccessTrip\(req\.principal, trip\)\) throw Errors\.NotFound/);
});

// ---- ratchet: statements that read or change a tenant row by id alone ----
// Most are state changes in executors, workers and webhook handlers acting on an id taken from a row that was already
// loaded under the agency filter. They are not reachable with a client-chosen id, and row-level security covers the
// request path. The number must not grow: a new one needs `AND agency_id = $n`, or a conscious baseline bump with a reason.
const BASELINE = 73;
function tenantTables() {
  const t = new Set(), dropped = new Set(); const dir = path.join(ROOT, "src/db/migrations");
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) { const s = fs.readFileSync(path.join(dir, f), "utf8");
    for (const m of s.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(\w+)\s*\(([\s\S]*?)\n\);/g)) if (/^\s*agency_id\s/m.test(m[2])) t.add(m[1]);
    for (const m of s.matchAll(/ALTER TABLE (\w+)\s+ADD COLUMN (?:IF NOT EXISTS )?agency_id/g)) t.add(m[1]);
    for (const m of s.matchAll(/DROP TABLE (?:IF EXISTS )?(\w+)/g)) dropped.add(m[1]); }
  return new Set([...t].filter((x) => !dropped.has(x)));
}
function unscopedById() {
  const tables = tenantTables(); const hits = [];
  for (const dir of ["repositories", "services", "routes"]) for (const f of fs.readdirSync(path.join(ROOT, "src", dir)).filter((x) => x.endsWith(".js"))) {
    const s = fs.readFileSync(path.join(ROOT, "src", dir, f), "utf8");
    for (const m of s.matchAll(/`((?:SELECT|UPDATE|DELETE)[^`]*?)`/g)) { const q = m[1]; const t = q.match(/(?:FROM|UPDATE)\s+(\w+)/); if (!t || !tables.has(t[1]) || q.includes("agency_id")) continue; if (/WHERE[^;]*\b(?:\w+\.)?id\s*=\s*\$1/.test(q)) hits.push(`${dir}/${f}: ${q.replace(/\s+/g, " ").slice(0, 70)}`); }
  }
  return hits;
}
test("ratchet: queries on tenant tables that use an id without an agency filter must not increase", () => {
  const hits = unscopedById();
  assert.ok(hits.length <= BASELINE, `${hits.length} id-only statements (baseline ${BASELINE}). Add "AND agency_id = $n" to the new one(s):\n${hits.slice(-5).join("\n")}`);
  if (hits.length < BASELINE) console.log(`note: ${BASELINE - hits.length} fewer id-only statements than the baseline; lower BASELINE to ${hits.length}`);
});
test("the request-path repositories that return records to the client always filter by agency", () => {
  for (const f of ["trips.js", "travelers.js"].filter((x) => fs.existsSync(path.join(ROOT, "src/repositories", x)))) {
    const s = fs.readFileSync(path.join(ROOT, "src/repositories", f), "utf8");
    for (const m of s.matchAll(/async (get|list)\([^)]*\)[\s\S]{0,400}?`(SELECT[^`]*)`/g)) assert.ok(/agency_id/.test(m[2]), `${f} ${m[1]}() must filter by agency_id`);
  }
});
