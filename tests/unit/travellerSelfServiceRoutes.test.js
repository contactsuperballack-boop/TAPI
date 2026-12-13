// Audit regression: every self-service route that REQUIRES a traveller session must be reachable by a traveller session.
// (The middleware is deny-by-default for travellers; the WhatsApp-link and LetsFG-connect routes were unreachable.)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { travellerMayCall } = require("../../src/domain/access");

test("every traveller-only account route is allowed by the traveller allowlist", () => {
  const src = fs.readFileSync(path.join(__dirname, "../../src/routes/account.routes.js"), "utf8");
  const routes = [...src.matchAll(/router\.(get|post|patch|delete)\("(\/[^"]*)"/g)].map((m) => ({ method: m[1].toUpperCase(), path: m[2] }));
  const selfService = routes.filter((r) => /^\/(whatsapp|letsfg)\//.test(r.path) && !r.path.endsWith("/callback")); // the callback is unauthenticated by design
  assert.ok(selfService.length >= 5, `expected to find the WhatsApp/LetsFG routes, found ${selfService.length}`);
  for (const r of selfService) assert.equal(travellerMayCall(r.method, `/v1/account${r.path}`), true, `${r.method} /v1/account${r.path} is traveller-only but blocked for travellers`);
});

test("the allowlist stays tight: staff-only and unrelated account routes remain blocked for travellers", () => {
  for (const [m, p] of [["POST", "/v1/account/signup-staff"], ["GET", "/v1/account/letsfg/callback/../x"], ["DELETE", "/v1/account/letsfg/connect"], ["GET", "/v1/support"], ["POST", "/v1/ops/1/resolve"], ["GET", "/v1/account/whatsapp/link-challenge"]]) {
    assert.equal(travellerMayCall(m, p), false, `${m} ${p}`);
  }
});
