const test = require("node:test");
const assert = require("node:assert/strict");
const { executeFlightBooking } = require("../../src/services/flightBookingExecutor");
const { makeBookings, bookingDeps } = require("../helpers/fakeBookingWorld");

const BODY = { offerId: "off1", passengers: [{ firstName: "Ada" }], contact: { email: "ada@example.com" } };
function makeWorld(validation) {
  const Bookings = makeBookings();
  const supplier = {
    capabilities: { bookable: true, asyncBooking: true, offerValidation: "explicit", sandbox: true },
    validateCalls: 0, bookCalls: 0,
    async validateOffer() { this.validateCalls++; return validation; },
    async book() { this.bookCalls++; return { supplierBookingRef: "ord_1", status: "accepted", raw: {} }; },
  };
  const offer = { id: "off1", supplier_code: "duffel", supplier_offer_ref: "off_duffel", price: "100.00", currency: "USD", expires_at: new Date(Date.now() + 3600000), payload: {} };
  return { Bookings, supplier, deps: bookingDeps({ Bookings, supplier, offer }) };
}

test("explicit supplier price change is rejected before a booking row or supplier order exists", async () => {
  const w = makeWorld({ valid: true, offer: { price: "110.00", currency: "USD" } });
  await assert.rejects(() => executeFlightBooking({ agencyId: "ag1", idempotencyKey: "k1", body: BODY }, w.deps), (err) => err.code === "PRICE_CHANGED");
  assert.equal(w.Bookings.rows.size, 0);
  assert.equal(w.supplier.validateCalls, 1);
  assert.equal(w.supplier.bookCalls, 0);
});

test("explicit supplier proceeds only when the fresh price and currency exactly match the stored offer", async () => {
  const w = makeWorld({ valid: true, offer: { price: "100.00", currency: "USD" } });
  const result = await executeFlightBooking({ agencyId: "ag1", idempotencyKey: "k2", body: BODY }, w.deps);
  assert.equal(result.async, true);
  assert.equal(w.supplier.validateCalls, 1);
  assert.equal(w.supplier.bookCalls, 1);
});


test("explicit supplier price comparison accepts equivalent NUMERIC database formatting", async () => {
  const w = makeWorld({ valid: true, offer: { price: "100.00", currency: "USD" } });
  w.deps.Offers = { get: async () => ({ id: "off1", supplier_code: "duffel", supplier_offer_ref: "off_duffel", price: 100, currency: "USD", expires_at: new Date(Date.now() + 3600000), payload: {} }) };
  const result = await executeFlightBooking({ agencyId: "ag1", idempotencyKey: "k3", body: BODY }, w.deps);
  assert.equal(result.async, true);
  assert.equal(w.supplier.bookCalls, 1);
});
