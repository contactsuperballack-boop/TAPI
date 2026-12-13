#!/usr/bin/env node
// IDOR and isolation probe for a RUNNING TAPI (staging only). IDOR = "insecure direct object reference": changing an id
// in a URL to read someone else's record. You provide sessions for two different people; the probe lists what person A
// owns, then asks for each of those records as person B, and reports anything that is not a clean "not found".
//
//   PROBE_A_TOKEN=...  PROBE_B_TOKEN=...   node scripts/idor-probe.js https://staging.example --i-own-this
//     A and B in DIFFERENT agencies              -> tenant isolation
//   PROBE_T1_TOKEN=...  PROBE_T2_TOKEN=...
//     two travellers in the SAME agency          -> user isolation (traveller cannot read another traveller's records)
//
// Expected answer for someone else's record: 404 (not 403: a 403 confirms the record exists). 200 is a critical leak.
// Read-only. It never modifies data.
const RESOURCES = [
  { name: "trips", list: "/v1/trips", listKey: "trips", read: ["/v1/trips/{id}", "/v1/trips/{id}/events", "/v1/trips/{id}/documents", "/v1/trips/{id}/messages"] },
  { name: "ops cases", list: "/v1/ops?scope=all", listKey: "cases", read: ["/v1/ops/{id}"], staffOnly: true },
  { name: "booking requests", list: "/v1/fulfilment?scope=all", listKey: "requests", read: ["/v1/fulfilment/{id}"], staffOnly: true },
  { name: "support tickets", list: "/v1/support?status=all", listKey: "tickets", read: ["/v1/support/{id}"], staffOnly: true },
];
const LIST_ONLY = [{ name: "travellers", list: "/v1/travelers", listKey: "travelers" }];

const idsOf = (body, key) => { const arr = Array.isArray(body) ? body : Array.isArray(body && body[key]) ? body[key] : []; return arr.map((r) => r && (r.id || r.ticketId || r.caseId)).filter(Boolean).map(String); };

async function runIdorProbe({ baseUrl, fetchFn = fetch, tokens }) {
  const results = []; const rec = (id, severity, ok, detail) => results.push({ id, severity, ok, detail });
  const call = async (token, path) => {
    try { const r = await fetchFn(baseUrl + path, { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } }); let json = null; try { json = JSON.parse(await r.text()); } catch (_) { /* not json */ } return { status: r.status, json }; }
    catch (e) { return { status: 0, json: null }; }
  };
  async function pair(label, ownerToken, otherToken, { staffOnly = false } = {}) {
    for (const res of [...RESOURCES.filter((r) => !staffOnly || r.staffOnly !== false), ...LIST_ONLY]) {
      const owned = await call(ownerToken, res.list);
      if (owned.status !== 200) { rec(`${label}:${res.name}:setup`, "low", true, `skipped: ${res.list} answered ${owned.status} for the owner`); continue; }
      const ids = idsOf(owned.json, res.listKey);
      // 1. the other person's LIST must not contain the owner's records, even if they send an agency override
      const theirs = await call(otherToken, res.list);
      if (theirs.status === 200) { const leaked = idsOf(theirs.json, res.listKey).filter((id) => ids.includes(id)); rec(`${label}:${res.name}:list-leak`, "critical", leaked.length === 0, leaked.length ? `${leaked.length} of the owner's ${res.name} appear in the other person's list` : "lists are disjoint"); }
      // 2. direct reads by id
      for (const id of ids.slice(0, 5)) for (const tpl of res.read || []) {
        const path = tpl.replace("{id}", encodeURIComponent(id)); const r = await call(otherToken, path);
        const sev = r.status === 200 ? "critical" : r.status === 403 ? "medium" : "low";
        rec(`${label}:${res.name}:read:${tpl}`, sev, r.status === 404 || r.status === 401, `${path.slice(0, 60)} as the other person -> ${r.status} (want 404${r.status === 403 ? "; 403 confirms the record exists" : ""})`);
      }
      if (!ids.length) rec(`${label}:${res.name}:coverage`, "low", true, `no ${res.name} to test; create some in staging for better coverage`);
    }
  }
  if (tokens.a && tokens.b) await pair("tenant", tokens.a, tokens.b);
  if (tokens.b && tokens.a) await pair("tenant-reverse", tokens.b, tokens.a);
  if (tokens.t1 && tokens.t2) await pair("traveller", tokens.t1, tokens.t2, { staffOnly: true });
  if (!(tokens.a && tokens.b) && !(tokens.t1 && tokens.t2)) rec("setup", "high", false, "no token pairs supplied: set PROBE_A_TOKEN and PROBE_B_TOKEN (two agencies) and/or PROBE_T1_TOKEN and PROBE_T2_TOKEN (two travellers)");
  return results;
}
function summarise(results) { const failed = results.filter((r) => !r.ok); return { total: results.length, failed, critical: failed.filter((r) => r.severity === "critical").length, high: failed.filter((r) => r.severity === "high").length }; }

if (require.main === module) {
  const url = (process.argv[2] || "").replace(/\/$/, "");
  if (!/^https?:\/\//.test(url) || !process.argv.includes("--i-own-this")) { console.error("Usage: PROBE_A_TOKEN=.. PROBE_B_TOKEN=.. node scripts/idor-probe.js <base-url> --i-own-this\nOnly against a system you own or are authorised to test."); process.exit(2); }
  const tokens = { a: process.env.PROBE_A_TOKEN, b: process.env.PROBE_B_TOKEN, t1: process.env.PROBE_T1_TOKEN, t2: process.env.PROBE_T2_TOKEN };
  runIdorProbe({ baseUrl: url, tokens }).then((r) => { for (const x of r) console.log(`${x.ok ? "PASS" : "FAIL"}  ${x.severity.padEnd(8)} ${x.id.padEnd(52)} ${x.detail}`); const s = summarise(r); console.log(`\n${s.total} checks, ${s.failed.length} failed (${s.critical} critical).`); process.exit(s.critical + s.high ? 1 : 0); });
}
module.exports = { runIdorProbe, summarise, idsOf };
