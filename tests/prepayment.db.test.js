// PostgreSQL integration coverage for Sprint 6/7 pay-first checkout.
// Runs in CI's throwaway Postgres database; never point TEST_DATABASE_URL at real data.
const { resetDatabase, seedAgency, closeDb } = require("./setup");

let db, PrepaymentCheckouts, agencyId, fixtureNo = 0;

beforeAll(async () => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
  await resetDatabase();
  ({ agencyId } = await seedAgency("Prepayment Integration Agency"));
  db = require("../src/db");
  ({ PrepaymentCheckouts } = require("../src/repositories"));
});
afterAll(async () => { await closeDb(); });

async function makeCheckoutFixture({ offerExpiry = new Date(Date.now() + 60 * 60 * 1000) } = {}) {
  fixtureNo++;
  const traveler = (await db.query(
    `INSERT INTO travelers (agency_id, first_name, last_name) VALUES ($1,$2,$3) RETURNING id`,
    [agencyId, `Test${fixtureNo}`, "Traveller"])).rows[0];
  const trip = (await db.query(
    `INSERT INTO agent_trips (agency_id, traveler_id, title) VALUES ($1,$2,$3) RETURNING id`,
    [agencyId, traveler.id, `Prepayment trip ${fixtureNo}`])).rows[0];
  const search = (await db.query(
    `INSERT INTO searches (agency_id, type, criteria, supplier_code, status) VALUES ($1,'flight','{}','duffel','completed') RETURNING id`,
    [agencyId])).rows[0];
  const offer = (await db.query(
    `INSERT INTO offers (search_id, agency_id, type, supplier_code, supplier_offer_ref, price, currency, payload, expires_at)
     VALUES ($1,$2,'flight','duffel',$3,500,'USD','{}',$4) RETURNING id`,
    [search.id, agencyId, `offer-${fixtureNo}`, offerExpiry])).rows[0];
  const item = (await db.query(
    `INSERT INTO agent_trip_items (agency_id, trip_id, kind, status, offer_id, quoted_price, currency, price_label)
     VALUES ($1,$2,'flight','approved',$3,500,'USD','confirmed') RETURNING id`,
    [agencyId, trip.id, offer.id])).rows[0];
  const approval = (await db.query(
    `INSERT INTO agent_trip_approvals
       (agency_id, trip_id, trip_item_id, offer_id, approved_price, currency, tolerance_pct, status,
        expires_at, approved_customer_total_minor, approved_customer_currency)
     VALUES ($1,$2,$3,$4,500,'USD',0,'active',now()+interval '30 minutes',75000000,'NGN') RETURNING id`,
    [agencyId, trip.id, item.id, offer.id])).rows[0];
  return { tripId: trip.id, itemId: item.id, tripItemId: item.id, approvalId: approval.id, offerId: offer.id };
}

test("trip-item status constraint accepts payment, ticketing and consultant-fulfilment states", async () => {
  const f = await makeCheckoutFixture();
  const accepted = ["selected", "approved", "awaiting_payment", "booking", "ticketing_pending", "agent_requested", "agent_working", "confirmed", "action_required", "failed", "reconciliation_required", "cancelled"];
  for (const status of accepted) {
    await expect(db.query(`UPDATE agent_trip_items SET status=$2 WHERE id=$1`, [f.itemId, status])).resolves.toBeDefined();
  }
  await expect(db.query(`UPDATE agent_trip_items SET status='not_a_real_state' WHERE id=$1`, [f.itemId])).rejects.toThrow(/check constraint/i);
});

test("concurrent identical checkout requests return one durable checkout, booking, order and payment", async () => {
  const f = await makeCheckoutFixture();
  const args = { agencyId, ...f, idempotencyKey: `checkout-race-${fixtureNo}` };
  const [a, b] = await Promise.all([
    PrepaymentCheckouts.create(args),
    PrepaymentCheckouts.create(args),
  ]);
  expect(a.id).toBe(b.id);
  expect([a.isNew, b.isNew].filter(Boolean)).toHaveLength(1);
  for (const [table, id] of [["bookings", a.booking_id], ["orders", a.order_id], ["payments", a.payment_id]]) {
    const result = await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE id=$1`, [id]);
    expect(result.rows[0].n).toBe(1);
  }
  const counts = await db.query(
    `SELECT (SELECT count(*)::int FROM prepayment_checkouts WHERE approval_id=$1) AS checkouts,
            (SELECT count(*)::int FROM bookings WHERE id=$2) AS bookings,
            (SELECT count(*)::int FROM orders WHERE id=$3) AS orders,
            (SELECT count(*)::int FROM payments WHERE id=$4) AS payments`,
    [f.approvalId, a.booking_id, a.order_id, a.payment_id]);
  expect(counts.rows[0]).toEqual({ checkouts: 1, bookings: 1, orders: 1, payments: 1 });
  const item = await db.query(`SELECT status, booking_id FROM agent_trip_items WHERE id=$1`, [f.itemId]);
  expect(item.rows[0].status).toBe("awaiting_payment");
  expect(item.rows[0].booking_id).toBe(a.booking_id);
});

test("reusing a checkout idempotency key for a different trip item is rejected", async () => {
  const f = await makeCheckoutFixture();
  const key = `checkout-reuse-${fixtureNo}`;
  await PrepaymentCheckouts.create({ agencyId, ...f, idempotencyKey: key });
  await expect(PrepaymentCheckouts.create({ agencyId, ...f, tripItemId: "00000000-0000-4000-8000-000000000001", idempotencyKey: key }))
    .rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });
});

test("an expired supplier offer rolls back without creating financial or booking records", async () => {
  const f = await makeCheckoutFixture({ offerExpiry: new Date(Date.now() - 60 * 1000) });
  await expect(PrepaymentCheckouts.create({ agencyId, ...f, idempotencyKey: `expired-${fixtureNo}` }))
    .rejects.toMatchObject({ code: "OFFER_EXPIRED" });
  const counts = await db.query(
    `SELECT (SELECT count(*)::int FROM bookings WHERE idempotency_key=$1) AS bookings,
            (SELECT count(*)::int FROM orders WHERE idempotency_key=$2) AS orders,
            (SELECT count(*)::int FROM payments WHERE idempotency_key=$3) AS payments,
            (SELECT count(*)::int FROM prepayment_checkouts WHERE approval_id=$4) AS checkouts`,
    [`prepayment:${f.approvalId}`, `prepayment-order:${f.approvalId}`, `prepayment-payment:${f.approvalId}`, f.approvalId]);
  expect(counts.rows[0]).toEqual({ bookings: 0, orders: 0, payments: 0, checkouts: 0 });
  const approval = await db.query(`SELECT status FROM agent_trip_approvals WHERE id=$1`, [f.approvalId]);
  expect(approval.rows[0].status).toBe("active");
});
