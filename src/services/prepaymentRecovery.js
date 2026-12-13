// Paystack verify-by-reference recovery and unpaid checkout expiry.
// No client redirect is trusted; only the server-side Paystack verify endpoint can release a checkout.
function getDb() { return require("../db"); }
const { toMinor } = require("../domain/money");
const { outboxEventFor } = require("../domain/outbox");
const { assertValidTransition } = require("../domain/bookingStateMachine");

async function findCandidates({ limit = 50, staleMinutes = 2 } = {}) {
  const { rows } = await getDb().query(
    `SELECT pc.id AS checkout_id, pc.booking_id, pc.payment_id, pc.payment_due_at, pc.status AS checkout_status,
            p.agency_id, p.order_id, p.provider, p.provider_ref, p.status AS payment_status,
            p.amount, p.currency, b.status AS booking_status
       FROM prepayment_checkouts pc
       JOIN payments p ON p.id=pc.payment_id
       JOIN bookings b ON b.id=pc.booking_id
      WHERE pc.status IN ('initializing','pending') AND p.status='pending'
        AND (pc.payment_due_at <= now() OR pc.updated_at <= now() - make_interval(mins => $2::int))
      ORDER BY pc.payment_due_at ASC LIMIT $1`, [limit, staleMinutes]);
  return rows;
}

async function markAttention(candidate, reason) {
  const result = await getDb().withTransaction(async (tx) => {
    const { rows } = await tx.query(
      `SELECT b.id, b.agency_id, b.status, pc.id AS checkout_id, pc.trip_id, p.status AS payment_status, p.provider_ref
         FROM payments p
         JOIN prepayment_checkouts pc ON pc.payment_id=p.id
         JOIN bookings b ON b.id=pc.booking_id
        WHERE b.id=$1 AND p.id=$2 FOR UPDATE OF p, b, pc`, [candidate.booking_id, candidate.payment_id]);
    const row = rows[0];
    if (!row) return { action: "missing" };
    if (row.payment_status !== "pending") return { action: "already_changed" };
    if ((candidate.provider_ref && row.provider_ref !== candidate.provider_ref) || (!candidate.provider_ref && row.provider_ref)) return { action: "already_changed" };
    if (["failed", "cancelled", "refund_pending", "refunded", "refund_failed", "confirmed"].includes(row.status)) return { action: "already_resolved" };
    if (row.status !== "reconciliation_required") {
      assertValidTransition(row.status, "reconciliation_required");
      await tx.query(`UPDATE bookings SET status='reconciliation_required', updated_at=now() WHERE id=$1`, [row.id]);
      await tx.query(
        `INSERT INTO booking_state_transitions (booking_id, from_status, to_status, actor, reason)
         VALUES ($1,$2,'reconciliation_required','prepayment-recovery',$3)`,
        [row.id, row.status, reason]);
      const event = outboxEventFor(row.id, row.status, "reconciliation_required");
      await tx.query(
        `INSERT INTO booking_outbox (booking_id, agency_id, event_type, payload, dedupe_key)
         VALUES ($1,$2,$3,$4,$5) ON CONFLICT (dedupe_key) DO NOTHING`,
        [row.id, row.agency_id, event.eventType, { reason, type: "flight", supplier: "duffel" }, event.dedupeKey]);
    }
    await tx.query(`UPDATE prepayment_checkouts SET status='reconciliation_required', updated_at=now() WHERE id=$1`, [row.checkout_id]);
    await tx.query(`UPDATE agent_trip_items SET status='reconciliation_required', updated_at=now() WHERE booking_id=$1`, [row.id]);
    return { action: "attention_required", agencyId: row.agency_id, tripId: row.trip_id };
  });
  if (result.tripId) await require("./tripSync").syncTripStatus(result.agencyId, result.tripId);
  return result;
}

async function expireUnpaid(candidate, { verificationSource = "verify_api" } = {}) {
  return getDb().withTransaction(async (tx) => {
    const { rows } = await tx.query(
      `SELECT b.id AS booking_id, b.agency_id, b.status AS booking_status,
              pc.id AS checkout_id, pc.approval_id, pc.trip_item_id, pc.order_id, pc.trip_id,
              pc.status AS checkout_status,
              p.id AS payment_id, p.status AS payment_status, p.provider_ref
         FROM payments p
         JOIN prepayment_checkouts pc ON pc.payment_id=p.id
         JOIN bookings b ON b.id=pc.booking_id
        WHERE pc.id=$1 FOR UPDATE OF p, pc, b`, [candidate.checkout_id]);
    const c = rows[0];
    if (!c || c.payment_status !== "pending" || !["initializing", "pending"].includes(c.checkout_status)) return { action: "already_changed" };
    if (verificationSource === "initialization_expired" && c.provider_ref) return { action: "already_changed" };
    if (verificationSource === "verify_api" && candidate.provider_ref && c.provider_ref !== candidate.provider_ref) return { action: "already_changed" };
    if (c.booking_status !== "created") {
      return { action: "requires_attention" };
    }
    assertValidTransition("created", "failed");
    await tx.query(
      `UPDATE payments SET status='failed', provider_verified_at=now(), provider_verification_source=$2 WHERE id=$1 AND status='pending'`,
      [c.payment_id, verificationSource]);
    await tx.query(`UPDATE orders SET status='cancelled' WHERE id=$1 AND status='open'`, [c.order_id]);
    await tx.query(`UPDATE bookings SET status='failed', updated_at=now() WHERE id=$1`, [c.booking_id]);
    await tx.query(
      `INSERT INTO booking_state_transitions (booking_id, from_status, to_status, actor, reason)
       VALUES ($1,'created','failed','prepayment-recovery','Paystack payment was not completed before checkout expiry')`, [c.booking_id]);
    const event = outboxEventFor(c.booking_id, "created", "failed");
    await tx.query(
      `INSERT INTO booking_outbox (booking_id, agency_id, event_type, payload, dedupe_key)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT (dedupe_key) DO NOTHING`,
      [c.booking_id, c.agency_id, event.eventType, { reason: "UNPAID_CHECKOUT_EXPIRED", type: "flight", supplier: "duffel" }, event.dedupeKey]);
    await tx.query(`UPDATE prepayment_checkouts SET status='expired', updated_at=now() WHERE id=$1`, [c.checkout_id]);
    await tx.query(`UPDATE agent_trip_approvals SET status='unpaid_expired' WHERE id=$1 AND status='payment_pending'`, [c.approval_id]);
    await tx.query(`UPDATE agent_trip_items SET status='selected', booking_id=NULL, updated_at=now() WHERE id=$1 AND status='awaiting_payment'`, [c.trip_item_id]);
    return { action: "expired", agencyId: c.agency_id, tripId: c.trip_id };
  }).then(async (result) => {
    if (result.tripId) await require("./tripSync").syncTripStatus(result.agencyId, result.tripId);
    return result;
  });
}

async function recoverOne(candidate, { provider, Payments, now = () => new Date(), markAttentionFn = markAttention, expireUnpaidFn = expireUnpaid }) {
  const due = new Date(candidate.payment_due_at).getTime() <= now().getTime();
  const expireSafely = async (source) => {
    const result = await expireUnpaidFn(candidate, { verificationSource: source });
    if (result.action === "requires_attention") return markAttentionFn(candidate, "The booking was no longer in the untouched reservation state at payment expiry");
    return result;
  };
  if (!candidate.provider_ref) {
    if (!due) return { action: "waiting_for_initialization" };
    // A process can crash after Paystack accepted initialization but before TAPI persisted the reference.
    // Without a reference we cannot prove that no charge exists, so never release this reservation automatically.
    return markAttentionFn(candidate, "Paystack initialization has no persisted transaction reference after the checkout deadline; verify manually before releasing the reservation");
  }
  let verified;
  try { verified = await provider.verifyTransaction(candidate.provider_ref); }
  catch (err) {
    if (due) return markAttentionFn(candidate, "Paystack transaction could not be verified after the checkout deadline; payment outcome is unknown");
    return { action: "verification_retry", errorCode: err.code || "VERIFY_UNAVAILABLE" };
  }
  if (!verified || verified.providerRef !== candidate.provider_ref) {
    return markAttentionFn(candidate, "Paystack verification returned an unexpected transaction reference");
  }
  if (verified.status === "success") {
    const expectedMinor = toMinor(candidate.amount, "NGN");
    if (candidate.currency !== "NGN" || Number(verified.amountMinor) !== expectedMinor || verified.currency !== "NGN") {
      return markAttentionFn(candidate, `Paystack reports success but the transaction does not match the approved checkout (expected NGN ${expectedMinor} minor units; received ${Number(verified.amountMinor)} ${String(verified.currency || "unknown")})`);
    }
    await Payments.markCapturedAndOrderPaid(candidate.payment_id, candidate.order_id,
      `verify-api:${verified.transactionId || candidate.provider_ref}`, { verificationSource: "verify_api" });
    return { action: "captured_and_queued" };
  }
  if (["failed", "abandoned"].includes(String(verified.status || "").toLowerCase())) {
    return expireSafely("verify_api");
  }
  if (due) return markAttentionFn(candidate, `Paystack transaction remains '${String(verified.status || "unknown")}' after the checkout deadline`);
  return { action: "still_pending" };
}

module.exports = { findCandidates, markAttention, expireUnpaid, recoverOne };
