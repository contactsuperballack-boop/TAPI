const test = require("node:test");
const assert = require("node:assert/strict");
const {
  configuredSearchSuppliers, itineraryFingerprint, rankAndGroupOffers, aggregateStatus,
} = require("../../src/services/multiSupplierDiscovery");

test("multi-supplier discovery defaults to LetsFG MCP only", () => {
  assert.deepEqual(configuredSearchSuppliers({}), ["letsfg_mcp"]);
});

test("Duffel is included only when explicitly enabled in test mode", () => {
  assert.deepEqual(configuredSearchSuppliers({ MULTI_SUPPLIER_CODES: "letsfg_mcp,duffel", DUFFEL_ENABLED: "true", DUFFEL_ENVIRONMENT: "test" }), ["letsfg_mcp", "duffel"]);
  assert.deepEqual(configuredSearchSuppliers({ MULTI_SUPPLIER_CODES: "duffel", DUFFEL_ENABLED: "true", DUFFEL_ENVIRONMENT: "live" }), []);
});

test("unknown and unimplemented suppliers are ignored", () => {
  assert.deepEqual(configuredSearchSuppliers({ MULTI_SUPPLIER_CODES: "letsfg_mcp,tiqwa,unknown" }), ["letsfg_mcp"]);
});

test("itinerary fingerprint distinguishes departure time and flight number", () => {
  const a = { outbound: { segments: [{ origin: "ABV", destination: "LOS", departure_time: "2027-01-01T08:00:00Z", arrival_time: "2027-01-01T09:00:00Z", flight_number: "XY 101" }] } };
  const b = { outbound: { segments: [{ origin: "ABV", destination: "LOS", departure_time: "2027-01-01T08:00:00Z", arrival_time: "2027-01-01T09:00:00Z", flight_number: "XY 101" }] } };
  const c = { outbound: { segments: [{ origin: "ABV", destination: "LOS", departure_time: "2027-01-01T10:00:00Z", arrival_time: "2027-01-01T11:00:00Z", flight_number: "XY 103" }] } };
  assert.equal(itineraryFingerprint(a), itineraryFingerprint(b));
  assert.notEqual(itineraryFingerprint(a), itineraryFingerprint(c));
});

test("fingerprints LetsFG array-form segments as well as Duffel segment objects", () => {
  const arrayForm = { outbound: [{ from: "ABV", to: "LOS", departure: "2027-01-01T08:00:00Z", arrival: "2027-01-01T09:00:00Z", flightNumber: "XY 101" }] };
  const objectForm = { outbound: { segments: [{ origin: "ABV", destination: "LOS", departure_time: "2027-01-01T08:00:00Z", arrival_time: "2027-01-01T09:00:00Z", flight_number: "XY 101" }] } };
  assert.equal(itineraryFingerprint(arrayForm), itineraryFingerprint(objectForm));
});

test("keeps equivalent offers separate and ranks only within currency", () => {
  const base = { outbound: { segments: [{ origin: "ABV", destination: "LOS", departure_time: "2027-01-01T08:00:00Z", arrival_time: "2027-01-01T09:00:00Z", flight_number: "XY 101" }] } };
  const rows = rankAndGroupOffers([
    { offerId: "a", price: 100, currency: "USD", ...base },
    { offerId: "b", price: 90000, currency: "NGN", ...base },
    { offerId: "c", price: 90, currency: "USD", ...base },
  ]);
  assert.equal(rows.length, 3);
  assert.equal(rows.find((r) => r.offerId === "c").priceRank, 1);
  assert.ok(rows.find((r) => r.offerId === "a").equivalentOfferIds.includes("c"));
  assert.equal(rows.find((r) => r.offerId === "b").priceRank, 1);
});

test("partial supplier failure does not discard successful supplier results", () => {
  assert.equal(aggregateStatus([{ status: "completed" }, { status: "failed" }]), "completed");
  assert.equal(aggregateStatus([{ status: "processing" }, { status: "failed" }]), "processing");
  assert.equal(aggregateStatus([{ status: "failed" }, { status: "failed" }]), "failed");
});
