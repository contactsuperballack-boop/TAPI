// The search-only LetsFG MCP flight adapter, with a recording fake MCP client and fake OAuth service.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { LetsFGMcpFlightAdapter, ALLOWED_TOOLS, refFor, decodeRef } = require("../../src/services/adapters/letsfgMcpFlightAdapter");
const { assertFlightSupplier } = require("../../src/services/flightSupplier.interface");
const { executeFlightBooking } = require("../../src/services/flightBookingExecutor");

const json = (o) => ({ content: [{ type: "text", text: JSON.stringify(o) }] });
function make({ responses = {}, connected = true } = {}) {
  const calls = [];
  const oauth = { getAccessToken: async ({ userId }) => { if (!connected) throw Object.assign(new Error("Connect your LetsFG account"), { code: "LETSFG_NOT_CONNECTED", status: 409 }); return `token-for-${userId}`; } };
  const mcp = { callTool: async (token, tool, args) => { calls.push({ token, tool, args }); const r = responses[tool]; if (!r) throw new Error(`unscripted tool ${tool}`); return typeof r === "function" ? r(args) : r; } };
  return { calls, adapter: new LetsFGMcpFlightAdapter({ oauth, mcp, now: () => new Date("2026-11-22T10:00:00Z"), env: {} }) };
}
const ctx = { agencyId: "ag1", userId: "u1" };
const criteria = { origin: "LOS", destination: "LHR", departDate: "2026-12-15", returnDate: "2026-12-22", adults: 2, children: 1, infants: 0, cabinClass: "business", currency: "NGN" };

test("satisfies the FlightSupplier contract and declares itself search-only", () => {
  const { adapter } = make();
  assert.doesNotThrow(() => assertFlightSupplier(adapter, "letsfg_mcp"));
  assert.equal(adapter.capabilities.bookable, false);
  assert.equal(adapter.capabilities.asyncBooking, false);
});

test("search maps TAPI criteria onto LetsFG's real parameter names, with the caller's own token", async () => {
  const { adapter, calls } = make({ responses: { search_flights: json({ search_id: "ws_X1", offer_count: 0 }) } });
  const r = await adapter.search(criteria, ctx);
  assert.equal(r.supplierSearchRef, "mcp:u1:ws_X1");
  assert.equal(calls[0].token, "token-for-u1");
  assert.deepEqual(calls[0].args, { origin: "LOS", destination: "LHR", date_from: "2026-12-15", return_from: "2026-12-22", adults: 2, children: 1, infants: 0, cabin_class: "C", currency: "NGN", response_mode: "full", max_results: 10 });
});

test("one-way and unspecified cabin: no return_from and no cabin_class are sent", async () => {
  const { adapter, calls } = make({ responses: { search_flights: json({ search_id: "ws_X2" }) } });
  await adapter.search({ origin: "ABV", destination: "LOS", departDate: "2026-12-01", adults: 1 }, ctx);
  assert.ok(!("return_from" in calls[0].args) && !("cabin_class" in calls[0].args) && !("currency" in calls[0].args));
  const { adapter: a2, calls: c2 } = make({ responses: { search_flights: json({ search_id: "ws_X3" }) } });
  for (const [tapi, code] of [["economy", "M"], ["premium", "W"], ["business", "C"], ["first", "F"]]) await a2.search({ ...criteria, returnDate: undefined, cabinClass: tapi }, ctx);
  assert.deepEqual(c2.map((c) => c.args.cabin_class), ["M", "W", "C", "F"]);
});

test("not connected, or no person behind the request (API key): clear errors, no MCP call", async () => {
  const nc = make({ connected: false, responses: { search_flights: json({ search_id: "ws_1" }) } });
  await assert.rejects(() => nc.adapter.search(criteria, ctx), (e) => e.code === "LETSFG_NOT_CONNECTED" && e.status === 409);
  assert.equal(nc.calls.length, 0);
  const k = make({ responses: { search_flights: json({ search_id: "ws_1" }) } });
  await assert.rejects(() => k.adapter.search(criteria, { agencyId: "ag1" }), (e) => e.code === "SUPPLIER_NOT_CONFIGURED" && /own LetsFG connection/.test(e.detail));
  assert.equal(k.calls.length, 0);
});

test("an unreadable search result fails loudly instead of inventing a search", async () => {
  const { adapter } = make({ responses: { search_flights: { content: [{ type: "text", text: "Sorry, something odd happened." }] } } });
  await assert.rejects(() => adapter.search(criteria, ctx), (e) => e.code === "MCP_RESULT_UNRECOGNISED");
});

test("poll: normalised offers when settled; processing while LetsFG is still working; empty-but-settled is a real 'no flights'", async () => {
  const settled = make({ responses: { get_flight_results: json({ offers: [{ offer_id: "of_1", price: 400, currency: "USD", airline: "Air Test" }, { offer_id: "of_2", price: 380, currency: "USD" }] }) } });
  const r = await settled.adapter.pollSearch(refFor("u1", "ws_X1"), ctx);
  assert.equal(r.status, "completed"); assert.equal(r.offers.length, 2);
  assert.equal(r.offers[0].supplierOfferRef, "ws_X1:of_1");
  assert.deepEqual(settled.calls[0].args, { search_id: "ws_X1", wait_for_all: false, response_mode: "full", max_results: 10 });

  const busy = make({ responses: { get_flight_results: json({ status: "searching", offers: [{ offer_id: "of_1", price: 400 }] }) } });
  assert.deepEqual(await busy.adapter.pollSearch(refFor("u1", "ws_X1"), ctx), { status: "processing", offers: [] });  // partial offers are not shown as final

  const none = make({ responses: { get_flight_results: json({ status: "complete", offers: [] }) } });
  assert.deepEqual(await none.adapter.pollSearch(refFor("u1", "ws_X1"), ctx), { status: "completed", offers: [] });

  const prose = make({ responses: { get_flight_results: { content: [{ type: "text", text: "I found some flights for you!" }] } } });
  await assert.rejects(() => prose.adapter.pollSearch(refFor("u1", "ws_X1"), ctx), (e) => e.code === "MCP_RESULT_UNRECOGNISED");
});

test("a search can only be read by the person who started it; malformed refs are refused", async () => {
  const { adapter, calls } = make({ responses: { get_flight_results: json({ offers: [] }) } });
  await assert.rejects(() => adapter.pollSearch(refFor("u1", "ws_X1"), { agencyId: "ag1", userId: "someone-else" }), (e) => e.status === 403);
  await assert.rejects(() => adapter.pollSearch("ws_X1", ctx), (e) => e.code === "MCP_BAD_SEARCH_REF");
  await assert.rejects(() => adapter.pollSearch("mcp:u1:../../etc", ctx), (e) => e.code === "MCP_BAD_SEARCH_REF");
  assert.equal(calls.length, 0);
  assert.deepEqual(decodeRef(refFor("u1", "ws_Ab-9")), { userId: "u1", searchId: "ws_Ab-9" });
});

test("BOOKING IS UNREACHABLE: only search tools are allowlisted, and every booking-side method refuses", async () => {
  assert.deepEqual([...ALLOWED_TOOLS].sort(), ["find_airports", "get_flight_results", "search_flights"]);
  const { adapter, calls } = make({ responses: { book_flight: json({ ok: true }) } });
  await assert.rejects(() => adapter._call(ctx, "book_flight", {}), /not allowed/);
  await assert.rejects(() => adapter._call(ctx, "payment_setup", {}), /not allowed/);
  for (const m of ["book", "getBooking", "cancel", "validateOffer", "getOffer"]) await assert.rejects(() => adapter[m](), (e) => e.status === 501 && e.code === "NOT_SUPPORTED", m);
  assert.equal(calls.length, 0);
  // belt and braces: the source never names a booking or payment tool at all
  const src = fs.readFileSync(path.join(__dirname, "../../src/services/adapters/letsfgMcpFlightAdapter.js"), "utf8").replace(/^\/\/.*$/gm, "");
  assert.doesNotMatch(src.replace(/book\(\)|async book|Booking through|booked|getBooking|bookable/g, ""), /book_flight|book_hotel|payment|setup_payment|stop_booking/i);
});

test("the booking route refuses search-only suppliers BEFORE creating any booking row", async () => {
  const { adapter } = make();
  let created = 0;
  const deps = { Offers: { get: async () => ({ id: "o1", supplier_code: "letsfg_mcp", supplier_offer_ref: "ws_1:of_1", expires_at: new Date(Date.now() + 3600e3) }) },
    Bookings: { findLiveForOffer: async () => null, createOrGetExisting: async () => { created++; return {}; } }, getSupplier: () => adapter, hashRequestBody: JSON.stringify, newId: () => "c" };
  await assert.rejects(() => executeFlightBooking({ agencyId: "a", idempotencyKey: "k", body: { offerId: "o1", passengers: [{}], contact: { email: "a@b.c" } } }, deps), (e) => e.code === "NOT_SUPPORTED");
  assert.equal(created, 0);
});

test("find_airports is mapped defensively", async () => {
  const { adapter } = make({ responses: { find_airports: json({ airports: [{ iata: "LON", name: "London (all)", city: "London", country: "GB" }, { name: "no code" }] }) } });
  assert.deepEqual(await adapter.resolveLocation("London", ctx), [{ code: "LON", name: "London (all)", city: "London", country: "GB" }]);
});
