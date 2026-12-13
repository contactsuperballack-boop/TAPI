const { getFieldCrypto } = require("./fieldCrypto");
const { syncBooking, supplierBookingId } = require("./bookingSync");

const LEASE_MS = 60_000;
const RETRY_BASE_MS = 15_000;
const MAX_ATTEMPTS = 20;
const TRACKED_EVENTS = new Set([
  "order.created", "order.creation_failed", "air.order.changed",
  "order.airline_initiated_change_detected", "order_cancellation.created",
  "order_cancellation.confirmed", "air.payment.failed", "air.payment.succeeded", "air.payment.pending", "air.payment.cancelled",
]);

function createDuffelWebhookWorker({ database = null, fieldCrypto = null, bookings = null, supplierLookup = null, now = () => Date.now() } = {}) {
  // Lazy defaults keep the worker's pure logic injectable in unit tests without
  // requiring a live PostgreSQL driver or supplier registry at module load.
  database = database || require("../db");
  bookings = bookings || require("../repositories").Bookings;
  supplierLookup = supplierLookup || require("./supplierRegistry").getSupplier;
  const cryptoService = fieldCrypto || getFieldCrypto();
  async function claimBatch(limit = 20) {
    const { rows } = await database.query(
      `UPDATE duffel_webhook_inbox SET attempts=attempts+1, processing_started_at=now(), available_at=now()+($2 || ' milliseconds')::interval
       WHERE event_id IN (SELECT event_id FROM duffel_webhook_inbox WHERE processed_at IS NULL AND dead_at IS NULL AND available_at<=now()
         ORDER BY received_at LIMIT $1 FOR UPDATE SKIP LOCKED) RETURNING *`, [limit, LEASE_MS]
    );
    return rows;
  }
  async function markProcessed(eventId, outcome) {
    await database.query(`UPDATE duffel_webhook_inbox SET processed_at=now(), processing_started_at=NULL,last_error=NULL,outcome=$2 WHERE event_id=$1`, [eventId, outcome]);
  }
  async function retry(row, error) {
    const dead = row.attempts >= MAX_ATTEMPTS;
    const delay = Math.min(RETRY_BASE_MS * (2 ** Math.max(0, row.attempts - 1)), 15 * 60_000);
    await database.query(
      `UPDATE duffel_webhook_inbox SET processing_started_at=NULL, available_at=now()+($2 || ' milliseconds')::interval,
       last_error=$3, dead_at=CASE WHEN $4 THEN now() ELSE dead_at END WHERE event_id=$1`,
      [row.event_id, delay, String(error && error.message || error).slice(0, 500), dead]
    );
  }
  async function processOne(row) {
    const raw = Buffer.from(cryptoService.decrypt(row.encrypted_payload, `duffel-webhook:${row.event_id}`), "base64");
    const event = JSON.parse(raw.toString("utf8"));
    if (!TRACKED_EVENTS.has(event.type)) { await markProcessed(row.event_id, "ignored_untracked_event"); return "ignored"; }
    if (event.live_mode === true) { await markProcessed(row.event_id, "ignored_live_event_while_live_mode_locked"); return "ignored_live"; }
    const object = event.data && event.data.object || {};
    const supplierOrderId = event.type.startsWith("order_cancellation.")
      ? (object.order_id || object.order && object.order.id || row.supplier_order_id)
      : (object.id || object.order_id || row.supplier_order_id);
    if (!supplierOrderId) { await markProcessed(row.event_id, "no_supplier_order_reference"); return "unmatched"; }
    const booking = await bookings.findBySupplierBookingId(supplierOrderId);
    // Duffel can deliver the event before the order-creation HTTP response has
    // been persisted locally. Retry rather than losing that race permanently.
    if (!booking) throw new Error(`No TAPI booking is linked to Duffel order ${supplierOrderId} yet; retrying event correlation.`);
    if (event.type === "order.creation_failed") {
      if (["pending", "processing"].includes(booking.status)) {
        await bookings.transition(booking.id, "failed", { actor: "duffel-webhook", reason: "Duffel reported order creation failure" });
      }
      await markProcessed(row.event_id, "order_creation_failed");
      return "failed_booking";
    }
    if (event.type === "order.airline_initiated_change_detected") {
      await database.query(`UPDATE duffel_webhook_inbox SET outcome='airline_schedule_change_alert' WHERE event_id=$1`, [row.event_id]);
      await markProcessed(row.event_id, "airline_schedule_change_alert_support_review_required");
      return "schedule_change_alert";
    }
    if (event.type.startsWith("air.payment.")) {
      await markProcessed(row.event_id, "supplier_payment_event_recorded_no_customer_payment_transition");
      return "payment_event";
    }
    const supplier = supplierLookup(booking.supplier_code);
    const live = await supplier.getBooking(supplierBookingId(booking));
    // Cancellation events are confirmed only from a fresh supplier order read.
    if (event.type === "order_cancellation.confirmed") {
      if (live.state !== "cancelled") throw new Error("Duffel cancellation event received but the latest order is not confirmed cancelled.");
      if (booking.status === "confirmed") {
        await bookings.transition(booking.id, "cancel_requested", { actor: "duffel-webhook", reason: "Duffel confirmed supplier cancellation" });
        await bookings.transition(booking.id, "cancelled", { actor: "duffel-webhook", reason: "Duffel order reports cancellation confirmed" });
      } else if (["cancel_requested", "reconciliation_required"].includes(booking.status)) {
        await bookings.transition(booking.id, "cancelled", { actor: "duffel-webhook", reason: "Duffel order reports cancellation confirmed" });
      }
      if (object.id) {
        await database.query(`UPDATE duffel_cancellation_quotes SET status='confirmed',confirmed_at=COALESCE(confirmed_at,now()) WHERE supplier_cancellation_id=$1 AND status IN ('confirming','reconciliation_required')`, [object.id]);
      }
      await markProcessed(row.event_id, "supplier_cancellation_confirmed");
      return "cancelled";
    }
    const result = await syncBooking(booking, { Bookings: bookings, getSupplier: supplierLookup, actor: "duffel-webhook" });
    await markProcessed(row.event_id, result.changed ? `booking_${result.booking.status}` : "supplier_state_unchanged");
    return result.changed ? "booking_updated" : "unchanged";
  }
  async function processBatch(limit = 20) {
    const rows = await claimBatch(limit);
    const summary = { claimed: rows.length, processed: 0, failed: 0, ignored: 0 };
    for (const row of rows) {
      try { const result = await processOne(row); summary.processed++; if (result.startsWith("ignored")) summary.ignored++; }
      catch (error) { summary.failed++; await retry(row, error); }
    }
    return summary;
  }
  return { claimBatch, processOne, processBatch };
}

module.exports = { createDuffelWebhookWorker, TRACKED_EVENTS, LEASE_MS, MAX_ATTEMPTS };
