// Hotels and buses now share the flight booking protections: fail-safe classification, one live booking per offer,
// supplier resolved before any booking row exists, submission intent before the supplier call, recovery by escalation.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { classifyBookingFailure } = require("../../src/domain/bookingState");
const { createBookingGuarded } = require("../../src/services/bookingGuards");
const { escalateOrphan } = require("../../src/services/submissionRecovery");
const SRC = (p) => fs.readFileSync(path.join(__dirname, "../../", p), "utf8");

test("the legacy classifier is now fail-safe (hotels and buses inherit it)", () => {
  for (const e of [new Error("x"), new TypeError("parse"), {}, null, { code: "SUPPLIER_TIMEOUT" }, { status: 502 }]) assert.equal(classifyBookingFailure(e), "reconciliation_required");
  for (const e of [{ code: "VALIDATION_FAILED" }, { code: "SUPPLIER_REJECTED" }, { status: 404 }]) assert.equal(classifyBookingFailure(e), "failed");
});

function fakeBookings({ live = null, createThrows = null } = {}) {
  const calls = { create: 0 };
  return { calls, findLiveForOffer: async () => live, createOrGetExisting: async (a) => { calls.create++; if (createThrows) throw createThrows; return { booking: { id: "b1", idempotency_key: a.idempotencyKey }, isNew: true, hashMismatch: false }; } };
}
const args = { offerId: "o1", idempotencyKey: "k1" };

test("guard: another key for a live offer is refused; the same key is a retry; no other live booking is fine", async () => {
  await assert.rejects(() => createBookingGuarded(fakeBookings({ live: { id: "old", status: "reconciliation_required", idempotency_key: "k0" } }), args), (e) => e.code === "BOOKING_IN_PROGRESS_FOR_OFFER" && e.status === 409);
  const same = fakeBookings({ live: { id: "old", status: "processing", idempotency_key: "k1" } });
  assert.equal((await createBookingGuarded(same, args)).isNew, true);
  assert.equal(same.calls.create, 1);
  assert.equal((await createBookingGuarded(fakeBookings(), args)).booking.id, "b1");
});

test("guard: the database unique-index violation becomes the same 409; other errors are not swallowed", async () => {
  const race = Object.assign(new Error('duplicate key value violates unique constraint "uniq_live_booking_per_offer"'), { code: "23505", constraint: "uniq_live_booking_per_offer" });
  await assert.rejects(() => createBookingGuarded(fakeBookings({ createThrows: race }), args), (e) => e.code === "BOOKING_IN_PROGRESS_FOR_OFFER");
  const other = Object.assign(new Error("connection lost"), { code: "08006" });
  await assert.rejects(() => createBookingGuarded(fakeBookings({ createThrows: other }), args), (e) => e === other);
  const otherUnique = Object.assign(new Error("dup"), { code: "23505", constraint: "bookings_agency_id_idempotency_key_key" });
  await assert.rejects(() => createBookingGuarded(fakeBookings({ createThrows: otherUnique }), args), (e) => e === otherUnique);
});

test("recovery for hotels/buses: always escalate to a human, with the key", async () => {
  const seen = [];
  const Bookings = { transition: async (id, to, o) => { seen.push({ id, to, ...o }); return { id, status: to }; } };
  const r = await escalateOrphan({ id: "h1", type: "hotel", submission_key: "tapi-bk-h1" }, { Bookings });
  assert.equal(r.action, "escalated");
  assert.equal(seen[0].to, "reconciliation_required");
  assert.equal(seen[0].metadata.submissionKey, "tapi-bk-h1");
  assert.match(seen[0].reason, /hotel submission outcome unknown/);
});

for (const [name, file, getter] of [["hotels", "src/routes/hotels.routes.js", "getHotelSupplier(offer.supplier_code)"], ["buses", "src/routes/buses.routes.js", "getBusSupplier(offer.supplier_code)"]]) {
  test(`${name} route: supplier resolved before any booking row; guarded create; intent before the supplier call`, () => {
    const src = SRC(file);
    const post = src.slice(src.indexOf('router.post("/bookings"'));
    const resolve = post.indexOf(getter);
    const create = post.indexOf("createBookingGuarded(Bookings");
    const begin = post.indexOf("Bookings.beginSubmission(");
    const book = post.indexOf("supplier.book(");
    assert.ok(resolve > 0 && create > resolve, "supplier resolved before the booking is created");
    assert.ok(begin > create && book > begin, "submission intent saved before the supplier call");
    assert.doesNotMatch(post.slice(0, post.indexOf('router.get("/bookings/:bookingId"') > 0 ? post.indexOf('router.get("/bookings/:bookingId"') : post.length), /Bookings\.createOrGetExisting\(/);
    assert.doesNotMatch(post.slice(0, 2500), /Bookings\.transition\(booking\.id, "pending"/);
  });
}

test("orphan recovery covers every vertical but never touches bookings that already have a supplier reference", () => {
  const repo = SRC("src/repositories/index.js");
  const q = repo.slice(repo.indexOf("async findSubmissionOrphans"), repo.indexOf("async bumpRecoveryAttempts"));
  assert.doesNotMatch(q, /type\s*=\s*'flight'/);
  assert.match(q, /supplier_booking_id IS NULL AND supplier_reference IS NULL/);
  const poll = SRC("src/scripts/pollBookings.js");
  assert.match(poll, /booking\.type === "flight" \? await recoverOrphan[\s\S]*escalateOrphan/);
});
