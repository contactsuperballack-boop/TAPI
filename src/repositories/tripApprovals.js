const db = require("../db");

const TripApprovals = {
  async create(a) {
    const insert = async (query) => {
      const { rows } = await query(
        `INSERT INTO agent_trip_approvals (agency_id, trip_id, trip_item_id, offer_id, approved_price, currency, tolerance_pct, expires_at, approved_by_user_id, approved_by_role, consent_attested, fx_quote_id, approved_customer_total_minor, approved_customer_currency, approved_markup_bps, approved_service_fee_minor)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
        [a.agencyId, a.tripId, a.tripItemId, a.offerId, a.approvedPrice, a.currency, a.tolerancePct, a.expiresAt, a.approvedByUserId || null, a.approvedByRole || null, !!a.consentAttested, a.fxQuoteId || null, a.approvedCustomerTotalMinor ?? null, a.approvedCustomerCurrency || null, a.approvedMarkupBps ?? 0, a.approvedServiceFeeMinor ?? 0]
      );
      return rows[0];
    };
    if (!a.fxQuoteId) return insert((sql, params) => db.query(sql, params));
    // Consume the exact quote and create the approval in one transaction:
    // a failed approval insert must not burn the traveller's FX quote.
    return db.withTransaction(async (tx) => {
      const { rows } = await tx.query(
        `UPDATE fx_quotes SET consumed_at=now(), consumed_by=$3
          WHERE id=$1 AND agency_id=$2 AND consumed_at IS NULL AND expires_at>now() RETURNING id`,
        [a.fxQuoteId, a.agencyId, `trip-approval:${a.tripItemId}`]
      );
      if (!rows[0]) {
        const err = new Error("FX quote expired or was already consumed");
        err.code = "FX_QUOTE_UNAVAILABLE";
        throw err;
      }
      return insert((sql, params) => tx.query(sql, params));
    });
  },
  async get(id, agencyId) {
    const { rows } = await db.query(`SELECT * FROM agent_trip_approvals WHERE id=$1 AND agency_id=$2`, [id, agencyId]);
    return rows[0] || null;
  },
  async getActiveForItem(tripItemId, agencyId) {
    const { rows } = await db.query(`SELECT * FROM agent_trip_approvals WHERE trip_item_id=$1 AND agency_id=$2 AND status='active' AND expires_at>now() LIMIT 1`, [tripItemId, agencyId]);
    return rows[0] || null;
  },
  // Atomic single-use: only one caller can flip active -> consumed, and only
  // while unexpired. Returns the row, or null if someone else got there first.
  async consume(id, agencyId) {
    const { rows } = await db.query(
      `UPDATE agent_trip_approvals SET status='consumed', consumed_at=now()
        WHERE id=$1 AND agency_id=$2 AND status='active' AND expires_at > now()
        RETURNING *`,
      [id, agencyId]
    );
    return rows[0] || null;
  },
  async attachBooking(id, agencyId, bookingId) {
    await db.query(`UPDATE agent_trip_approvals SET consumed_booking_id=$3 WHERE id=$1 AND agency_id=$2`, [id, agencyId, bookingId]);
  },
  // Flip lapsed approvals out of 'active' so the one-live-approval-per-item index doesn't block a fresh one.
  async expireStale(tripItemId, agencyId) {
    await db.query(`UPDATE agent_trip_approvals SET status='expired' WHERE trip_item_id=$1 AND agency_id=$2 AND status='active' AND expires_at <= now()`, [tripItemId, agencyId]);
  },
  async revoke(id, agencyId) {
    await db.query(`UPDATE agent_trip_approvals SET status='revoked' WHERE id=$1 AND agency_id=$2 AND status='active'`, [id, agencyId]);
  },
};

module.exports = { TripApprovals };
