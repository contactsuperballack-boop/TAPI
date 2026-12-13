const { getModel } = require("../agent/modelFactory");
const { runAgentTurn, SYSTEM_PROMPT, FALLBACK_TEXT } = require("../agent/agentLoop");
const { redactFreeText } = require("../agent/piiBoundary");

const CHANNEL_SYSTEM = `${SYSTEM_PROMPT}\n\nYou are replying over WhatsApp. Keep replies concise and conversational. You may give general travel-planning guidance, but you have no live supplier inventory in this channel adapter yet. Never claim that you searched, reserved, booked, paid, ticketed, cancelled, or changed anything. Never request passport numbers, card numbers, CVVs, or passport scans in chat. If the customer asks for a live quote or action you cannot perform, explain that a TAPI consultant or the authenticated TAPI app can help. A human consultant owns the conversation after a handover; do not imply you can override that.`;

function createWhatsAppAgentAdapter({ db = null, outbound, modelFactory = getModel, env = process.env } = {}) {
  db = db || require("../db");
  if (!outbound) throw new Error("WhatsApp outbound service is required");

  async function invokeAgent({ agencyId, conversationId, message, sendIfStillAiOwned }) {
    const model = modelFactory(env);
    if (!model) return { deferred: true, reason: "AGENT_MODEL_NOT_CONFIGURED" };
    if (typeof sendIfStillAiOwned !== "function") throw new Error("AI ownership send guard is required");

    const { rows } = await db.query(
      `SELECT direction,sender_type,body_text FROM channel_messages
        WHERE conversation_id=$1 AND direction IN ('inbound','outbound') AND id<>$2
        ORDER BY created_at DESC LIMIT 12`, [conversationId, message.id]
    );
    const history = rows.reverse().filter((r) => r.body_text).map((r) => ({
      role: r.sender_type === "customer" ? "user" : "assistant",
      content: redactFreeText(String(r.body_text)).slice(0, 2000),
    }));
    const safeText = redactFreeText(String(message.bodyText || "")).slice(0, 2000);
    const result = await runAgentTurn({
      model, toolSpecs: [], handlers: {}, history, userMessage: safeText,
      system: CHANNEL_SYSTEM,
      modelTimeoutMs: Number(env.AGENT_MODEL_TIMEOUT_MS) || 30000,
      maxRounds: 1,
    });
    const reply = String(result.text || FALLBACK_TEXT).trim().slice(0, 4096);
    let send;
    try {
      send = await outbound.sendAiText({ agencyId, conversationId, text: reply, sendIfStillAiOwned });
    } catch (err) {
      // A SEND failure must never make the queue re-run the AI turn: WhatsApp has no idempotency key, so a retry after an
      // ambiguous outcome (timeout, 5xx) can deliver the same reply again (up to MAX_ATTEMPTS times), and a definitive
      // refusal (window closed, consent withdrawn) cannot succeed by retrying. The failure is already recorded on the
      // outbound message (deliveryState unknown/failed) and is visible in the support transcript.
      if (err && typeof err.code === "string" && err.code.startsWith("WHATSAPP_")) {
        process.stderr.write(`${JSON.stringify({ event: "whatsapp_ai_send_failed", conversationId, code: err.code, outcomeUnknown: Boolean(err.outcomeUnknown) })}\n`);
        return { deferred: false, sent: false, reason: err.code, outcomeUnknown: Boolean(err.outcomeUnknown), sendFailed: true, degraded: Boolean(result.degraded) };
      }
      throw err;
    }
    return { deferred: false, sent: send.status === "sent", reason: send.reason || null, degraded: Boolean(result.degraded) };
  }

  return { invokeAgent };
}

module.exports = { createWhatsAppAgentAdapter, CHANNEL_SYSTEM };
