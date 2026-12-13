const test = require("node:test");
const assert = require("node:assert/strict");
const { executePrepaidBooking, SUBMISSION_PREFIX } = require("../../src/services/prepaymentBookingExecutor");

function setup(overrides = {}) {
  const context = {
    id: "booking-1", agency_id: "agency-1", trip_id: "trip-1", trip_item_id: "item-1", approval_id: "approval-1",
    traveler_id: "traveler-1", supplier_code: "duffel", status: "pending", supplier_booking_id: null,
    approved_price: "500.00", approved_currency: "USD", tolerance_pct: "2.00",
    offer_expires_at: new Date(Date.now() + 60_000).toISOString(), supplier_offer_ref: "duffel:offer-1",
    offer_payload: { supplierSearchId: "search-1" },
  };
  let current = { id: "booking-1", agency_id: "agency-1", status: "pending" };
  const calls = { book: [], transitions: [], checkout: [], accepted: [], audits: [], sync: [] };
  const supplier = {
    capabilities: { bookable: true, asyncBooking: true },
    client: { environment: "test" },
    async validateOffer(ref, ctx) {
      calls.validate = { ref, ctx };
      return overrides.validation || { valid: true, offer: { price: "505.00", currency: "USD" }, preparedPassengers: [{ id: "pas_1" }] };
    },
    async book(ref, passengers, contact, ctx) {
      calls.book.push({ ref, passengers, contact, ctx });
      if (overrides.bookError) throw overrides.bookError;
      return { supplierBookingRef: "ord_123", status: "processing", raw: { id: "ord_123" } };
    },
  };
  const deps = {
    loadAndClaim: async () => ({ context: { ...context, ...(overrides.context || {}) }, shouldSubmit: true, submissionKey: `${SUBMISSION_PREFIX}booking-1` }),
    getSupplier: () => overrides.supplier || supplier,
    getTrip: async () => ({ id: "trip-1", agency_id: "agency-1", traveler_id: "traveler-1" }),
    getParty: async () => ({ first_name: "Ada", last_name: "Lovelace", date_of_birth: "1990-01-01", passport_number: "P123", nationality: "GB", email: "ada@example.com", phone: "+44123456789" }),
    Bookings: {
      async get() { return current; },
      async transition(id, status, meta) { calls.transitions.push({ id, status, meta }); current = { ...current, status }; return current; },
      async recordSupplierAudit(...args) { calls.audits.push(args); },
    },
    setCheckoutStatus: async (id, status) => calls.checkout.push({ id, status }),
    recordAccepted: async (ctx, ref) => { calls.accepted.push({ ctx, ref }); current = { ...current, status: "processing", supplier_booking_id: ref }; return current; },
    syncTripItem: async (booking) => calls.sync.push(booking),
    recordAudit: async (...args) => calls.audits.push(args),
    transition: async (id, status, meta) => { calls.transitions.push({ id, status, meta }); current = { ...current, status }; return current; },
  };
  return { deps, calls, supplier, context, getCurrent: () => current };
}

test("prepaid executor revalidates within the approved ceiling and submits once with a stable idempotency key", async () => {
  const w = setup();
  const result = await executePrepaidBooking({ bookingId: "booking-1" }, w.deps);
  assert.equal(result.action, "submitted");
  assert.equal(result.supplierBookingRef, "ord_123");
  assert.equal(w.calls.book.length, 1);
  assert.equal(w.calls.book[0].ctx.idempotencyKey, "tapi-prepaid-booking-1");
  assert.equal(w.calls.book[0].ctx.expectedPrice, "505.00");
  assert.equal(w.calls.accepted.length, 1);
  assert.equal(w.calls.sync.length, 1);
});

test("prepaid executor never submits when supplier repricing exceeds the approved ceiling", async () => {
  const w = setup({ validation: { valid: true, offer: { price: "520.01", currency: "USD" } } });
  const result = await executePrepaidBooking({ bookingId: "booking-1" }, w.deps);
  assert.equal(result.action, "failed_refund_required");
  assert.equal(w.calls.book.length, 0);
  assert.equal(w.calls.transitions[0].status, "failed");
  assert.deepEqual(w.calls.checkout.map((x) => x.status), ["refund_pending"]);
});

test("prepaid executor treats a supplier timeout as ambiguous and never blindly retries with a new key", async () => {
  const timeout = Object.assign(new Error("supplier timed out"), { code: "SUPPLIER_TIMEOUT" });
  const w = setup({ bookError: timeout });
  const result = await executePrepaidBooking({ bookingId: "booking-1" }, w.deps);
  assert.equal(result.action, "attention_required");
  assert.equal(w.calls.transitions[0].status, "reconciliation_required");
  assert.equal(w.calls.checkout[0].status, "reconciliation_required");
});

test("prepaid executor refuses suppliers outside the Duffel test-mode release gate", async () => {
  const w = setup({ context: { supplier_code: "letsfg_mcp" } });
  const result = await executePrepaidBooking({ bookingId: "booking-1" }, w.deps);
  assert.equal(result.action, "attention_required");
  assert.equal(result.reason, "PREPAYMENT_SUPPLIER_NOT_RELEASED");
  assert.equal(w.calls.book.length, 0);
});

test("prepaid executor escalates unavailable supplier validation without submitting an order", async () => {
  const supplier = { ...setup().supplier, capabilities: { bookable: true, asyncBooking: true }, client: { environment: "test" },
    async validateOffer() { throw new Error("network unavailable"); }, async book() { throw new Error("must not run"); } };
  const w = setup({ supplier });
  const result = await executePrepaidBooking({ bookingId: "booking-1" }, w.deps);
  assert.equal(result.reason, "OFFER_VALIDATION_UNAVAILABLE");
  assert.equal(w.calls.transitions[0].status, "reconciliation_required");
  assert.equal(w.calls.book.length, 0);
});

test("prepaid executor routes payment integrity mismatches to human attention instead of dead-letter retries", async () => {
  const w = setup();
  w.deps.loadAndClaim = async () => ({
    context: { ...w.context, status: "created" }, shouldSubmit: false,
    submissionKey: `${SUBMISSION_PREFIX}booking-1`, attentionRequired: true, attentionReason: "PREPAYMENT_AMOUNT_MISMATCH",
  });
  w.deps.Bookings.get = async () => ({ id: "booking-1", agency_id: "agency-1", status: "created" });
  const result = await executePrepaidBooking({ bookingId: "booking-1" }, w.deps);
  assert.equal(result.action, "attention_required");
  assert.equal(result.reason, "PREPAYMENT_AMOUNT_MISMATCH");
  assert.equal(w.calls.transitions[0].status, "reconciliation_required");
  assert.equal(w.calls.book.length, 0);
});

test("prepaid executor treats duplicate outbox delivery after supplier acceptance as a no-op", async () => {
  const w = setup();
  w.deps.loadAndClaim = async () => ({
    context: { ...w.context, status: "processing", supplier_booking_id: "ord_123" },
    shouldSubmit: false, submissionKey: `${SUBMISSION_PREFIX}booking-1`,
  });
  const result = await executePrepaidBooking({ bookingId: "booking-1" }, w.deps);
  assert.equal(result.action, "already_submitted_or_resolved");
  assert.equal(w.calls.book.length, 0);
});
