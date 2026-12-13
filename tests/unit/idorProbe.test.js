// Proves the IDOR probe catches leaks: a fake API with real isolation passes; careless ones are flagged.
const test = require("node:test");
const assert = require("node:assert/strict");
const { runIdorProbe, summarise } = require("../../scripts/idor-probe");

const REC = { a1: { agency: "A", trav: "T1" }, a2: { agency: "A", trav: "T2" }, ta1: { agency: "A", staffOnly: true }, b1: { agency: "B", trav: "T3" } };
const WHO = { tokA: { agency: "A", staff: true }, tokB: { agency: "B", staff: true }, tokT1: { agency: "A", trav: "T1" }, tokT2: { agency: "A", trav: "T2" } };
const res = (status, body) => ({ status, text: async () => JSON.stringify(body ?? {}) });
const canRead = (me, r) => r.agency === me.agency && (me.staff ? true : !r.staffOnly && r.trav === me.trav);

// mode: "secure" | "leaky-read" (200 for any existing id) | "forbidden" (403 instead of 404) | "leaky-list" (trip list ignores the caller)
function api(mode) {
  return async (url, init) => {
    const me = WHO[String(init.headers.Authorization).replace("Bearer ", "")]; const u = new URL(url); const path = u.pathname;
    if (!me) return res(401);
    if (path === "/v1/trips") return res(200, { trips: Object.entries(REC).filter(([, r]) => !r.staffOnly && (mode === "leaky-list" || canRead(me, r))).map(([id]) => ({ id })) });
    if (path === "/v1/support") return me.staff ? res(200, { tickets: Object.entries(REC).filter(([, r]) => r.staffOnly && canRead(me, r)).map(([id]) => ({ id })) }) : res(403);
    if (path === "/v1/ops" || path === "/v1/fulfilment") return me.staff ? res(200, { cases: [], requests: [] }) : res(403);
    if (path === "/v1/travelers") return res(200, { travelers: [] });
    const m = path.match(/^\/v1\/(?:trips|support)\/([^/]+)/);
    if (m) {
      const r = REC[m[1]]; if (!r) return res(404);
      if (mode === "leaky-read") return res(200, { id: m[1] });
      return canRead(me, r) ? res(200, { id: m[1] }) : res(mode === "forbidden" ? 403 : 404);
    }
    return res(404);
  };
}
const run = (mode, tokens) => runIdorProbe({ baseUrl: "https://t.example", fetchFn: api(mode), tokens });

test("tenant isolation: a correct API answers 404 for other agencies' records and shows disjoint lists", async () => {
  const s = summarise(await run("secure", { a: "tokA", b: "tokB" }));
  assert.equal(s.failed.length, 0, JSON.stringify(s.failed.map((f) => f.id + " " + f.detail)));
});
test("tenant isolation: a leaky API (200 for any id) is a critical failure", async () => {
  const s = summarise(await run("leaky-read", { a: "tokA", b: "tokB" }));
  assert.ok(s.critical > 0); assert.ok(s.failed.some((f) => /read:\/v1\/trips\/\{id\}$/.test(f.id)));
});
test("a list that ignores the caller is flagged as a list leak", async () => {
  const s = summarise(await run("leaky-list", { a: "tokA", b: "tokB" }));
  assert.ok(s.failed.some((f) => f.id.endsWith("trips:list-leak") && f.severity === "critical"));
});
test("a 403 for someone else's record is reported (it confirms the record exists), but is not critical", async () => {
  const s = summarise(await run("forbidden", { a: "tokA", b: "tokB" }));
  assert.ok(s.failed.length > 0 && s.critical === 0 && s.failed.every((f) => f.severity === "medium"));
});
test("user isolation: two travellers in one agency cannot read each other's trips", async () => {
  const s = summarise(await run("secure", { t1: "tokT1", t2: "tokT2" }));
  assert.equal(s.failed.length, 0, JSON.stringify(s.failed.map((f) => f.id + " " + f.detail)));
  const bad = summarise(await run("leaky-read", { t1: "tokT1", t2: "tokT2" })); assert.ok(bad.critical > 0);
});
test("running with no token pairs is a failure, not a silent pass", async () => {
  const s = summarise(await runIdorProbe({ baseUrl: "https://t.example", fetchFn: api("secure"), tokens: {} }));
  assert.equal(s.failed[0].id, "setup");
});
