// Executes a captured prepayment into exactly one supplier booking.
// This worker is intentionally limited to Duffel's test-mode adapter until live booking gates are signed off.
const { assertCapturedAmount } = require("../domain/prepayment");
const { classifyBookingOutcome } = require("../domain/bookingFailure");
const { assertValidTransition } = require("../domain/bookingStateMachine");
const { toMinor } = require("../domain/money");

function getDb() { return require("../db"); }
function getTrips() { return require("../repositories/trips").Trips; }

const SUBMISSION_PREFIX = "tapi-prepaid-";

async function loadAndClaim(bookingId) {
  return getDb().withTransaction(async (tx) => {
    const { rows } = await tx.query(
      `SELECT b.*, pc.id AS checkout_id, pc.trip_id AS checkout_trip_id, pc.trip_item_id AS checkout_trip_item_id,
              pc.approval_id, pc.status AS checkout_status,
              pc.amount_minor AS checkout_amount_minor, pc.currency AS checkout_currency,
              pc.payment_due_at, pc.payment_id AS checkout_payment_id,
              p.status AS payment_status, p.provider AS payment_provider, p.captured_minor, p.webhook_verified_at, p.provider_verified_at,
              p.amount AS payment_amount, p.currency AS payment_currency, p.provider_ref,
              a.approved_price, a.currency AS approved_currency, a.tolerance_pct,
              a.status AS approval_status, a.payment_id AS approval_payment_id, a.approved_customer_total_minor, a.approved_customer_currency,
              i.id AS trip_item_id, i.kind AS item_kind, i.status AS item_status, i.offer_id AS item_offer_id,
              t.id AS trip_id, t.traveler_id,
              o.supplier_offer_ref, o.price AS offer_price, o.currency AS offer_currency,
              o.expires_at AS offer_expires_at, o.payload AS offer_payload
         FROM bookings b
         JOIN prepayment_checkouts pc ON pc.booking_id=b.id
         JOIN payments p ON p.id=pc.payment_id
         JOIN agent_trip_approvals a ON a.id=pc.approval_id AND a.agency_id=b.agency_id
         JOIN agent_trip_items i ON i.id=pc.trip_item_id AND i.agency_id=b.agency_id
         JOIN agent_trips t ON t.id=pc.trip_id AND t.agency_id=b.agency_id
         JOIN offers o ON o.id::text=b.offer_id AND o.agency_id=b.agency_id
        WHERE b.id=$1
        FOR UPDATE OF b, pc, p, a, i, o`, [bookingId]);
    const c = rows[0];
    if (!c) throw Object.assign(new Error("Prepaid booking context was not found."), { code: "PREPAYMENT_CONTEXT_NOT_FOUND" });
    const submissionKey = `${SUBMISSION_PREFIX}${c.id}`;
    // Outbox delivery is at-least-once. Resolve already-advanced bookings before checking the
    // checkout/payment's current status: a completed refund or submitted order is a valid replay.
    if (["processing", "ticketing_pending", "confirmed"].includes(c.status) || c.supplier_booking_id) {
      return { context: c, shouldSubmit: false, submissionKey };
    }
    if (["failed", "cancelled", "refund_pending", "refunded", "refund_failed"].includes(c.status)) {
      return { context: c, shouldSubmit: false, submissionKey };
    }
    if (c.status === "reconciliation_required") {
      return { context: c, shouldSubmit: false, submissionKey, attentionRequired: true };
    }
    if (c.payment_status !== "captured" || c.payment_provider !== "paystack" || !(c.provider_verified_at || c.webhook_verified_at) || c.checkout_status !== "captured") {
      return { context: c, shouldSubmit: false, submissionKey, attentionRequired: true, attentionReason: "PAYMENT_NOT_VERIFIED" };
    }
    if (c.approval_status !== "paid" && c.approval_status !== "consumed") {
      return { context: c, shouldSubmit: false, submissionKey, attentionRequired: true, attentionReason: "PREPAYMENT_APPROVAL_NOT_PAID" };
    }
    try {
      assertCapturedAmount({
        capturedMinor: Number(c.captured_minor),
        approvedMinor: Number(c.checkout_amount_minor),
        currency: c.payment_currency,
      });
    } catch (_) {
      return { context: c, shouldSubmit: false, submissionKey, attentionRequired: true, attentionReason: "PREPAYMENT_AMOUNT_MISMATCH" };
    }
    if (c.payment_currency !== c.checkout_currency || c.checkout_currency !== "NGN" ||
        c.approved_customer_currency !== "NGN" || Number(c.approved_customer_total_minor) !== Number(c.checkout_amount_minor) ||
        toMinor(c.payment_amount, "NGN") !== Number(c.checkout_amount_minor)) {
      return { context: c, shouldSubmit: false, submissionKey, attentionRequired: true, attentionReason: "PREPAYMENT_AMOUNT_MISMATCH" };
    }
    if (c.checkout_payment_id !== c.prepaid_payment_id || c.approval_payment_id !== c.checkout_payment_id ||
        c.item_offer_id !== c.offer_id || c.checkout_trip_id !== c.trip_id ||
        c.checkout_trip_item_id !== c.trip_item_id || c.item_kind !== "flight" || c.type !== "flight") {
      return { context: c, shouldSubmit: false, submissionKey, attentionRequired: true, attentionReason: "PREPAYMENT_LINK_MISMATCH" };
    }
    if (c.status === "created") {
      assertValidTransition("created", "pending");
      await tx.query(
        `UPDATE bookings SET status='pending', submission_key=$2, submission_started_at=now(), updated_at=now() WHERE id=$1`,
        [c.id, submissionKey]);
      await tx.query(
        `INSERT INTO booking_state_transitions (booking_id, from_status, to_status, actor, reason)
         VALUES ($1,'created','pending','prepayment-worker','verified customer payment; submitting supplier order')`, [c.id]);
      c.status = "pending";
      c.submission_key = submissionKey;
    } else if (c.status === "pending") {
      // A process may have died after sending the request but before persisting its response.
      // Re-submit only with the exact same supplier idempotency key.
      if (c.submission_key !== submissionKey) {
        return { context: c, shouldSubmit: false, submissionKey, attentionRequired: true };
      }
    } else {
      throw Object.assign(new Error(`Prepaid booking cannot be submitted from '${c.status}'.`), { code: "PREPAYMENT_BOOKING_STATE_INVALID" });
    }
    return { context: c, shouldSubmit: true, submissionKey };
  });
}

async function recordAccepted(context, supplierBookingRef) {
  return getDb().withTransaction(async (tx) => {
    const { rows: currentRows } = await tx.query("SELECT * FROM bookings WHERE id=$1 FOR UPDATE", [context.id]);
    const current = currentRows[0];
    if (!current) throw new Error("Prepaid booking disappeared after supplier acceptance.");
    if (current.supplier_booking_id && current.supplier_booking_id !== supplierBookingRef) {
      throw Object.assign(new Error("Supplier returned a different order reference for an already submitted booking."), { code: "SUPPLIER_REFERENCE_CONFLICT" });
    }
    if (current.status === "pending") {
      assertValidTransition("pending", "processing");
      await tx.query("UPDATE bookings SET status='processing', supplier_booking_id=$2, updated_at=now() WHERE id=$1", [context.id, supplierBookingRef]);
      await tx.query(
        `INSERT INTO booking_state_transitions (booking_id, from_status, to_status, actor, reason)
         VALUES ($1,'pending','processing','prepayment-worker','supplier accepted prepaid order')`, [context.id]);
    } else if (current.status !== "processing" && !["ticketing_pending", "confirmed"].includes(current.status)) {
      throw Object.assign(new Error(`Supplier accepted the order but booking is now '${current.status}'.`), { code: "PREPAYMENT_ACCEPTANCE_STATE_CONFLICT" });
    }
    await tx.query(
      `UPDATE prepayment_checkouts SET status='booking_submitted', updated_at=now()
        WHERE booking_id=$1 AND status IN ('captured','booking_submitted')`, [context.id]);
    await tx.query(
      `UPDATE agent_trip_approvals SET status='consumed', consumed_booking_id=$2
        WHERE id=$1 AND status IN ('paid','payment_pending','consumed')`, [context.approval_id, context.id]);
    await tx.query(
      `UPDATE agent_trip_items SET status='booking', booking_id=$2, updated_at=now()
        WHERE id=$1 AND status IN ('awaiting_payment','booking')`, [context.trip_item_id, context.id]);
    await tx.query(`UPDATE agent_trips SET status='booking', updated_at=now() WHERE id=$1 AND agency_id=$2`, [context.trip_id, context.agency_id]);
    return { ...current, status: current.status === "pending" ? "processing" : current.status, supplier_booking_id: supplierBookingRef };
  });
}

async function setCheckoutStatus(bookingId, status) {
  await getDb().query(`UPDATE prepayment_checkouts SET status=$2, updated_at=now() WHERE booking_id=$1`, [bookingId, status]);
}

async function executePrepaidBooking({ bookingId }, deps = {}) {
  const getSupplier = deps.getSupplier || require("./supplierRegistry").getSupplier;
  const Bookings = deps.Bookings || require("../repositories").Bookings;
  const recordAudit = deps.recordAudit || ((...args) => Bookings.recordSupplierAudit(...args));
  const syncTripItem = deps.syncTripItem || require("./tripBookingSync").syncTripItemForBooking;
  const getTrip = deps.getTrip || getTrips().get.bind(getTrips());
  const getParty = deps.getParty || getTrips().bookingParties.bind(getTrips());
  const updateCheckoutStatus = deps.setCheckoutStatus || setCheckoutStatus;
  const transition = deps.transition || Bookings.transition.bind(Bookings);
  const claim = await (deps.loadAndClaim || loadAndClaim)(bookingId);
  const { context, shouldSubmit, submissionKey } = claim;
  const sendToAttention = async (reason, message = "prepaid booking requires human review before supplier submission") => {
    const current = await Bookings.get(bookingId, context.agency_id);
    if (current && ["created", "pending"].includes(current.status)) {
      await transition(bookingId, "reconciliation_required", { actor: "prepayment-worker", reason: message });
    }
    await updateCheckoutStatus(bookingId, "reconciliation_required");
    const latestBooking = await Bookings.get(bookingId, context.agency_id);
    if (latestBooking) await syncTripItem(latestBooking);
    return { action: "attention_required", reason };
  };

  if (!shouldSubmit) {
    if (context.status === "failed" || context.status === "cancelled") await updateCheckoutStatus(bookingId, "refund_pending");
    if (context.status === "reconciliation_required" || (context.status === "pending" && !context.supplier_booking_id) || claim.attentionRequired) {
      return sendToAttention(claim.attentionReason || "PREPAYMENT_BOOKING_REQUIRES_RECONCILIATION");
    }
    return { action: "already_submitted_or_resolved", status: context.status };
  }

  let supplier;
  try { supplier = getSupplier(context.supplier_code); }
  catch (err) {
    return sendToAttention("PREPAYMENT_SUPPLIER_UNAVAILABLE");
  }
  const caps = supplier.capabilities;
  // Only Duffel test-mode has been explicitly rehearsed as an immediate-charge supplier in this build.
  if (context.supplier_code !== "duffel" || !caps.bookable || !caps.asyncBooking || supplier.client?.environment !== "test") {
    return sendToAttention("PREPAYMENT_SUPPLIER_NOT_RELEASED");
  }

  const trip = await getTrip(context.trip_id, context.agency_id);
  const party = trip ? await getParty(trip) : null;
  if (!trip || !party) {
    const err = Object.assign(new Error("Traveller profile could not be loaded for prepaid booking."), { code: "TRAVELLER_PROFILE_UNAVAILABLE" });
    return sendToAttention(err.code, "traveller profile could not be loaded for prepaid supplier fulfilment");
  }

  const passengers = [{
    firstName: party.first_name, lastName: party.last_name, dateOfBirth: party.date_of_birth,
    passportNumber: party.passport_number, passportCountry: party.passport_country,
    passportExpiry: party.passport_expiry, nationality: party.nationality,
  }];
  const contact = { email: party.email, phone: party.phone || undefined };

  let validation;
  try {
    validation = await supplier.validateOffer(context.supplier_offer_ref, {
      passengers, contact, travelerIds: [context.traveler_id], agencyId: context.agency_id,
    });
  } catch (err) {
    return sendToAttention("OFFER_VALIDATION_UNAVAILABLE", "supplier offer validation could not be confirmed; human review required");
  }

  const latest = validation && validation.offer;
  const approvedPrice = Number(context.approved_price);
  const maxApproved = approvedPrice * (1 + Number(context.tolerance_pct || 0) / 100);
  const priceIsWithinApproval = latest && String(latest.currency).toUpperCase() === String(context.approved_currency).toUpperCase() &&
    Number.isFinite(Number(latest.price)) && Number(latest.price) > 0 && Number(latest.price) <= maxApproved + 1e-9;
  if (!validation || !validation.valid || !priceIsWithinApproval) {
    await transition(bookingId, "failed", { actor: "prepayment-worker", reason: "offer expired, unavailable or outside the approved supplier-price ceiling after payment" });
    await updateCheckoutStatus(bookingId, "refund_pending");
    await syncTripItem(await Bookings.get(bookingId, context.agency_id));
    return { action: "failed_refund_required", reason: "OFFER_NO_LONGER_APPROVED" };
  }

  let result;
  try {
    result = await supplier.book(context.supplier_offer_ref, passengers, contact, {
      supplierSearchId: context.offer_payload && context.offer_payload.supplierSearchId,
      idempotencyKey: submissionKey, bookingId, agencyId: context.agency_id,
      expectedPrice: latest.price, expectedCurrency: latest.currency,
      travelerIds: [context.traveler_id], preparedPassengers: validation.preparedPassengers,
    });
    if (!result || !result.supplierBookingRef) {
      throw Object.assign(new Error("Supplier response did not contain a durable booking reference."), { code: "SUPPLIER_RESPONSE_AMBIGUOUS" });
    }
  } catch (err) {
    const outcome = classifyBookingOutcome(err);
    const to = outcome === "failed" ? "failed" : "reconciliation_required";
    const current = await Bookings.get(bookingId, context.agency_id);
    if (current && current.status === "pending") {
      await transition(bookingId, to, { actor: "prepayment-worker", reason: `supplier booking outcome is ${outcome} (${err.code || "UNKNOWN_ERROR"}); no raw supplier error persisted` });
    }
    await updateCheckoutStatus(bookingId, to === "failed" ? "refund_pending" : "reconciliation_required");
    const latestBooking = await Bookings.get(bookingId, context.agency_id);
    if (latestBooking) await syncTripItem(latestBooking);
    if (outcome === "failed") return { action: "failed_refund_required", reason: err.code || "SUPPLIER_REJECTED" };
    return { action: "attention_required", reason: err.code || "SUPPLIER_OUTCOME_AMBIGUOUS" };
  }

  // Persist the supplier's durable order id before ancillary audit work. If the DB write fails,
  // the outbox retries with the same Duffel idempotency key; it must not invent a second order.
  const updated = await (deps.recordAccepted || recordAccepted)(context, result.supplierBookingRef);
  try { await recordAudit(bookingId, context.supplier_code, { passengers, contact }, result.raw, result.status); }
  catch (auditError) { process.stderr.write(`[prepayment-worker] supplier audit write failed for booking ${bookingId}: ${auditError.message}\n`); }
  await syncTripItem(updated);
  return { action: "submitted", status: updated.status, supplierBookingRef: result.supplierBookingRef };
}

module.exports = { executePrepaidBooking, loadAndClaim, recordAccepted, setCheckoutStatus, SUBMISSION_PREFIX };
