const { redactFreeText } = require("../agent/piiBoundary");

const HUMAN_REQUEST = /\b(speak|talk|connect|transfer|handover|hand over)\b.{0,40}\b(human|person|agent|support|consultant)\b|\b(human|live)\s+(agent|support)\b|\b(?:need|want|request|prefer)\s+(?:a\s+)?(?:human|real person|live agent)\b/i;
const HIGH_RISK = /\b(flight (cancelled|canceled|disrupted|missed)|stranded|ticket(ing)? failure|payment dispute|charged twice|refund dispute|urgent booking issue)\b/i;

function createConversationRouter({ supportService, invokeAgent = null } = {}) {
  if (!supportService) throw new Error("supportService is required");
  async function routeInboundMessage({ agencyId, conversation, message, identity }) {
    if (conversation.owner_type === "human") return { handledBy: "human", aiInvoked: false };
    const text = String(message.bodyText || "");
    const explicit = HUMAN_REQUEST.test(text);
    const critical = HIGH_RISK.test(text);
    if (explicit || critical) {
      const ticket = await supportService.escalateToHuman({
        agencyId, conversationId: conversation.id,
        reasonCode: explicit ? "customer_requested_human" : "travel_disruption_or_payment_issue",
        priority: critical ? "high" : "normal",
        summary: redactFreeText(text).slice(0, 1200),
      });
      return { handledBy: "human", aiInvoked: false, escalated: true, ticketId: ticket.id };
    }
    // Keep ordinary AI-owned messages queued until the authenticated agent adapter and outbound
    // sender are wired. This avoids silently consuming a message or emitting a fake response.
    if (typeof invokeAgent !== "function") return { handledBy: "system", aiInvoked: false, deferred: true, reason: "AGENT_ADAPTER_NOT_CONFIGURED" };
    // Allowlist only sanitized, redacted message text into the existing agent entry point.
    const safeMessage = { id: message.id, type: message.type, bodyText: redactFreeText(text), createdAt: message.createdAt };
    const result = await invokeAgent({
      agencyId,
      conversationId: conversation.id,
      userId: identity.user_id || null,
      message: safeMessage,
      ownershipVersion: Number(conversation.ownership_version || 0),
      // The channel adapter must wrap every AI outbound send with this guard. Never call
      // WhatsApp Cloud API directly from the model/agent callback.
      sendIfStillAiOwned: (send) => supportService.withAiOwnershipLock({
        agencyId, conversationId: conversation.id,
        expectedVersion: Number(conversation.ownership_version || 0), send,
      }),
    });
    if (result && result.deferred) return { handledBy: "system", aiInvoked: false, deferred: true, reason: result.reason || "AGENT_DEFERRED" };
    return { handledBy: "ai", aiInvoked: true, result };
  }
  return { routeInboundMessage };
}

module.exports = { createConversationRouter, HUMAN_REQUEST, HIGH_RISK };
