const { createWhatsAppIdentityService } = require("./whatsappIdentity");
const { createWhatsAppClient } = require("./whatsappClient");
const { createHumanSupportService } = require("./humanSupportService");

function fail(code, message, status = 409) { return Object.assign(new Error(message), { code, status }); }

function createWhatsAppOutbound({ db = null, client = createWhatsAppClient(), identityService = null, supportService = null, now = () => new Date() } = {}) {
  db = db || require("../db");
  identityService = identityService || createWhatsAppIdentityService({ db });
  supportService = supportService || createHumanSupportService({ db });

  async function loadConversation(agencyId, conversationId) {
    const { rows } = await db.query(
      `SELECT c.id,c.agency_id,c.owner_type,c.assigned_agent_id,c.customer_window_expires_at,
              ci.id AS identity_id,ci.wa_id,ci.user_id,ci.verification_status
         FROM channel_conversations c JOIN channel_identities ci ON ci.id=c.channel_identity_id
        WHERE c.id=$1 AND c.agency_id=$2 AND c.channel='whatsapp' AND c.status='open'`, [conversationId, agencyId]
    );
    if (!rows[0]) throw fail("CONVERSATION_NOT_FOUND", "Open WhatsApp conversation not found.", 404);
    return rows[0];
  }

  async function insertPending({ conversationId, senderType, actorId, type, bodyText, payload }) {
    const { rows } = await db.query(
      `INSERT INTO channel_messages (conversation_id,direction,sender_type,message_type,body_text,payload_json,redacted_for_llm)
       VALUES ($1,'outbound',$2,$3,$4,$5::jsonb,true) RETURNING id,created_at`,
      [conversationId, senderType, type, bodyText, JSON.stringify({ ...payload, deliveryState: "sending", actorId: actorId || null })]
    );
    return rows[0];
  }

  async function finishPending({ row, conversationId, providerResult, error, notSentReason }) {
    if (notSentReason) {
      await db.query(`UPDATE channel_messages SET payload_json=payload_json || $2::jsonb WHERE id=$1`,
        [row.id, JSON.stringify({ deliveryState: "not_sent", reason: notSentReason, updatedAt: now().toISOString() })]);
      return { id: row.id, status: "not_sent", reason: notSentReason };
    }
    if (error) {
      const deliveryState = error && error.outcomeUnknown ? "unknown" : "failed";
      await db.query(`UPDATE channel_messages SET payload_json=payload_json || $2::jsonb WHERE id=$1`,
        [row.id, JSON.stringify({ deliveryState, errorCode: error.code || "WHATSAPP_SEND_FAILED", updatedAt: now().toISOString() })]);
      throw error;
    }
    const waMessageId = providerResult && providerResult.messages && providerResult.messages[0] && providerResult.messages[0].id;
    await db.query(`UPDATE channel_messages SET wa_message_id=$2,payload_json=payload_json || $3::jsonb WHERE id=$1`,
      [row.id, waMessageId || null, JSON.stringify({ deliveryState: "sent", sentAt: now().toISOString() })]);
    await db.query(`UPDATE channel_conversations SET last_message_at=$2,updated_at=$2 WHERE id=$1`, [conversationId, now()]);
    return { id: row.id, waMessageId: waMessageId || null, status: "sent" };
  }

  async function persistGuardedSend({ agencyId, conversationId, senderType, actorId = null, type = "text", bodyText = null, payload = {}, guard, send, isTemplate = false }) {
    const c = await loadConversation(agencyId, conversationId);
    const row = await insertPending({ conversationId, senderType, actorId, type, bodyText, payload });
    let guarded;
    try {
      const policy = await identityService.canSend({ agencyId, waId: c.wa_id, windowExpiresAt: c.customer_window_expires_at, category: "service_transactional", isTemplate });
      if (!policy.allowed) throw fail("WHATSAPP_SEND_NOT_ALLOWED", `WhatsApp message blocked: ${policy.reason}.`, 409);
      guarded = await guard(({ signal }) => send(c, signal));
    } catch (error) { return finishPending({ row, conversationId, error }); }
    if (!guarded || !guarded.sent) return finishPending({ row, conversationId, notSentReason: guarded && guarded.reason || "ownership_changed" });
    return finishPending({ row, conversationId, providerResult: guarded.result });
  }

  async function persistAndSend({ agencyId, conversationId, senderType, actorId = null, type = "text", bodyText = null, payload = {}, send }) {
    const c = await loadConversation(agencyId, conversationId);
    const row = await insertPending({ conversationId, senderType, actorId, type, bodyText, payload });
    try {
      const policy = await identityService.canSend({ agencyId, waId: c.wa_id, windowExpiresAt: c.customer_window_expires_at, category: "service_transactional", isTemplate: type === "template" });
      if (!policy.allowed) throw fail("WHATSAPP_SEND_NOT_ALLOWED", `WhatsApp message blocked: ${policy.reason}.`, 409);
      const result = await send(c, row);
      return finishPending({ row, conversationId, providerResult: result });
    } catch (err) {
      return finishPending({ row, conversationId, error: err });
    }
  }

  async function sendAiText({ agencyId, conversationId, text, sendIfStillAiOwned }) {
    if (typeof sendIfStillAiOwned !== "function") throw new Error("AI ownership guard is required");
    const current = await loadConversation(agencyId, conversationId);
    if (current.owner_type !== "ai") return { status: "not_sent", reason: "ownership_changed" };
    return persistGuardedSend({ agencyId, conversationId, senderType: "ai", bodyText: text, guard: sendIfStillAiOwned,
      send: (c, signal) => client.sendText({ to: c.wa_id, text, signal }) });
  }

  async function sendHumanText({ agencyId, conversationId, actorId, actorRole, text }) {
    const current = await loadConversation(agencyId, conversationId);
    if (current.owner_type !== "human") throw fail("HUMAN_OWNERSHIP_REQUIRED", "Take over this conversation before replying.");
    if (actorRole !== "admin" && current.assigned_agent_id !== actorId) throw fail("NOT_ASSIGNED_AGENT", "This conversation is assigned to another consultant.", 403);
    return persistGuardedSend({ agencyId, conversationId, senderType: "human", actorId, bodyText: text,
      guard: (send) => supportService.withHumanOwnershipLock({ agencyId, conversationId, actorId, actorRole, send }),
      send: (c, signal) => client.sendText({ to: c.wa_id, text, signal }) });
  }

  async function sendInteractive({ agencyId, conversationId, senderType = "system", interactive, bodyText = null, actorId = null }) {
    return persistAndSend({ agencyId, conversationId, senderType, actorId, type: "interactive", bodyText,
      payload: { interactiveType: interactive && interactive.type },
      send: (c) => client.sendInteractive({ to: c.wa_id, interactive }) });
  }

  async function sendFlow({ agencyId, conversationId, flowId, body, cta, header, footer, flowToken, flowActionPayload, actorId = null }) {
    return persistAndSend({ agencyId, conversationId, senderType: "system", actorId, type: "interactive", bodyText: body,
      payload: { interactiveType: "flow", flowId: String(flowId) },
      send: (c) => client.sendFlow({ to: c.wa_id, flowId, body, cta, header, footer, flowToken, flowActionPayload }) });
  }

  async function sendDocument({ agencyId, conversationId, buffer, filename, mimeType = "application/pdf", caption, senderType = "system", actorId = null }) {
    return persistAndSend({ agencyId, conversationId, senderType, actorId, type: "document", bodyText: caption || null,
      payload: { filename: String(filename || "document.pdf").slice(0, 120), mimeType },
      send: (c) => client.sendDocument({ to: c.wa_id, buffer, filename, mimeType, caption }) });
  }

  async function sendTransactionalTemplate({ agencyId, conversationId, templateName, language = "en", components = [], bodyText = null, actorId = null, actorRole = "admin" }) {
    const approved = new Set(String(process.env.WHATSAPP_APPROVED_TEMPLATE_NAMES || "").split(",").map((s) => s.trim()).filter(Boolean));
    if (!approved.has(templateName)) throw fail("WHATSAPP_TEMPLATE_NOT_APPROVED", "Template is not in the configured approved-template allowlist.");
    return persistGuardedSend({ agencyId, conversationId, senderType: "human", actorId, type: "template", bodyText, payload: { templateName }, isTemplate: true,
      guard: (send) => supportService.withHumanOwnershipLock({ agencyId, conversationId, actorId, actorRole, send }),
      send: (c) => client.sendTemplate({ to: c.wa_id, name: templateName, language, components }) });
  }

  return { sendAiText, sendHumanText, sendInteractive, sendFlow, sendDocument, sendTransactionalTemplate, loadConversation };
}

module.exports = { createWhatsAppOutbound };
