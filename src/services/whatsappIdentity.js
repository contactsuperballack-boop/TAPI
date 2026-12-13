const crypto = require("crypto");
const getDefaultDb = () => require("../db");

const LINK_TTL_MS = 10 * 60 * 1000;
const MAX_LINK_ATTEMPTS = 5;
const LOCK_MS = 15 * 60 * 1000;

function createWhatsAppIdentityService({ db = null, now = () => new Date(), pepper = process.env.WHATSAPP_LINK_CODE_PEPPER, randomCode = () => String(crypto.randomInt(1_000_000_000, 10_000_000_000)) } = {}) {
  db = db || getDefaultDb();
  function codeHash(code) {
    if (!pepper || String(pepper).length < 32) throw Object.assign(new Error("WhatsApp link-code pepper must be configured (32+ characters)."), { code: "WHATSAPP_LINK_SECRET_MISSING" });
    return crypto.createHmac("sha256", pepper).update(String(code)).digest("hex");
  }

  async function createLinkChallenge({ agencyId, userId }) {
    if (!agencyId || !userId) throw new Error("agencyId and userId are required");
    const code = randomCode();
    const digest = codeHash(code); // fail closed before changing existing challenges
    const expiresAt = new Date(now().getTime() + LINK_TTL_MS);
    await db.withTransaction(async (q) => {
      await q.query("SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))", [agencyId, userId]);
      await q.query(
        `UPDATE whatsapp_link_challenges SET consumed_at=now()
          WHERE agency_id=$1 AND user_id=$2 AND consumed_at IS NULL`, [agencyId, userId]
      );
      await q.query(
        `INSERT INTO whatsapp_link_challenges (agency_id,user_id,code_hash,expires_at) VALUES ($1,$2,$3,$4)`,
        [agencyId, userId, digest, expiresAt]
      );
    });
    return { code, expiresAt, instructions: "Send LINK followed by this code from the WhatsApp number you want to connect. Never share the code with anyone." };
  }

  async function linkIdentityHash({ agencyId, waId, digest }) {
    const wa = String(waId || "");
    if (!/^[a-f0-9]{64}$/i.test(String(digest || ""))) return { linked: false, reason: "invalid_code" };
    if (!/^\d{8,15}$/.test(wa)) return { linked: false, reason: "invalid_identity" };
    return db.withTransaction(async (q) => {
      const identity = (await q.query(
        `INSERT INTO channel_identities (agency_id,wa_id,phone_e164,verification_status)
         VALUES ($1,$2,$3,'unverified')
         ON CONFLICT (agency_id,wa_id) DO UPDATE SET phone_e164=EXCLUDED.phone_e164,updated_at=now()
         RETURNING id,user_id,verification_status,link_failed_attempts,link_locked_until`, [agencyId, wa, `+${wa}`]
      )).rows[0];
      if (identity.link_locked_until && new Date(identity.link_locked_until) > now()) return { linked: false, reason: "temporarily_locked" };
      const challenge = (await q.query(
        `SELECT id,user_id FROM whatsapp_link_challenges
          WHERE agency_id=$1 AND code_hash=$2 AND consumed_at IS NULL AND expires_at > $3
          FOR UPDATE`, [agencyId, digest, now()]
      )).rows[0];
      if (!challenge) {
        const failures = Number(identity.link_failed_attempts || 0) + 1;
        await q.query(
          `UPDATE channel_identities SET link_failed_attempts=$2,
             link_locked_until=CASE WHEN $2 >= $3 THEN $4 ELSE link_locked_until END, updated_at=now() WHERE id=$1`,
          [identity.id, failures, MAX_LINK_ATTEMPTS, new Date(now().getTime() + LOCK_MS)]
        );
        return { linked: false, reason: "invalid_or_expired_code" };
      }
      if (identity.user_id && identity.user_id !== challenge.user_id) return { linked: false, reason: "identity_already_linked" };
      await q.query(`UPDATE whatsapp_link_challenges SET consumed_at=$2 WHERE id=$1`, [challenge.id, now()]);
      await q.query(
        `UPDATE channel_identities SET user_id=$2,verification_status='verified',step_up_verified_at=NULL,
           link_failed_attempts=0,link_locked_until=NULL,updated_at=now() WHERE id=$1`, [identity.id, challenge.user_id]
      );
      await q.query(`UPDATE channel_conversations SET user_id=$2,updated_at=now() WHERE channel_identity_id=$1`, [identity.id, challenge.user_id]);
      await q.query(
        `UPDATE support_tickets SET user_id=$2 WHERE conversation_id IN
          (SELECT id FROM channel_conversations WHERE channel_identity_id=$1) AND user_id IS NULL`, [identity.id, challenge.user_id]
      );
      // Linking proves control of the WhatsApp endpoint, not consent to marketing or transactional campaigns.
      return { linked: true, userId: challenge.user_id, channelIdentityId: identity.id };
    });
  }

  async function linkIdentity({ agencyId, waId, code }) {
    if (!/^\d{10}$/.test(String(code || ""))) return { linked: false, reason: "invalid_code" };
    return linkIdentityHash({ agencyId, waId, digest: codeHash(code) });
  }

  async function recordConsent({ agencyId, waId, consentType, granted, source = "whatsapp_keyword" }) {
    if (!["service_transactional", "marketing"].includes(consentType) || typeof granted !== "boolean") throw new Error("Invalid consent update");
    const { rows } = await db.query(
      `INSERT INTO communication_consents (channel_identity_id,channel,consent_type,granted,source)
       SELECT id,'whatsapp',$3,$4,$5 FROM channel_identities WHERE agency_id=$1 AND wa_id=$2
       ON CONFLICT (channel_identity_id,channel,consent_type) WHERE channel_identity_id IS NOT NULL
       DO UPDATE SET granted=EXCLUDED.granted,source=EXCLUDED.source,updated_at=now()
       RETURNING id,granted,consent_type`, [agencyId, waId, consentType, granted, source]
    );
    return rows[0] || null;
  }

  function canAccessPrivateData(identity, maxAgeMs = 10 * 60 * 1000) {
    if (!identity || !identity.user_id || identity.verification_status !== "verified" || !identity.step_up_verified_at) return false;
    const verifiedAt = new Date(identity.step_up_verified_at).getTime();
    return Number.isFinite(verifiedAt) && verifiedAt <= now().getTime() && now().getTime() - verifiedAt <= maxAgeMs;
  }

  async function getConsent({ agencyId, waId, consentType }) {
    const { rows } = await db.query(
      `SELECT cc.granted FROM communication_consents cc
       JOIN channel_identities ci ON ci.id=cc.channel_identity_id
       WHERE ci.agency_id=$1 AND ci.wa_id=$2 AND cc.channel='whatsapp' AND cc.consent_type=$3`,
      [agencyId, waId, consentType]
    );
    return rows[0] ? Boolean(rows[0].granted) : false;
  }

  async function canSend({ agencyId, waId, windowExpiresAt, category = "service_transactional", isTemplate = false }) {
    const inWindow = Boolean(windowExpiresAt && new Date(windowExpiresAt).getTime() > now().getTime());
    if (category === "marketing") {
      const consent = await getConsent({ agencyId, waId, consentType: "marketing" });
      if (!consent) return { allowed: false, reason: "marketing_consent_required" };
      if (!isTemplate) return { allowed: false, reason: "approved_marketing_template_required" };
      return { allowed: true, mode: "template" };
    }
    if (inWindow && !isTemplate) return { allowed: true, mode: "session" };
    const consent = await getConsent({ agencyId, waId, consentType: "service_transactional" });
    if (isTemplate && consent) return { allowed: true, mode: "template" };
    return { allowed: false, reason: inWindow ? "template_requires_explicit_consent" : "customer_service_window_closed" };
  }

  return { createLinkChallenge, linkIdentity, linkIdentityHash, recordConsent, getConsent, canSend, canAccessPrivateData, codeHash };
}

module.exports = { createWhatsAppIdentityService, LINK_TTL_MS, MAX_LINK_ATTEMPTS, LOCK_MS };
