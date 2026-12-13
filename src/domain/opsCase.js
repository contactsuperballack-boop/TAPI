// Operations-queue rules (pure). What a case is, how urgent, what the operator should check, what resolutions are
// allowed and what each one does to the booking. The service applies the booking effect; this module only decides.

const HOUR = 3600_000;

const KINDS = {
  booking_unresolved: {
    priority: "high", slaHours: 4,
    resolutions: {
      confirmed_at_supplier: { label: "It IS booked at the supplier", needsReference: true, booking: "confirmed" },
      not_booked_at_supplier: { label: "It is NOT booked at the supplier", booking: "failed" },
      cancelled_at_supplier: { label: "It was booked, then cancelled", booking: "cancelled" },
    },
  },
  payment_attention: {
    priority: "high", slaHours: 24,
    resolutions: {
      handled_at_provider: { label: "Handled in the payment provider" }, refunded_manually: { label: "Refunded manually" },
      captured_manually: { label: "Captured manually" }, voided_manually: { label: "Authorisation released manually" },
      no_action_needed: { label: "No action needed" },
    },
  },
  authorization_expiring: {
    priority: "urgent", slaHours: 8,
    resolutions: {
      handled_at_provider: { label: "Handled in the payment provider" }, captured_manually: { label: "Captured manually" },
      voided_manually: { label: "Authorisation released manually" }, no_action_needed: { label: "No action needed" },
    },
  },
};

const dueAt = (kind, now = new Date()) => new Date(now.getTime() + KINDS[kind].slaHours * HOUR);
const isOverdue = (c, now = new Date()) => c.status !== "resolved" && new Date(c.due_at || c.dueAt).getTime() < now.getTime();

const bookingDedupeKey = (bookingId) => `booking:${bookingId}:unresolved`;
const paymentDedupeKey = (paymentId, kind, code) => `payment:${paymentId}:${kind}:${code}`;
const kindForSettlementCode = (code) => (code === "AUTHORIZATION_EXPIRING" ? "authorization_expiring" : "payment_attention");

/** What the operator should do next. Plain text, no secrets. */
function guidanceFor(c) {
  if (c.kind === "booking_unresolved") {
    const key = c.submissionKey ? ` Reference to search for at the supplier: ${c.submissionKey}.` : "";
    const type = c.bookingType || "booking";
    return [
      `The system could not tell whether this ${type} exists at the supplier, so it will NOT retry or confirm it by itself.`,
      `1. Check the supplier (dashboard or support) for this booking.${key}`,
      "2. If it exists: resolve as \"booked\" and enter the supplier's confirmation reference (PNR or booking number).",
      "3. If it does not exist: resolve as \"not booked\". The traveller can then try again.",
      "4. If it was booked and cancelled: resolve as \"cancelled\".",
      "Never rebook before you know the answer: a duplicate ticket costs more than a delay.",
    ];
  }
  if (c.kind === "authorization_expiring") {
    return ["The customer's card hold will lapse soon while bookings are still unresolved.", "Resolve the bookings first (see their cases), then capture or release the hold in the payment provider.", "Record what you did and why."];
  }
  return ["A payment step needs a person: " + (c.detail && c.detail.code ? `${c.detail.code}. ` : "") + (c.detail && c.detail.detail ? String(c.detail.detail).slice(0, 300) : ""),
    "Check the payment in the provider's dashboard and the ledger, fix or refund as needed, and record what you did.",
    "The ledger is not edited by hand: any manual money movement must also be recorded with finance."];
}

/** @returns {{ok:true, resolution:string, spec:object, note:string, reference:string|null}|{ok:false, error:string}} */
function validateResolution(kind, body = {}) {
  const k = KINDS[kind];
  if (!k) return { ok: false, error: "Unknown case type." };
  const spec = k.resolutions[body.resolution];
  if (!spec) return { ok: false, error: `resolution must be one of: ${Object.keys(k.resolutions).join(", ")}` };
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if (note.length < 5 || note.length > 1000) return { ok: false, error: "A note of 5 to 1000 characters is required: say what you checked and what you found." };
  let reference = null;
  if (spec.needsReference) {
    reference = typeof body.reference === "string" ? body.reference.trim() : "";
    if (reference.length < 3 || reference.length > 64 || /\s/.test(reference)) return { ok: false, error: "reference is required: the supplier's confirmation reference (PNR or booking number), 3 to 64 characters, no spaces." };
  }
  return { ok: true, resolution: body.resolution, spec, note, reference };
}

const isStaffPrincipal = (p) => !!p && (p.role === "admin" || p.role === "agent");
const ownerKey = (p) => p.userId || p.actor;

function canClaim(principal, c) {
  if (!isStaffPrincipal(principal) || !c) return { ok: false, reason: "FORBIDDEN" };
  if (c.status === "resolved") return { ok: false, reason: "ALREADY_RESOLVED" };
  if (c.status === "claimed") return { ok: false, reason: c.owner_key === ownerKey(principal) ? "ALREADY_YOURS" : "CLAIMED_BY_SOMEONE_ELSE" };
  return { ok: true };
}
function canResolve(principal, c) {
  if (!isStaffPrincipal(principal) || !c) return { ok: false, reason: "FORBIDDEN" };
  if (c.status === "resolved") return { ok: false, reason: "ALREADY_RESOLVED" };
  if (c.status !== "claimed") return { ok: false, reason: "NOT_CLAIMED" };
  if (c.owner_key !== ownerKey(principal)) return { ok: false, reason: "CLAIMED_BY_SOMEONE_ELSE" };
  return { ok: true };
}
// The owner can release their own case; an admin can release anyone's (a colleague is away).
function canRelease(principal, c) {
  if (!isStaffPrincipal(principal) || !c) return { ok: false, reason: "FORBIDDEN" };
  if (c.status !== "claimed") return { ok: false, reason: "NOT_CLAIMED" };
  if (c.owner_key === ownerKey(principal) || principal.role === "admin") return { ok: true };
  return { ok: false, reason: "CLAIMED_BY_SOMEONE_ELSE" };
}

const PRIORITY_RANK = { urgent: 0, high: 1, normal: 2 };

module.exports = { KINDS, dueAt, isOverdue, bookingDedupeKey, paymentDedupeKey, kindForSettlementCode, guidanceFor, validateResolution, canClaim, canResolve, canRelease, ownerKey, PRIORITY_RANK };
