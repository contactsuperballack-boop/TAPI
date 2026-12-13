// Mirrors supplier booking state into an attached Agent trip item. This is shared by
// synchronous booking responses, status refreshes and the background flight poller.
// The row lock makes transition notifications one-time across concurrent refreshes.
const db = require("../db");
const { Trips } = require("../repositories/trips");
const { mapBookingStatusToItemStatus } = require("../domain/tripStateMachine");
const { syncTripStatus } = require("./tripSync");
const { createNotifier } = require("./notify");
const { getMailer } = require("./mailer");

const EVENT_BY_STATUS = {
  confirmed: "booking_confirmed",
  failed: "booking_failed",
  ticketing_pending: "booking_ticketing_pending",
  action_required: "booking_action_required",
  reconciliation_required: "booking_unconfirmed",
  cancelled: "booking_cancelled",
};

async function sendStatusNotification({ trip, item, booking, status }) {
  const party = await Trips.bookingParties(trip, { withPassport: false });
  if (!party || !party.email) return;
  const notifier = createNotifier({ getMailer: () => getMailer(), baseUrl: process.env.PUBLIC_APP_URL || `http://localhost:${process.env.PORT || 3000}` });
  const common = { to: party.email, tripTitle: trip.title, tripId: trip.id, itemKind: item.kind };
  if (status === "confirmed") return notifier.bookingConfirmed({ ...common, ref: booking.supplier_reference || booking.supplierReference || booking.confirmationNumber, finalPrice: item.quoted_price, currency: item.currency });
  if (status === "failed") return notifier.bookingFailed(common);
  if (status === "ticketing_pending") return notifier.ticketingPending(common);
  if (status === "action_required") return notifier.bookingActionRequired(common);
  if (status === "reconciliation_required") return notifier.bookingUnderReview(common);
  if (status === "cancelled") return notifier.bookingCancelled(common);
}

async function syncTripItemForBooking(booking, { trip: suppliedTrip, item: suppliedItem } = {}) {
  const bookingId = booking && (booking.id || booking.bookingId);
  const agencyId = booking && (booking.agency_id || booking.agencyId);
  if (!bookingId || !agencyId || !booking.status) return null;

  let trip = suppliedTrip; let item = suppliedItem;
  if (!item || !trip) {
    const { rows } = await db.query(
      `SELECT trip_id, id AS item_id FROM agent_trip_items WHERE agency_id=$1 AND booking_id=$2 LIMIT 1`, [agencyId, bookingId]
    );
    if (!rows[0]) return null;
    trip = trip || await Trips.get(rows[0].trip_id, agencyId);
    item = item || await Trips.getItem(rows[0].item_id, rows[0].trip_id, agencyId);
  }
  if (!trip || !item) return null;

  // Keep the customer-facing prepayment state in step with the authoritative booking state.
  // This update is deliberately independent of the item-status notification's changed check.
  const checkoutStatus = ({
    processing: "booking_submitted", ticketing_pending: "ticketing_pending", confirmed: "confirmed",
    reconciliation_required: "reconciliation_required", refund_pending: "refund_pending", refunded: "refunded",
    failed: "refund_pending", cancelled: "refund_pending", refund_failed: "reconciliation_required",
  })[booking.status];
  if (checkoutStatus) {
    await db.query(
      `UPDATE prepayment_checkouts pc SET status=$2, updated_at=now()
        FROM bookings b WHERE pc.booking_id=b.id AND b.id=$1`, [bookingId, checkoutStatus]);
  }
  const status = mapBookingStatusToItemStatus(booking.status);
  const reference = booking.supplier_reference || booking.supplierReference || booking.confirmationNumber || null;
  const update = await Trips.setItemStatus(item.id, agencyId, status, bookingId, reference);
  if (!update || !update.changed) return { status, changed: false };

  const eventType = EVENT_BY_STATUS[status];
  if (eventType) {
    await Trips.event(agencyId, trip.id, eventType, { itemId: item.id, bookingId, status, by: booking.actor || "supplier_sync" });
    await sendStatusNotification({ trip, item, booking, status });
  }
  await syncTripStatus(agencyId, trip.id);
  return { status, changed: true, previousStatus: update.previousStatus };
}

async function syncTripItemForBookingId(bookingId, agencyId) {
  const { rows } = await db.query(`SELECT * FROM bookings WHERE id=$1 AND agency_id=$2`, [bookingId, agencyId]);
  return rows[0] ? syncTripItemForBooking(rows[0]) : null;
}

module.exports = { syncTripItemForBooking, syncTripItemForBookingId, EVENT_BY_STATUS };
