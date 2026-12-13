const test = require("node:test");
const assert = require("node:assert/strict");
const { DuffelFlightAdapter, encodeSearchRef, decodeSearchRef } = require("../../src/services/adapters/duffelFlightAdapter");
const { assertFlightSupplier } = require("../../src/services/flightSupplier.interface");

const offer = { id: "off_1", offer_request_id: "orq_1", total_amount: "100", total_currency: "USD", expires_at: "2027-01-01T00:00:00Z", owner: { name: "Example Air" }, slices: [{ segments: [{ departing_at: "2026-12-01T08:00:00Z" }] }], passengers: [{ id: "pas_1", type: "adult" }] };

test("Duffel adapter satisfies supplier contract but remains search-only", () => {
  const adapter = new DuffelFlightAdapter({ token: "duffel_test_secret", client: { environment: "test", request: async () => ({ id: "orq_1" }) } });
  assert.doesNotThrow(() => assertFlightSupplier(adapter, "duffel"));
  assert.equal(adapter.capabilities.bookable, false);
  assert.equal(adapter.capabilities.offerValidation, "explicit");
  assert.equal(adapter.capabilities.sandbox, true);
  assert.equal(adapter.capabilities.lookupByKey, false);
});

test("Duffel search maps request and returns namespaced supplier ref", async () => {
  let sent;
  const adapter = new DuffelFlightAdapter({ token: "duffel_test_secret", client: { environment: "test", request: async (method, path, body) => { sent = { method, path, body }; return { id: "orq_abc" }; } } });
  const result = await adapter.search({ origin: "LOS", destination: "LHR", departDate: "2026-12-01", adults: 1, cabinClass: "economy" });
  assert.equal(result.supplierSearchRef, "duffel:orq_abc");
  assert.equal(sent.method, "POST");
  assert.equal(sent.path, "/air/offer_requests");
  assert.equal(sent.body.data.slices[0].origin, "LOS");
});

test("Duffel polling follows cursor pages and normalises results", async () => {
  let calls = 0;
  const adapter = new DuffelFlightAdapter({ token: "duffel_test_secret", client: { environment: "test", request: async (_method, path) => {
    calls++;
    assert.match(path, /offer_request_id=orq_1/);
    if (calls === 1) return { data: [offer], meta: { after: "cursor-2" } };
    assert.match(path, /after=cursor-2/);
    return { data: [{ ...offer, id: "off_2" }], meta: { after: null } };
  } } });
  const result = await adapter.pollSearch(encodeSearchRef("orq_1"));
  assert.equal(result.status, "completed");
  assert.equal(result.offers.length, 2);
  assert.equal(result.offers[1].supplierOfferRef, "off_2");
  assert.equal(calls, 2);
});

test("Duffel search refs are validated and booking remains explicitly disabled", async () => {
  assert.equal(decodeSearchRef(encodeSearchRef("orq/a")), "orq/a");
  assert.throws(() => decodeSearchRef("not-duffel"), (err) => err.code === "VALIDATION_FAILED" && err.detail === "Invalid Duffel search reference.");
  const adapter = new DuffelFlightAdapter({ token: "duffel_test_secret", client: { environment: "test", request: async () => ({}) } });
  await assert.rejects(() => adapter.book("off_1", [], {}), (err) => err.code === "NOT_SUPPORTED");
});

test("Duffel test booking revalidates price and creates an instant balance order with idempotency", async () => {
  const calls = [];
  const adapter = new DuffelFlightAdapter({ allowTestBooking: true, client: { environment: "test", request: async (method, path, body, options) => {
    calls.push({ method, path, body, options });
    if (method === "GET" && path === "/air/offers/off_1") return offer;
    if (method === "POST" && path === "/air/orders") return { id: "ord_1", booking_reference: "ABC123", documents: [] };
    throw new Error(`unexpected ${method} ${path}`);
  } } });
  assert.equal(adapter.capabilities.bookable, true);
  const result = await adapter.book("off_1", [{ firstName: "Ada", lastName: "Lovelace", dateOfBirth: "1990-01-01", gender: "f", email: "ada@example.com", phoneNumber: "+2348012345678" }], { email: "ada@example.com" }, { expectedPrice: "100", expectedCurrency: "USD", bookingId: "booking-1", idempotencyKey: "tapi-bk-booking-1" });
  assert.equal(result.supplierBookingRef, "ord_1");
  assert.equal(calls[1].body.data.type, "instant");
  assert.deepEqual(calls[1].body.data.selected_offers, ["off_1"]);
  assert.deepEqual(calls[1].body.data.payments, [{ type: "balance", currency: "USD", amount: "100" }]);
  assert.equal(calls[1].body.data.passengers[0].id, "pas_1");
  assert.equal(calls[1].options.idempotencyKey, "tapi-bk-booking-1");
});

test("Duffel adapter refuses order creation when latest offer price changed", async () => {
  const adapter = new DuffelFlightAdapter({ allowTestBooking: true, client: { environment: "test", request: async () => ({ ...offer, total_amount: "125" }) } });
  await assert.rejects(() => adapter.book("off_1", [], {}, { expectedPrice: "100", expectedCurrency: "USD" }), (err) => err.code === "PRICE_CHANGED");
});

test("Duffel booking sync never confirms on PNR alone and requires ticket evidence", async () => {
  const { mapDuffelOrder } = require("../../src/services/duffelMapping");
  assert.equal(mapDuffelOrder({ id: "ord_1", booking_reference: "ABC123", documents: [] }).state, "ticketing_pending");
  const ticketed = mapDuffelOrder({ id: "ord_1", booking_reference: "ABC123", documents: [{ type: "electronic_ticket", unique_identifier: "1234567890" }] });
  assert.equal(ticketed.state, "confirmed");
  assert.equal(ticketed.ticketNumbers[0], "1234567890");
  assert.equal(mapDuffelOrder({ id: "ord_1", documents: [] }).state, "needs_attention");
});

test("registry keeps Duffel opt-in, test-only and lazy", () => {
  const registry = require("../../src/services/supplierRegistry");
  const previous = { enabled: process.env.DUFFEL_ENABLED, environment: process.env.DUFFEL_ENVIRONMENT, token: process.env.DUFFEL_ACCESS_TOKEN, supplier: process.env.FLIGHT_SUPPLIER_CODE };
  try {
    delete process.env.DUFFEL_ENABLED;
    process.env.FLIGHT_SUPPLIER_CODE = "duffel";
    assert.throws(() => registry.getSupplier("duffel"), (err) => err.code === "SUPPLIER_NOT_CONFIGURED");
    process.env.DUFFEL_ENABLED = "true";
    process.env.DUFFEL_ENVIRONMENT = "live";
    process.env.DUFFEL_ACCESS_TOKEN = "duffel_live_secret";
    assert.throws(() => registry.getSupplier("duffel"), (err) => err.code === "SUPPLIER_NOT_CONFIGURED" && /live mode is locked/.test(err.detail));
    process.env.DUFFEL_ENVIRONMENT = "test";
    process.env.DUFFEL_ACCESS_TOKEN = "duffel_test_secret";
    const supplier = registry.getSupplier("duffel");
    assert.equal(supplier.capabilities.bookable, false);
    assert.ok(registry.KNOWN_FLIGHT_SUPPLIERS.includes("duffel"));
  } finally {
    if (previous.enabled === undefined) delete process.env.DUFFEL_ENABLED; else process.env.DUFFEL_ENABLED = previous.enabled;
    if (previous.environment === undefined) delete process.env.DUFFEL_ENVIRONMENT; else process.env.DUFFEL_ENVIRONMENT = previous.environment;
    if (previous.token === undefined) delete process.env.DUFFEL_ACCESS_TOKEN; else process.env.DUFFEL_ACCESS_TOKEN = previous.token;
    if (previous.supplier === undefined) delete process.env.FLIGHT_SUPPLIER_CODE; else process.env.FLIGHT_SUPPLIER_CODE = previous.supplier;
  }
});
