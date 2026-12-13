const getDefaultDb = () => require("../db");
const { createWhatsAppIdentityService } = require("./whatsappIdentity");
const LEASE_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 8;
const RETRY_BASE_MS = 15_000;

function createWhatsAppMessageWorker({
  db = null,
  identityService = createWhatsAppIdentityService({ db }),
  conversationRouter,
  now = () => new Date(),
  leaseMs = LEASE_MS,
  maxAttempts = MAX_ATTEMPTS,
} = {}) {
  db = db || getDefaultDb();
  if (!conversationRouter) throw new Error("conversationRouter is required");

  async function claimBatch(limit = 25) {
    const { rows } = await db.query(
      `WITH candidates AS (
         SELECT id FROM channel_messages
          WHERE direction='inbound' AND route_dead_lettered_at IS NULL AND (
            (route_status IN ('pending','failed') AND route_available_at <= $1)
            OR (route_status='processing' AND route_started_at < $1 - ($2 || ' milliseconds')::interval)
          )
          ORDER BY created_at ASC LIMIT $3 FOR UPDATE SKIP LOCKED
       )
       UPDATE channel_messages m SET route_status='processing',route_attempts=m.route_attempts+1,route_started_at=$1
        FROM candidates c WHERE m.id=c.id RETURNING m.id`,
      [now(), leaseMs, Math.max(1, Math.min(100, Number(limit) || 25))]
    );
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const result = await db.query(
      `SELECT m.*,c.agency_id,c.owner_type,c.user_id,c.active_trip_id,c.channel_identity_id,c.ownership_version,
              i.wa_id,i.user_id AS identity_user_id,i.verification_status
         FROM channel_messages m JOIN channel_conversations c ON c.id=m.conversation_id
         LEFT JOIN channel_identities i ON i.id=c.channel_identity_id
        WHERE m.id = ANY($1::uuid[])`, [ids]
    );
    const byId = new Map(result.rows.map((r) => [r.id, r]));
    return ids.map((id) => byId.get(id)).filter(Boolean);
  }

  async function processMessage(row) {
    const text = String(row.body_text || "").trim();
    const upper = text.toUpperCase();
    if (row.wa_id && upper === "STOP") {
      await identityService.recordConsent({ agencyId: row.agency_id, waId: row.wa_id, consentType: "service_transactional", granted: false });
      await identityService.recordConsent({ agencyId: row.agency_id, waId: row.wa_id, consentType: "marketing", granted: false });
      return { handledBy: "system", action: "all_whatsapp_consents_withdrawn", aiInvoked: false };
    }
    if (row.wa_id && upper === "START") {
      await identityService.recordConsent({ agencyId: row.agency_id, waId: row.wa_id, consentType: "service_transactional", granted: true });
      return { handledBy: "system", action: "transactional_consent_granted", aiInvoked: false };
    }
    if (row.wa_id && upper === "MARKETING ON") {
      await identityService.recordConsent({ agencyId: row.agency_id, waId: row.wa_id, consentType: "marketing", granted: true });
      return { handledBy: "system", action: "marketing_consent_granted", aiInvoked: false };
    }
    if (row.wa_id && upper === "MARKETING OFF") {
      await identityService.recordConsent({ agencyId: row.agency_id, waId: row.wa_id, consentType: "marketing", granted: false });
      return { handledBy: "system", action: "marketing_consent_withdrawn", aiInvoked: false };
    }
    const payload = row.payload_json && typeof row.payload_json === "object" ? row.payload_json : {};
    if (row.wa_id && payload.command === "link") {
      const result = await identityService.linkIdentityHash({ agencyId: row.agency_id, waId: row.wa_id, digest: payload.linkCodeHash });
      return { handledBy: "system", action: "account_link_attempt", linked: result.linked, reason: result.reason || null, aiInvoked: false };
    }
    const route = await conversationRouter.routeInboundMessage({
      agencyId: row.agency_id,
      conversation: {
        id: row.conversation_id,
        owner_type: row.owner_type,
        user_id: row.user_id,
        active_trip_id: row.active_trip_id,
        channel_identity_id: row.channel_identity_id,
        ownership_version: row.ownership_version,
      },
      identity: { user_id: row.identity_user_id || null, verification_status: row.verification_status || "unverified" },
      message: { id: row.id, type: row.message_type, bodyText: text, createdAt: row.created_at },
    });
    return route;
  }

  async function markProcessed(id) {
    await db.query(`UPDATE channel_messages SET route_status='processed',route_started_at=NULL WHERE id=$1`, [id]);
  }

  async function markDeferred(id) {
    await db.query(`UPDATE channel_messages SET route_status='pending',route_started_at=NULL,route_available_at=$2 WHERE id=$1`, [id, new Date(now().getTime() + 5 * 60 * 1000)]);
  }

  async function markFailed(row, error) {
    const attempts = Number(row.route_attempts || 1);
    const terminal = attempts >= maxAttempts;
    const delay = Math.min(60 * 60 * 1000, RETRY_BASE_MS * (2 ** Math.max(0, attempts - 1)));
    await db.query(
      `UPDATE channel_messages SET route_status='failed',route_started_at=NULL,
         route_available_at=$2,route_dead_lettered_at=CASE WHEN $3 THEN $4 ELSE NULL END
        WHERE id=$1`, [row.id, new Date(now().getTime() + delay), terminal, now()]
    );
    // Error detail is intentionally not copied into the customer-visible transcript.
    if (error) process.stderr.write(`[whatsapp-message-worker] message ${row.id} routing failed: ${String(error.message || "unknown").slice(0, 180)}\n`);
  }

  async function processBatch(limit = 25) {
    const rows = await claimBatch(limit);
    const results = [];
    for (const row of rows) {
      try {
        const route = await processMessage(row);
        if (route && route.deferred) {
          await markDeferred(row.id);
          results.push({ id: row.id, processed: false, deferred: true, reason: route.reason });
        } else {
          await markProcessed(row.id);
          results.push({ id: row.id, processed: true, handledBy: route && route.handledBy || "system", aiInvoked: Boolean(route && route.aiInvoked) });
        }
      } catch (error) {
        await markFailed(row, error);
        results.push({ id: row.id, processed: false });
      }
    }
    return { claimed: rows.length, processed: results.filter((r) => r.processed).length, deferred: results.filter((r) => r.deferred).length, failed: results.filter((r) => !r.processed && !r.deferred).length, results };
  }

  return { claimBatch, processMessage, processBatch };
}

module.exports = { createWhatsAppMessageWorker, LEASE_MS, MAX_ATTEMPTS };
