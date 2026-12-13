// "Server logic" tripwires: the facts that decide money and access come from the server, never from the browser.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"); const path = require("path");
const { rateLimit, perPrincipalLimiter, resetBuckets } = require("../../src/middleware/rateLimiter");
const SRC = path.join(__dirname, "../../src"); const read = (f) => fs.readFileSync(path.join(SRC, f), "utf8");
const handler = (src, startsWith) => { const parts = src.split(/\n(?=router\.(?:get|post|patch|put|delete)\()/); return parts.find((p) => p.startsWith(startsWith)) || ""; };

test("approval price comes from the stored quote; the browser can only acknowledge it", () => {
  const h = handler(read("routes/trips.routes.js"), 'router.post("/:tripId/items/:itemId/approve"');
  assert.ok(h, "approve handler found");
  assert.match(h, /Number\(acknowledgedPrice\) !== Number\(item\.quoted_price\)/); assert.match(h, /PRICE_MISMATCH/);
  assert.match(h, /price: item\.quoted_price, currency: item\.currency/, "the approval is built from the server's price");
});
test("refund amounts and payment totals come from stored records, never from the request", () => {
  const orders = read("routes/orders.routes.js");
  assert.match(orders, /amountMinor: Number\(payment\.captured_minor/);
  assert.ok(!/amountMinor:\s*Number\(req\.body/.test(orders) && !/amount:\s*req\.body/.test(orders));
});
test("no route reads the agency, the owner, a price, a total or a role from a request body to decide who or how much", () => {
  const bad = [];
  for (const f of fs.readdirSync(path.join(SRC, "routes")).filter((x) => x.endsWith(".js"))) read(`routes/${f}`).split("\n").forEach((line, i) => {
    const SENSITIVE = "agencyId|agency_id|ownerId|userId|totalPrice|quotedPrice|quoted_price|priceMinor|capturedMinor|role";
    if (new RegExp(`req\\.body\\.(${SENSITIVE})\\b`).test(line)) bad.push(`${f}:${i + 1}`);                              // req.body.agencyId
    if (new RegExp(`const\\s*\\{[^}]*\\b(${SENSITIVE})\\b[^}]*\\}\\s*=\\s*req\\.body`).test(line)) bad.push(`${f}:${i + 1}`); // const { agencyId } = req.body
  });
  assert.deepEqual(bad, []);
});
test("the payment return URL can only point back into this application", () => {
  const src = read("routes/orders.routes.js");
  assert.match(src, /requested\.origin !== publicApp\.origin/); assert.match(src, /requested\.username \|\| requested\.password/);
});
test("money-moving routes require an idempotency key so a retry cannot charge or book twice", () => {
  const trips = read("routes/trips.routes.js"), orders = read("routes/orders.routes.js");
  assert.match(trips, /\/:tripId\/items\/:itemId\/(checkout|book)/); assert.match(trips + orders, /requireIdempotencyKey/);
});

test("expensive routes carry a per-person limit as well as the per-agency one", () => {
  const app = read("app.js");
  for (const name of ["flights", "hotels", "trips", "orders", "travelers"]) assert.match(app, new RegExp(`perTenantLimiter\\(\\{ name: "${name}"[^\\n]*perPrincipalLimiter\\(\\{ name: "${name}-person"`), `${name} needs both limiters`);
});
test("one person cannot use up the shared allowance of everyone else in the same agency", async () => {
  resetBuckets();
  const mw = perPrincipalLimiter({ name: "t-person", capacity: 3, refillPerSecond: 0.001 });
  const call = async (userId) => { let status = 200; const res = { status(s) { status = s; return res; }, set() { return res; }, type() { return res; }, json() { return res; } }; await mw({ tenant: { agencyId: "direct" }, principal: { userId }, ip: "1.1.1.1" }, res, () => {}); return status; };
  const heavy = []; for (let i = 0; i < 5; i++) heavy.push(await call("abusive")); const other = await call("calm");
  assert.deepEqual(heavy.slice(0, 3), [200, 200, 200]); assert.ok(heavy.slice(3).every((s) => s === 429)); assert.equal(other, 200);
});
