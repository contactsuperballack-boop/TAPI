// The flight booking flow, extracted from the route so it can be exercised with injected faults (crashes, supplier
// timeouts, duplicate requests) without HTTP or a database. The route is now a thin wrapper.
//
// Ordering is the safety property (each step is covered by a failure-scenario test):
//   1. everything that can be rejected WITHOUT side effects (offer, supplier config, sandbox-only fields) first,
//   2. the idempotent insert (one booking per idempotency key),
//   3. the submission intent is saved BEFORE the supplier is called,
//   4. a supplier failure is classified fail-safe (only provable refusals are 'failed'),
//   5. an accepted async booking has its supplier id + state saved in ONE transaction.
const { Errors } = require("../domain/errors");
const { mapBookingState } = require("../domain/bookingState");
const { classifyBookingOutcome } = require("../domain/bookingFailure");
const { classifyBookResult } = require("./bookingSync");
const { createBookingGuarded } = require("./bookingGuards");
const { toMinor } = require("../domain/money");

/**
 * @param {{agencyId:string, idempotencyKey:string, body:object}} input
 * @param {{Offers, Bookings, getSupplier:Function, hashRequestBody:Function, newId:Function, now?:()=>Date}} deps
 * @returns {Promise<{replay:true, booking:object} | {replay:false, httpStatus:number, booking:object, supplierRaw:any, async:boolean}>}
 */
async function executeFlightBooking({ agencyId, idempotencyKey, body }, deps) {
  const { Offers, Bookings, getSupplier, hashRequestBody, newId, now = () => new Date() } = deps;
  const { offerId, passengers, contact, travelerIds } = body;

  const offer = await Offers.get(offerId, agencyId);
  if (!offer) throw Errors.NotFound("Offer");
  if (new Date(offer.expires_at) < now()) throw Errors.OfferExpired(offer.id);

  // Resolve the supplier and validate request options BEFORE any booking row exists: a rejection here must not
  // leave a half-started booking behind.
  const supplier = getSupplier(offer.supplier_code);
  const caps = supplier.capabilities;
  if (caps.bookable === false) {
    // Search-only supplier (e.g. LetsFG over MCP): no booking row, no side effect. The offer can still go into a trip for a
    // consultant to book through the supplier's own page.
    throw Errors.NotSupported("Booking through this supplier is not enabled yet. Add the offer to your trip and ask a consultant to book it.");
  }
  if ((body.sandboxScenario || body.sandboxSpeed) && !caps.sandbox) {
    throw Errors.ValidationFailed("sandboxScenario/sandboxSpeed are only accepted when the supplier is running in sandbox mode.");
  }
  // Explicit suppliers must be re-priced before a booking row or supplier mutation exists.
  // The adapter repeats this check immediately before POST /air/orders to close the price race.
  let preparedSupplierPassengers;
  if (caps.offerValidation === "explicit") {
    const validation = await supplier.validateOffer(offer.supplier_offer_ref, { passengers, contact, travelerIds: travelerIds || [], agencyId });
    const latest = validation && validation.offer;
    const samePrice = latest && Number(latest.price) === Number(offer.price) && String(latest.currency).toUpperCase() === String(offer.currency).toUpperCase();
    if (!validation || !validation.valid || !samePrice) {
      throw Object.assign(new Error("The supplier price or availability changed. Search again and obtain fresh customer approval before booking."), { code: "PRICE_CHANGED", status: 409 });
    }
    preparedSupplierPassengers = validation.preparedPassengers;
  }

  // Optional pilot control: refuse a Duffel order unless the operator's
  // recorded supplier float covers the exact supplier price. This is a
  // register-based guard, not a live Duffel balance query; disabled by
  // default until the float register has been reconciled by treasury staff.
  if (offer.supplier_code === "duffel" && process.env.DUFFEL_FLOAT_GUARD_ENABLED === "true") {
    const { SupplierTreasury } = require("./supplierTreasury");
    await SupplierTreasury.assertSufficientFloat({
      agencyId, supplierCode: "duffel", currency: offer.currency,
      requiredMinor: toMinor(offer.price, offer.currency),
    });
  }

  // One live booking per offer, with the database index as the race-safe backstop (see bookingGuards.js).
  const created = await createBookingGuarded(Bookings, {
    agencyId, offerId: offer.id, type: "flight", idempotencyKey, supplierCode: offer.supplier_code,
    travelerIds: travelerIds || [], correlationId: newId(), requestHash: hashRequestBody(body),
  });
  const { booking, isNew, hashMismatch } = created;
  if (!isNew) {
    if (hashMismatch) throw Errors.IdempotencyKeyReused(idempotencyKey);
    return { replay: true, booking }; // genuine retry or lost race: never call the supplier again
  }

  // Server-owned submission key, persisted with the intent BEFORE the supplier call.
  const submissionKey = `tapi-bk-${booking.id}`;
  await Bookings.beginSubmission(booking.id, submissionKey);

  let supplierResult;
  try {
    supplierResult = await supplier.book(offer.supplier_offer_ref, passengers, contact, {
      supplierSearchId: offer.payload && offer.payload.supplierSearchId,
      idempotencyKey: submissionKey,
      bookingId: booking.id,
      agencyId,
      expectedPrice: offer.price,
      expectedCurrency: offer.currency,
      travelerIds: travelerIds || [],
      preparedPassengers: preparedSupplierPassengers,
      wantSeat: body.wantSeat,
      sandboxScenario: body.sandboxScenario,
      sandboxSpeed: body.sandboxSpeed,
    });
  } catch (err) {
    const failureStatus = classifyBookingOutcome(err);
    await Bookings.transition(booking.id, failureStatus, { actor: "system", reason: err.message });
    await Bookings.recordSupplierAudit(booking.id, offer.supplier_code, { passengers, contact }, { error: err.message }, failureStatus);
    throw err;
  }

  await Bookings.recordSupplierAudit(booking.id, offer.supplier_code, { passengers, contact }, supplierResult.raw, supplierResult.status);

  const { asyncBooking, httpStatus, initialStatus } = classifyBookResult(caps, supplierResult);
  const finalStatus = asyncBooking ? initialStatus : mapBookingState({
    rawStatus: supplierResult.status, reference: supplierResult.pnr, checkoutUrl: supplierResult.bookingUrl,
  });
  const updated = asyncBooking
    ? await Bookings.recordSupplierAcceptance(booking.id, supplierResult.supplierBookingRef)
    : await Bookings.transition(booking.id, finalStatus, {
        supplierReference: supplierResult.supplierBookingRef || supplierResult.pnr || null,
        checkoutUrl: supplierResult.bookingUrl || null,
        actor: "system",
        reason: "supplier responded",
      });
  return { replay: false, httpStatus, booking: updated, supplierRaw: supplierResult.raw, async: asyncBooking };
}

module.exports = { executeFlightBooking };
