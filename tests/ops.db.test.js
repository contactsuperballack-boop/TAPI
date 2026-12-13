// Integration tests for the operations queue against REAL Postgres.
// NOT YET RUN by the author (no Postgres in the authoring environment) — CI's `integration` job is the first run.
const { resetDatabase, seedAgency, closeDb } = require("./setup");

let db, Searches, Offers, Bookings, OpsCases, S, agencyId, n = 0;

beforeAll(async () => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
  await resetDatabase();
  ({ agencyId } = await seedAgency("Ops Agency"));
  db = require("../src/db");
  ({ Searches, Offers, Bookings } = require("../src/repositories"));
  ({ OpsCases } = require("../src/repositories/opsCases"));
  S = require("../src/services/opsCaseService");
});
afterAll(async () => { await closeDb(); });

async function unresolvedBooking() {
  n++;
  const search = await Searches.create({ agencyId, type: "flight", criteria: {}, supplierSearchRef: `s${n}`, supplierCode: "letsfg" });
  const [offer] = await Offers.bulkInsert(search.id, agencyId, "flight", "letsfg", [{ supplierOfferRef: `o${n}`, price: 100, currency: "USD", expiresAt: new Date(Date.now() + 3600e3).toISOString() }]);
  const { booking } = await Bookings.createOrGetExisting({ agencyId, offerId: offer.id, type: "flight", idempotencyKey: `ops-k${n}`, supplierCode: "letsfg", travelerIds: [], correlationId: `c${n}`, requestHash: `h${n}` });
  await Bookings.beginSubmission(booking.id, `tapi-bk-${booking.id}`);
  await Bookings.transition(booking.id, "reconciliation_required", { actor: "test", reason: "timeout" });
  return { booking, offerId: offer.id };
}
const staff = (id, role = "agent") => ({ role, userId: id, actor: `user:${id}`, fullName: `Staff ${id}` });
const outboxRow = (booking) => ({ booking_id: booking.id, agency_id: agencyId, event_type: "booking.reconciliation_required", payload: { type: "flight", supplier: "letsfg", reason: "timeout" } });
const randomUuid = () => require("crypto").randomUUID();

test("a state change to reconciliation_required writes an outbox event; the case opens once even if the event is delivered twice", async () => {
  const { booking } = await unresolvedBooking();
  const ev = (await db.query(`SELECT * FROM booking_outbox WHERE booking_id=$1`, [booking.id])).rows;
  expect(ev.map((e) => e.event_type)).toContain("booking.reconciliation_required");
  const a = await S.openForUnresolvedBooking({ row: outboxRow(booking), Bookings, OpsCases });
  const b = await S.openForUnresolvedBooking({ row: outboxRow(booking), Bookings, OpsCases });
  expect(a.created).toBe(true); expect(b.created).toBe(false);
  expect((await db.query(`SELECT COUNT(*)::int n FROM ops_cases WHERE booking_id=$1`, [booking.id])).rows[0].n).toBe(1);
  expect(a.case.detail.submissionKey).toBe(`tapi-bk-${booking.id}`);
});

test("claim: exactly one of several concurrent claimers wins", async () => {
  const { booking } = await unresolvedBooking();
  const { case: c } = await S.openForUnresolvedBooking({ row: outboxRow(booking), Bookings, OpsCases });
  const results = await Promise.all(["u1", "u2", "u3", "u4"].map((u) => OpsCases.claim(c.id, agencyId, { ownerKey: u, ownerName: u })));
  expect(results.filter(Boolean)).toHaveLength(1);
  const owner = (await OpsCases.get(c.id, agencyId)).owner_key;
  expect(["u1", "u2", "u3", "u4"]).toContain(owner);
});

test("resolve as booked: the booking is confirmed with the reference, events are recorded, the case is closed once", async () => {
  const { booking } = await unresolvedBooking();
  const { case: c } = await S.openForUnresolvedBooking({ row: outboxRow(booking), Bookings, OpsCases });
  await S.claim({ c, principal: staff("u1"), OpsCases });
  const claimed = await OpsCases.get(c.id, agencyId);
  await S.resolve({ c: claimed, principal: staff("u1"), body: { resolution: "confirmed_at_supplier", note: "Found in supplier portal", reference: "PNR4242" }, Bookings, OpsCases });
  const b = (await db.query(`SELECT * FROM bookings WHERE id=$1`, [booking.id])).rows[0];
  expect(b.status).toBe("confirmed"); expect(b.supplier_reference).toBe("PNR4242");
  const done = await OpsCases.get(c.id, agencyId);
  expect(done.status).toBe("resolved"); expect(done.resolution).toBe("confirmed_at_supplier");
  const actions = (await OpsCases.events(c.id, agencyId)).map((e) => e.action);
  expect(actions).toEqual(["opened", "claimed", "resolved"]);
  await expect(S.resolve({ c: done, principal: staff("u1"), body: {}, Bookings, OpsCases })).rejects.toMatchObject({ code: "ALREADY_RESOLVED" });
});

test("resolve as not booked: the booking fails and the offer can be booked again", async () => {
  const { booking, offerId } = await unresolvedBooking();
  expect(await Bookings.findLiveForOffer(offerId)).not.toBeNull();
  const { case: c } = await S.openForUnresolvedBooking({ row: outboxRow(booking), Bookings, OpsCases });
  await S.claim({ c, principal: staff("u1"), OpsCases });
  await S.resolve({ c: await OpsCases.get(c.id, agencyId), principal: staff("u1"), body: { resolution: "not_booked_at_supplier", note: "Nothing at supplier" }, Bookings, OpsCases });
  expect((await db.query(`SELECT status FROM bookings WHERE id=$1`, [booking.id])).rows[0].status).toBe("failed");
  expect(await Bookings.findLiveForOffer(offerId)).toBeNull();
});

test("auto-close: when the booking resolves by itself the open case closes", async () => {
  const { booking } = await unresolvedBooking();
  const { case: c } = await S.openForUnresolvedBooking({ row: outboxRow(booking), Bookings, OpsCases });
  await Bookings.transition(booking.id, "confirmed", { supplierReference: "AUTO9", actor: "booking-poller", reason: "supplier confirmed" });
  await S.closeForResolvedBooking({ row: { booking_id: booking.id, event_type: "booking.confirmed", payload: { to: "confirmed" } }, OpsCases });
  const after = await OpsCases.get(c.id, agencyId);
  expect(after.status).toBe("resolved"); expect(after.resolution).toBe("resolved_automatically");
});

test("a new problem on the same booking after resolution opens a fresh case (the unique index only covers live cases)", async () => {
  const { booking } = await unresolvedBooking();
  const first = (await S.openForUnresolvedBooking({ row: outboxRow(booking), Bookings, OpsCases })).case;
  await OpsCases.autoResolveByBooking(booking.id, { note: "test" });
  const second = await S.openForUnresolvedBooking({ row: outboxRow(booking), Bookings, OpsCases });
  expect(second.created).toBe(true); expect(second.case.id).not.toBe(first.id);
});

test("database integrity: a claimed case needs an owner, a resolved case needs a resolution", async () => {
  const { booking } = await unresolvedBooking();
  const { case: c } = await S.openForUnresolvedBooking({ row: outboxRow(booking), Bookings, OpsCases });
  await expect(db.query(`UPDATE ops_cases SET status='claimed' WHERE id=$1`, [c.id])).rejects.toThrow();
  await expect(db.query(`UPDATE ops_cases SET status='resolved' WHERE id=$1`, [c.id])).rejects.toThrow();
});

test("list scopes: unclaimed sorted by priority then deadline; mine vs team; tenant isolation; counts", async () => {
  const { booking } = await unresolvedBooking();
  await S.openForUnresolvedBooking({ row: outboxRow(booking), Bookings, OpsCases });
  const urgent = await OpsCases.openOrGet({ agencyId, kind: "authorization_expiring", priority: "urgent", title: "hold lapsing", paymentId: null, dedupeKey: `t-${randomUuid()}`, dueAt: new Date(Date.now() + 3600e3) });
  const open = await OpsCases.list({ agencyId, scope: "open", ownerKey: "u1" });
  expect(open[0].priority).toBe("urgent");
  await OpsCases.claim(urgent.case.id, agencyId, { ownerKey: "u1", ownerName: "U1" });
  expect((await OpsCases.list({ agencyId, scope: "mine", ownerKey: "u1" })).map((r) => r.id)).toContain(urgent.case.id);
  expect((await OpsCases.list({ agencyId, scope: "team", ownerKey: "u2" })).map((r) => r.id)).toContain(urgent.case.id);
  expect((await OpsCases.list({ agencyId, scope: "team", ownerKey: "u1" })).map((r) => r.id)).not.toContain(urgent.case.id);
  expect(await OpsCases.get(urgent.case.id, "00000000-0000-4000-8000-000000000099")).toBeNull();
  const counts = await OpsCases.counts(agencyId);
  expect(counts.open).toBeGreaterThan(0); expect(counts.claimed).toBeGreaterThan(0);
});
