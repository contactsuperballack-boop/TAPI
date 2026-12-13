// Best-effort emails to travellers about their bookings. A failure here must never undo a booking or fail a
// request, so errors are logged (without message bodies) and swallowed. Plain text, no secrets, one link.
const clean = (t, n = 80) => String(t || "").replace(/[\r\n]+/g, " ").trim().slice(0, n);
const money = (p, c) => `${c} ${Number(p).toFixed(2)}`;

function createNotifier({ getMailer, baseUrl = "http://localhost:3000", log = console.error } = {}) {
  const link = (tripId) => `${baseUrl}/app/#/trips/${tripId}`;
  async function send(to, subject, text) {
    const mailer = getMailer && getMailer();
    if (!mailer || !to) return false;
    try { await mailer.send({ to, subject: clean(subject, 120), text }); return true; }
    catch (err) { log(`[notify] send failed (${err.code || "error"}): ${err.message}`); return false; }
  }
  return {
    bookingConfirmed: ({ to, tripTitle, tripId, itemKind, ref, finalPrice, currency }) =>
      send(to, `Your ${itemKind} is booked: ${clean(tripTitle, 50)}`, `Good news. Your ${itemKind} for "${clean(tripTitle)}" is booked.\nConfirmation reference: ${clean(ref, 80)}\nFinal price: ${money(finalPrice, currency)}\n\nSee your trip: ${link(tripId)}`),
    bookingDeclined: ({ to, tripTitle, tripId, itemKind, reason }) =>
      send(to, `We could not book your ${itemKind}: ${clean(tripTitle, 50)}`, `Your agent could not complete the ${itemKind} for "${clean(tripTitle)}".\nReason: ${clean(reason, 500)}\nNothing was booked.\n\nYou can choose another option here: ${link(tripId)}`),
    bookingFailed: ({ to, tripTitle, tripId, itemKind }) =>
      send(to, `Your ${itemKind} booking could not be completed: ${clean(tripTitle, 50)}`, `The supplier could not complete your ${itemKind} booking for "${clean(tripTitle)}". The booking is marked failed in TAPI. Please review your trip or contact your travel agent before trying another option.\n\nSee your trip: ${link(tripId)}`),
    repriced: ({ to, tripTitle, tripId, itemKind, newPrice, currency, note }) =>
      send(to, `Please review a new price: ${clean(tripTitle, 50)}`, `The price for your ${itemKind} on "${clean(tripTitle)}" changed to ${money(newPrice, currency)}.\nNote from your agent: ${clean(note, 500)}\nNothing was booked. Review and approve the new price if you still want it:\n${link(tripId)}`),
    documentAvailable: ({ to, tripTitle, tripId, itemKind, documentKind, fileName }) =>
      send(to, `Your ${clean(documentKind, 40).replace(/_/g, " ")} is ready: ${clean(tripTitle, 50)}`, `A ${clean(documentKind, 40).replace(/_/g, " ")} for your ${clean(itemKind, 30)} is now available in TAPI.\nFile: ${clean(fileName, 120)}\n\nSign in to view your trip and download the document:\n${link(tripId)}\n\nThis message confirms that a document was uploaded to your trip; it does not independently verify ticket or voucher validity.`),
    ticketingPending: ({ to, tripTitle, tripId }) =>
      send(to, `Ticket issuance is pending: ${clean(tripTitle, 50)}`, `Your flight reservation is still being processed. A reservation reference may exist, but the ticket has not yet been confirmed as issued. We will update your trip when the supplier responds.\n\nSee your trip: ${link(tripId)}`),
    bookingActionRequired: ({ to, tripTitle, tripId }) =>
      send(to, `Action needed for your booking: ${clean(tripTitle, 50)}`, `The supplier needs additional information or action before your booking can be completed. Please open your trip and contact your travel agent if the required action is unclear.\n\nSee your trip: ${link(tripId)}`),
    bookingUnderReview: ({ to, tripTitle, tripId }) =>
      send(to, `We are checking your booking: ${clean(tripTitle, 50)}`, `We could not yet verify the supplier's final booking outcome. Our team is checking it. Please do not submit another booking for this item while the review is in progress.\n\nSee your trip: ${link(tripId)}`),
    bookingCancelled: ({ to, tripTitle, tripId }) =>
      send(to, `Booking cancelled: ${clean(tripTitle, 50)}`, `The supplier has reported this booking as cancelled. Open your trip for the latest details and contact your travel agent if you need help.\n\nSee your trip: ${link(tripId)}`),
  };
}
module.exports = { createNotifier };
