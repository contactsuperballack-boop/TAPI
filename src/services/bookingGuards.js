// Shared duplicate-booking protection for every vertical (flights, hotels, buses).
//   1. one LIVE booking per offer: a different idempotency key while a booking for the offer is open, ambiguous or
//      confirmed is refused (409) instead of creating a second supplier booking;
//   2. the database's unique index (migration 021) is the race-safe backstop, and its violation is mapped to the same 409.
// Same idempotency key = a retry: it falls through to createOrGetExisting, which returns the existing booking.
const { Errors } = require("../domain/errors");

async function createBookingGuarded(Bookings, args) {
  const live = await Bookings.findLiveForOffer(args.offerId);
  if (live && live.idempotency_key !== args.idempotencyKey) {
    throw Errors.BookingInProgressForOffer(`Booking ${live.id} for this offer is '${live.status}'. Wait for it to resolve instead of booking again.`);
  }
  try {
    return await Bookings.createOrGetExisting(args);
  } catch (err) {
    if (err && err.code === "23505" && /uniq_live_booking_per_offer/.test(err.constraint || err.message || "")) {
      throw Errors.BookingInProgressForOffer("Another booking for this offer was created at the same moment.");
    }
    throw err;
  }
}

module.exports = { createBookingGuarded };
