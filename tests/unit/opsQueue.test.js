// The operations queue: rules (pure), behaviour (in-memory fakes with the real invariants) and wiring guards.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const D = require("../../src/domain/opsCase");
const S = require("../../src/services/opsCaseService");
const { travellerMayCall } = require("../../src/domain/access");
const { makeBookings } = require("../helpers/fakeBookingWorld");
const SRC = (p) => fs.readFileSync(path.join(__dirname, "../../", p), "utf8");

const staff = (id, role = "agent") => ({ type: "session", role, userId: id, actor: `user:${id}`, fullName: `Staff ${id}` });
const traveller = { type: "session", role: "traveller", userId: "t1", actor: "user:t1" };

// ---- rules ---------------------------------------------------------------------------------------------
test("resolution validation: a note is always required, a reference only when confirming, unknown resolutions refused", () => {
  assert.equal(D.validateResolution("booking_unresolved", { resolution: "confirmed_at_supplier", note: "Checked the supplier portal", reference: "ABC123" }).ok, true);
  assert.match(D.validateResolution("booking_unresolved", { resolution: "confirmed_at_supplier", note: "Checked the supplier portal" }).error, /reference is required/);
  assert.match(D.validateResolution("booking_unresolved", { resolution: "confirmed_at_supplier", note: "Checked the supplier portal", reference: "has space" }).error, /reference is required/);
  assert.match(D.validateResolution("booking_unresolved", { resolution: "not_booked_at_supplier", note: "no" }).error, /note of 5 to 1000/);
  assert.equal(D.validateResolution("booking_unresolved", { resolution: "not_booked_at_supplier", note: "Nothing found at supplier" }).ok, true);
  assert.match(D.validateResolution("booking_unresolved", { resolution: "refunded_manually", note: "valid note here" }).error, /resolution must be one of/);
  assert.equal(D.validateResolution("payment_attention", { resolution: "refunded_manually", note: "Refunded via dashboard" }).ok, true);
  assert.match(D.validateResolution("nonsense", { resolution: "x", note: "valid note here" }).error, /Unknown case type/);
});

test("permissions: only staff; one owner; admins may release a colleague's case; travellers can do nothing", () => {
  const open = { status: "open" }; const mine = { status: "claimed", owner_key: "u1" };
  assert.equal(D.canClaim(staff("u1"), open).ok, true);
  assert.equal(D.canClaim(traveller, open).reason, "FORBIDDEN");
  assert.equal(D.canClaim(staff("u2"), mine).reason, "CLAIMED_BY_SOMEONE_ELSE");
  assert.equal(D.canClaim(staff("u1"), mine).reason, "ALREADY_YOURS");
  assert.equal(D.canResolve(staff("u1"), mine).ok, true);
  assert.equal(D.canResolve(staff("u2"), mine).reason, "CLAIMED_BY_SOMEONE_ELSE");
  assert.equal(D.canResolve(staff("u1"), open).reason, "NOT_CLAIMED");
  assert.equal(D.canResolve(staff("u1"), { status: "resolved" }).reason, "ALREADY_RESOLVED");
  assert.equal(D.canRelease(staff("u2"), mine).reason, "CLAIMED_BY_SOMEONE_ELSE");
  assert.equal(D.canRelease(staff("u2", "admin"), mine).ok, true);
  assert.equal(D.canRelease(staff("u1"), mine).ok, true);
  assert.equal(D.ownerKey({ actor: "api-key-1" }), "api-key-1");  // API-key principals can own cases too
});

test("deadlines, priorities, keys and guidance", () => {
  const now = new Date("2026-11-20T10:00:00Z");
  assert.equal(D.dueAt("booking_unresolved", now).toISOString(), "2026-11-20T14:00:00.000Z");
  assert.equal(D.dueAt("authorization_expiring", now).toISOString(), "2026-11-20T18:00:00.000Z");
  assert.equal(D.KINDS.authorization_expiring.priority, "urgent");
  assert.equal(D.isOverdue({ status: "open", due_at: "2026-11-20T09:00:00Z" }, now), true);
  assert.equal(D.isOverdue({ status: "resolved", due_at: "2026-11-20T09:00:00Z" }, now), false);
  assert.equal(D.kindForSettlementCode("AUTHORIZATION_EXPIRING"), "authorization_expiring");
  assert.equal(D.kindForSettlementCode("PARTIAL_CAPTURE_UNSUPPORTED"), "payment_attention");
  const g = D.guidanceFor({ kind: "booking_unresolved", submissionKey: "tapi-bk-xyz", bookingType: "flight" }).join("\n");
  assert.match(g, /tapi-bk-xyz/); assert.match(g, /Never rebook/); assert.match(g, /will NOT retry/);
});

// ---- behaviour -------------------------------------------------------------------------------------------
function fakeOps() {
  const rows = []; let n = 0;
  return {
    rows,
    async openOrGet(a) {
      const live = rows.find((r) => r.dedupe_key === a.dedupeKey && r.status !== "resolved");
      if (live) return { case: live, created: false };
      const r = { id: `c${++n}`, agency_id: a.agencyId, kind: a.kind, status: "open", priority: a.priority, title: a.title, detail: a.detail, booking_id: a.bookingId, payment_id: a.paymentId, dedupe_key: a.dedupeKey, due_at: a.dueAt, owner_key: null };
      rows.push(r); return { case: r, created: true };
    },
    async get(id) { return rows.find((r) => r.id === id) || null; },
    async claim(id, agencyId, { ownerKey, ownerName }) { const r = rows.find((x) => x.id === id); if (!r || r.status !== "open") return null; Object.assign(r, { status: "claimed", owner_key: ownerKey, owner_name: ownerName }); return r; },
    async release(id) { const r = rows.find((x) => x.id === id); if (!r || r.status !== "claimed") return null; Object.assign(r, { status: "open", owner_key: null }); return r; },
    async resolve(id, agencyId, x) { const r = rows.find((y) => y.id === id); if (!r || r.status !== "claimed") return null; Object.assign(r, { status: "resolved", resolution: x.resolution, resolution_note: x.note, resolution_reference: x.reference, resolved_by: x.actor }); return r; },
    async autoResolveByBooking(bid, { note }) { const hit = rows.filter((r) => r.booking_id === bid && r.status !== "resolved"); hit.forEach((r) => Object.assign(r, { status: "resolved", resolution: "resolved_automatically", resolution_note: note })); return hit; },
  };
}
async function unresolvedBooking() {
  const Bookings = makeBookings();
  const { booking } = await Bookings.createOrGetExisting({ agencyId: "ag1", offerId: "off1", type: "flight", idempotencyKey: "k", supplierCode: "x", requestHash: "h" });
  await Bookings.beginSubmission(booking.id, `tapi-bk-${booking.id}`);
  await Bookings.transition(booking.id, "reconciliation_required", { actor: "system", reason: "timeout" });
  const OpsCases = fakeOps();
  const row = { booking_id: booking.id, agency_id: "ag1", event_type: "booking.reconciliation_required", payload: { from: "pending", to: "reconciliation_required", reason: "timeout", type: "flight", supplier: "letsfg" } };
  const { case: c } = await S.openForUnresolvedBooking({ row, Bookings, OpsCases });
  return { Bookings, OpsCases, booking, c, row };
}

test("a booking needing a decision opens ONE case with a deadline, and re-delivery of the event does not duplicate it", async () => {
  const { OpsCases, c, row, Bookings } = await unresolvedBooking();
  assert.equal(c.kind, "booking_unresolved"); assert.equal(c.priority, "high"); assert.equal(c.status, "open");
  assert.equal(c.detail.bookingType, "flight"); assert.match(c.detail.submissionKey, /^tapi-bk-/);
  const again = await S.openForUnresolvedBooking({ row, Bookings, OpsCases });
  assert.equal(again.created, false);
  assert.equal(OpsCases.rows.length, 1);
});

test("case closes itself when the system resolves the booking", async () => {
  const { OpsCases, booking, row } = await unresolvedBooking();
  await S.closeForResolvedBooking({ row: { ...row, booking_id: booking.id, event_type: "booking.confirmed", payload: { to: "confirmed" } }, OpsCases });
  assert.equal(OpsCases.rows[0].status, "resolved");
  assert.equal(OpsCases.rows[0].resolution, "resolved_automatically");
});

test("claiming: one winner, and nobody else can resolve it", async () => {
  const { OpsCases, c } = await unresolvedBooking();
  const results = await Promise.allSettled([S.claim({ c: await OpsCases.get(c.id), principal: staff("u1"), OpsCases }), S.claim({ c: await OpsCases.get(c.id), principal: staff("u2"), OpsCases })]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const winner = OpsCases.rows[0].owner_key;
  const loser = winner === "u1" ? "u2" : "u1";
  await assert.rejects(() => S.resolve({ c: OpsCases.rows[0], principal: staff(loser), body: {}, Bookings: makeBookings(), OpsCases }), (e) => e.code === "CLAIMED_BY_SOMEONE_ELSE");
  await assert.rejects(() => S.claim({ c: OpsCases.rows[0], principal: traveller, OpsCases }), (e) => e.status === 403);
});

test("resolve as BOOKED: the booking is confirmed with the supplier reference, through the normal state machine", async () => {
  const { OpsCases, Bookings, booking, c } = await unresolvedBooking();
  await S.claim({ c, principal: staff("u1"), OpsCases });
  await assert.rejects(() => S.resolve({ c: OpsCases.rows[0], principal: staff("u1"), body: { resolution: "confirmed_at_supplier", note: "Found it in the portal" }, Bookings, OpsCases }), (e) => e.status === 400); // no reference
  assert.equal(Bookings.get(booking.id).status, "reconciliation_required");                                                                                                                                  // nothing changed on failure
  await S.resolve({ c: OpsCases.rows[0], principal: staff("u1"), body: { resolution: "confirmed_at_supplier", note: "Found it in the portal", reference: "PNR777" }, Bookings, OpsCases });
  const b = Bookings.get(booking.id);
  assert.equal(b.status, "confirmed"); assert.equal(b.supplier_reference, "PNR777"); assert.match(b.lastActor, /^ops:u1$/);
  assert.equal(OpsCases.rows[0].status, "resolved");
  await assert.rejects(() => S.resolve({ c: OpsCases.rows[0], principal: staff("u1"), body: {}, Bookings, OpsCases }), (e) => e.code === "ALREADY_RESOLVED");
});

test("resolve as NOT BOOKED: the booking fails, which frees the offer for a retry", async () => {
  const { OpsCases, Bookings, booking, c } = await unresolvedBooking();
  assert.ok(await Bookings.findLiveForOffer("off1"));                 // blocks re-booking while unresolved
  await S.claim({ c, principal: staff("u1"), OpsCases });
  await S.resolve({ c: OpsCases.rows[0], principal: staff("u1"), body: { resolution: "not_booked_at_supplier", note: "Supplier has nothing for this reference" }, Bookings, OpsCases });
  assert.equal(Bookings.get(booking.id).status, "failed");
  assert.equal(await Bookings.findLiveForOffer("off1"), null);
});

test("stale decisions are refused: if the system already resolved the booking, a contradicting manual answer is rejected", async () => {
  const { OpsCases, Bookings, booking, c } = await unresolvedBooking();
  await S.claim({ c, principal: staff("u1"), OpsCases });
  await Bookings.transition(booking.id, "confirmed", { supplierReference: "AUTO1", actor: "booking-poller", reason: "supplier confirmed" }); // poller got there first
  await assert.rejects(() => S.resolve({ c: OpsCases.rows[0], principal: staff("u1"), body: { resolution: "not_booked_at_supplier", note: "Nothing found at supplier" }, Bookings, OpsCases }), (e) => e.code === "CASE_STALE");
  assert.equal(Bookings.get(booking.id).status, "confirmed");          // the human did not overwrite a confirmed booking
  // the same answer as the system's is accepted and just closes the case (crash-retry safe)
  await S.resolve({ c: OpsCases.rows[0], principal: staff("u1"), body: { resolution: "confirmed_at_supplier", note: "Confirmed in portal too", reference: "AUTO1" }, Bookings, OpsCases });
  assert.equal(OpsCases.rows[0].status, "resolved");
});

test("an admin can release a colleague's case so someone else can take it", async () => {
  const { OpsCases, c } = await unresolvedBooking();
  await S.claim({ c, principal: staff("u1"), OpsCases });
  await assert.rejects(() => S.release({ c: OpsCases.rows[0], principal: staff("u2"), OpsCases }), (e) => e.status === 403);
  await S.release({ c: OpsCases.rows[0], principal: staff("boss", "admin"), OpsCases });
  assert.equal(OpsCases.rows[0].status, "open");
  await S.claim({ c: OpsCases.rows[0], principal: staff("u2"), OpsCases });
  assert.equal(OpsCases.rows[0].owner_key, "u2");
});

test("payment cases: one live case per payment+reason, resolved with a note only; the ledger is never touched", async () => {
  const OpsCases = fakeOps();
  const payment = { id: "p1", agency_id: "ag1" };
  const a = await S.openForSettlementEscalation({ payment, orderId: "o1", code: "PARTIAL_CAPTURE_UNSUPPORTED", detail: "mixed outcome", OpsCases });
  const b = await S.openForSettlementEscalation({ payment, orderId: "o1", code: "PARTIAL_CAPTURE_UNSUPPORTED", detail: "mixed outcome", OpsCases });
  assert.equal(a.created, true); assert.equal(b.created, false);
  const exp = await S.openForSettlementEscalation({ payment, orderId: "o1", code: "AUTHORIZATION_EXPIRING", detail: "lapses soon", OpsCases });
  assert.equal(exp.case.kind, "authorization_expiring"); assert.equal(exp.case.priority, "urgent");
  await S.claim({ c: a.case, principal: staff("u1"), OpsCases });
  let bookingsTouched = 0;
  const Bookings = { get: async () => { bookingsTouched++; }, transition: async () => { bookingsTouched++; } };
  await S.resolve({ c: OpsCases.rows[0], principal: staff("u1"), body: { resolution: "refunded_manually", note: "Refunded in the provider dashboard" }, Bookings, OpsCases });
  assert.equal(bookingsTouched, 0);
  assert.equal(OpsCases.rows[0].status, "resolved");
});

// ---- wiring --------------------------------------------------------------------------------------------------
test("wiring: staff-only mount, travellers blocked, outbox opens and closes cases, settlement escalations open cases", () => {
  const app = SRC("src/app.js");
  assert.match(app, /app\.use\("\/v1\/ops", authenticate, requireRole\("admin", "agent"\)/);
  assert.equal(travellerMayCall("GET", "/v1/ops"), false);
  assert.equal(travellerMayCall("POST", "/v1/ops/00000000-0000-4000-8000-000000000000/resolve"), false);
  const out = SRC("src/scripts/dispatchOutbox.js");
  assert.match(out, /openForUnresolvedBooking/);
  assert.match(out, /closeForResolvedBooking/);
  assert.match(SRC("src/services/settlementService.js"), /openForSettlementEscalation\(\{ payment, orderId, code, detail, OpsCases \}\)/);
  const routes = SRC("src/routes/ops.routes.js");
  for (const r of ['router.get("/"', 'router.get("/:id"', 'router.post("/:id/claim"', 'router.post("/:id/release"', 'router.post("/:id/resolve"', 'router.post("/:id/note"']) assert.ok(routes.includes(r), r);
  assert.match(routes, /isUuid\(req\.params\.id\)/);                     // malformed ids are 404, not a database error
  assert.match(routes, /req\.tenant\.agencyId/);                         // every read is tenant-scoped
});

test("migration 022: one live case per subject, status integrity enforced by the database", () => {
  const sql = SRC("src/db/migrations/028_ops_cases.sql");
  assert.match(sql, /CREATE UNIQUE INDEX uniq_live_ops_case ON ops_cases\(dedupe_key\) WHERE status IN \('open', 'claimed'\)/);
  assert.match(sql, /CHECK \(status <> 'claimed' OR owner_key IS NOT NULL\)/);
  assert.match(sql, /CHECK \(status <> 'resolved' OR \(resolution IS NOT NULL AND resolved_at IS NOT NULL\)\)/);
  assert.match(SRC("src/repositories/opsCases.js"), /ON CONFLICT \(dedupe_key\) WHERE status IN \('open','claimed'\) DO NOTHING/);
});
