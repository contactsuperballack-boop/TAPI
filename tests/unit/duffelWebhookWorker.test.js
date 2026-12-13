const test = require("node:test");
const assert = require("node:assert/strict");
const { createFieldCrypto, parseKeys } = require("../../src/services/fieldCrypto");
const { createDuffelWebhookWorker } = require("../../src/services/duffelWebhookWorker");

function cryptoService() { return createFieldCrypto(parseKeys({ FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") })); }
function makeEvent(type, object, id = "wev_1") { return { id, type, live_mode: false, data: { object }, idempotency_key: object.order_id || object.id }; }

test("Duffel worker ignores untracked and live-mode events without calling a supplier", async () => {
  const c = cryptoService(); const calls = [];
  const worker = createDuffelWebhookWorker({
    database: { query: async (sql, params) => { calls.push({ sql, params }); return { rows: [] }; } },
    fieldCrypto: c,
    bookings: { findBySupplierBookingId: async () => { throw new Error("must not query booking"); } },
  });
  const event = makeEvent("ping.triggered", { id: "ping_1" });
  const encrypted = c.encrypt(Buffer.from(JSON.stringify(event)).toString("base64"), `duffel-webhook:${event.id}`);
  assert.equal(await worker.processOne({ event_id: event.id, encrypted_payload: encrypted, supplier_order_id: null }), "ignored");
  const live = makeEvent("order.created", { id: "ord_live" }, "wev_live"); live.live_mode = true;
  const encryptedLive = c.encrypt(Buffer.from(JSON.stringify(live)).toString("base64"), `duffel-webhook:${live.id}`);
  assert.equal(await worker.processOne({ event_id: live.id, encrypted_payload: encryptedLive, supplier_order_id: "ord_live" }), "ignored_live");
  assert.equal(calls.length, 2);
});

test("Duffel cancellation webhook resolves supplier order id and only cancels after fresh supplier evidence", async () => {
  const c = cryptoService(); const outcomes = [];
  const event = makeEvent("order_cancellation.confirmed", { id: "ore_cancel", order_id: "ord_123" });
  const encrypted = c.encrypt(Buffer.from(JSON.stringify(event)).toString("base64"), `duffel-webhook:${event.id}`);
  const booking = { id: "booking-1", supplier_code: "duffel", supplier_booking_id: "ord_123", status: "reconciliation_required" };
  const bookings = {
    findBySupplierBookingId: async (id) => { assert.equal(id, "ord_123"); return booking; },
    transition: async (id, to, meta) => { outcomes.push({ id, to, meta }); booking.status = to; return booking; },
  };
  const worker = createDuffelWebhookWorker({
    database: { query: async (sql, params) => { if (sql.includes("processed_at=now()")) outcomes.push({ processed: params }); return { rows: [] }; } },
    fieldCrypto: c,
    bookings,
    supplierLookup: () => ({ getBooking: async (id) => { assert.equal(id, "ord_123"); return { state: "cancelled" }; } }),
  });
  assert.equal(await worker.processOne({ event_id: event.id, encrypted_payload: encrypted, supplier_order_id: "ord_123" }), "cancelled");
  assert.deepEqual(outcomes.filter((x) => x.to).map((x) => x.to), ["cancelled"]);
  assert.equal(booking.status, "cancelled");
});


test("Duffel worker retries an event that races ahead of the local order record", async () => {
  const c = cryptoService();
  const event = makeEvent("order.created", { id: "ord_race" });
  const encrypted = c.encrypt(Buffer.from(JSON.stringify(event)).toString("base64"), `duffel-webhook:${event.id}`);
  const worker = createDuffelWebhookWorker({
    database: { query: async () => ({ rows: [] }) }, fieldCrypto: c,
    bookings: { findBySupplierBookingId: async () => null },
    supplierLookup: () => { throw new Error("supplier must not be called"); },
  });
  await assert.rejects(() => worker.processOne({ event_id: event.id, encrypted_payload: encrypted, supplier_order_id: "ord_race" }), /retrying event correlation/);
});
