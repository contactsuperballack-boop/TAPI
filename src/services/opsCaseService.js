// The operations queue's behaviour. Dependencies injected ({ OpsCases, Bookings }) so every rule is unit-testable.
//   * cases open from the outbox and close themselves when the system resolves the booking;
//   * a person resolves a booking case with a recorded reason, and the resolution (confirmed / failed / cancelled) is
//     applied to the booking through the SAME state machine and guards as everything else (confirmation needs a reference);
//   * resolving never edits the money ledger: payment cases are resolved with a note, and the real money movement is
//     recorded where it happened (provider, finance).
const { Errors, ApiError } = require("../domain/errors");
const D = require("../domain/opsCase");

const CASE_ERRORS = {
  FORBIDDEN: () => Errors.Forbidden("Not allowed"),
  ALREADY_RESOLVED: () => new ApiError("ALREADY_RESOLVED", 409, "Already resolved", "This case has already been resolved."),
  ALREADY_YOURS: () => new ApiError("ALREADY_YOURS", 409, "Already yours", "You have already claimed this case."),
  CLAIMED_BY_SOMEONE_ELSE: () => new ApiError("CLAIMED_BY_SOMEONE_ELSE", 403, "Claimed by someone else", "Another person is working on this case."),
  NOT_CLAIMED: () => new ApiError("NOT_CLAIMED", 409, "Not claimed", "Claim this case first."),
};
const refuse = (v) => { throw (CASE_ERRORS[v.reason] || CASE_ERRORS.FORBIDDEN)(); };

/** Outbox: a booking needs a human decision. Idempotent (one live case per booking). */
async function openForUnresolvedBooking({ row, Bookings, OpsCases, now = new Date() }) {
  const booking = await Bookings.get(row.booking_id, row.agency_id);
  const type = (booking && booking.type) || (row.payload && row.payload.type) || "booking";
  const reason = row.payload && row.payload.reason;
  return OpsCases.openOrGet({
    agencyId: row.agency_id, kind: "booking_unresolved", priority: D.KINDS.booking_unresolved.priority,
    title: `${type[0].toUpperCase()}${type.slice(1)} booking needs a human decision`,
    detail: { reason: reason || null, supplier: (row.payload && row.payload.supplier) || null, bookingType: type, submissionKey: (booking && booking.submission_key) || null },
    bookingId: row.booking_id, dedupeKey: D.bookingDedupeKey(row.booking_id), dueAt: D.dueAt("booking_unresolved", now),
  });
}

/** Outbox: the booking reached a state the system resolved. Close its open case. */
async function closeForResolvedBooking({ row, OpsCases }) {
  const to = (row.payload && row.payload.to) || row.event_type.replace("booking.", "");
  return OpsCases.autoResolveByBooking(row.booking_id, { note: `The booking became '${to}' without manual action.` });
}

/** Settlement escalation -> a payment case. One live case per payment+code. */
async function openForSettlementEscalation({ payment, orderId, code, detail, OpsCases, now = new Date() }) {
  const kind = D.kindForSettlementCode(code);
  return OpsCases.openOrGet({
    agencyId: payment.agency_id, kind, priority: D.KINDS[kind].priority,
    title: kind === "authorization_expiring" ? "Card hold about to lapse with unresolved bookings" : "A payment needs a person",
    detail: { code, detail: String(detail || "").slice(0, 500), orderId },
    paymentId: payment.id, orderId, dedupeKey: D.paymentDedupeKey(payment.id, kind, code), dueAt: D.dueAt(kind, now),
  });
}

async function claim({ c, principal, OpsCases }) {
  const v = D.canClaim(principal, c); if (!v.ok) refuse(v);
  const won = await OpsCases.claim(c.id, c.agency_id, { ownerKey: D.ownerKey(principal), ownerName: principal.fullName || principal.email || null });
  if (!won) throw CASE_ERRORS.CLAIMED_BY_SOMEONE_ELSE(); // lost the race
  return won;
}

async function release({ c, principal, OpsCases }) {
  const v = D.canRelease(principal, c); if (!v.ok) refuse(v);
  const r = await OpsCases.release(c.id, c.agency_id, D.ownerKey(principal));
  if (!r) throw CASE_ERRORS.NOT_CLAIMED();
  return r;
}

/**
 * Resolve a claimed case. For booking cases the chosen resolution is applied to the booking first (idempotently: a
 * booking already in the target state is accepted), then the case is closed.
 */
async function resolve({ c, principal, body, Bookings, OpsCases }) {
  const v = D.canResolve(principal, c); if (!v.ok) refuse(v);
  const r = D.validateResolution(c.kind, body);
  if (!r.ok) throw new ApiError("VALIDATION_ERROR", 400, "Invalid request", r.error);
  const actor = D.ownerKey(principal);

  if (r.spec.booking) {
    const booking = await Bookings.get(c.booking_id, c.agency_id);
    if (!booking) throw Errors.NotFound("Booking");
    if (booking.status !== r.spec.booking) {
      if (booking.status !== "reconciliation_required") {
        throw new ApiError("CASE_STALE", 409, "The booking has changed", `The booking is now '${booking.status}', not waiting for a decision. Reload the case; it will close by itself.`);
      }
      await Bookings.transition(c.booking_id, r.spec.booking, {
        supplierReference: r.reference || undefined, actor: `ops:${actor}`, reason: `Resolved by a person (${r.resolution}): ${r.note}`.slice(0, 500),
      });
    }
  }
  const done = await OpsCases.resolve(c.id, c.agency_id, { actor, resolution: r.resolution, note: r.note, reference: r.reference });
  if (!done) throw CASE_ERRORS.ALREADY_RESOLVED();
  return done;
}

module.exports = { openForUnresolvedBooking, closeForResolvedBooking, openForSettlementEscalation, claim, release, resolve };
