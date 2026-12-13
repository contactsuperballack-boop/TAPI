// Erasure on request ("delete my data"). Personal details are anonymised or removed; records the law requires us to
// keep (orders, payments, refunds, ledgers, the audit trail) stay, but no longer point at a named person.
// Everything runs in ONE transaction scoped to the agency, and writes an audit event that contains no personal data.
// `db.withTransaction(fn)` gives fn a client with query(text, params).
const { ApiError } = require("../domain/errors");

function createDataSubjectService({ db }) {
  return {
    async eraseTraveller({ agencyId, travelerId, requestedBy, reason = "data_subject_request" }) {
      return db.withTransaction(async (q) => {
        const found = (await q.query(
          `SELECT t.customer_id, m.user_id FROM travelers t LEFT JOIN memberships m ON m.traveler_id = t.id AND m.agency_id = t.agency_id
            WHERE t.id = $1 AND t.agency_id = $2 FOR UPDATE OF t`, [travelerId, agencyId])).rows[0];
        if (!found) throw new ApiError("NOT_FOUND", 404, "Traveller not found", "Traveller not found");
        const userId = found.user_id || null; const customerId = found.customer_id || null;

        await q.query(`UPDATE travelers SET first_name='Deleted', last_name='Traveller', date_of_birth=NULL, nationality=NULL,
                         passport_number_enc=NULL, passport_number=NULL, passport_last4=NULL, passport_country=NULL, passport_expiry=NULL
                       WHERE id=$1 AND agency_id=$2`, [travelerId, agencyId]);
        if (customerId) await q.query(`UPDATE customers SET full_name='Deleted traveller', email=NULL, phone=NULL WHERE id=$1 AND agency_id=$2`, [customerId, agencyId]);
        // personal free text in the trip chat; booking facts (items, prices, approvals) stay
        await q.query(`UPDATE agent_trip_messages SET content='[removed]', tool_trace=NULL
                        WHERE agency_id=$2 AND trip_id IN (SELECT id FROM agent_trips WHERE traveler_id=$1 AND agency_id=$2)`, [travelerId, agencyId]);

        if (userId) {
          await q.query(`UPDATE users SET status='disabled', email='deleted-'||id::text||'@invalid.tapi', full_name='Deleted user', password_hash=NULL, updated_at=now() WHERE id=$1`, [userId]);
          await q.query(`UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL`, [userId]);
          await q.query(`DELETE FROM user_tokens WHERE user_id=$1`, [userId]);
          await q.query(`UPDATE memberships SET status='disabled' WHERE user_id=$1 AND agency_id=$2`, [userId, agencyId]);
          await q.query(`DELETE FROM letsfg_connections WHERE user_id=$1 AND agency_id=$2`, [userId, agencyId]);
          // WhatsApp conversations must keep a channel identity row (database rule), so detach and scramble it instead of deleting it.
          await q.query(`UPDATE channel_identities SET wa_id='deleted:'||id::text, user_id=NULL, updated_at=now() WHERE user_id=$1 AND agency_id=$2`, [userId, agencyId]);
          await q.query(`UPDATE channel_messages SET body_text=NULL, payload_json='{}'::jsonb, redacted_for_llm=TRUE
                          WHERE conversation_id IN (SELECT id FROM channel_conversations WHERE user_id=$1 AND agency_id=$2)`, [userId, agencyId]);
        }
        await q.query(`INSERT INTO audit_events (agency_id, actor, action, resource_type, resource_id, metadata) VALUES ($1,$2,'traveller.erased','traveler',$3,$4::jsonb)`,
          [agencyId, requestedBy || "system", String(travelerId), JSON.stringify({ reason, hadAccount: !!userId })]);
        return { erased: true, accountClosed: !!userId, keptForLaw: ["orders", "payments", "refunds", "ledgers", "audit trail"] };
      });
    },
  };
}
module.exports = { createDataSubjectService };
