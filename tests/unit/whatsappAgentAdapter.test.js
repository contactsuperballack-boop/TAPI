const test = require("node:test");
const assert = require("node:assert/strict");
const { createWhatsAppAgentAdapter } = require("../../src/services/whatsappAgentAdapter");

test("WhatsApp agent uses only sanitized transcript context and sends through ownership guard", async () => {
  let promptMessages; let sent;
  const db = { query: async () => ({ rows: [{ direction: "inbound", sender_type: "customer", body_text: "My passport number is AB1234567" }] }) };
  const adapter = createWhatsAppAgentAdapter({
    db, outbound: { sendAiText: async (args) => { sent = args; const guarded = await args.sendIfStillAiOwned(({ signal }) => "provider-result"); return { status: guarded.sent ? "sent" : "not_sent" }; } },
    modelFactory: () => ({ generate: async ({ messages }) => { promptMessages = messages; return { text: "I can help plan your trip." }; } }),
  });
  const result = await adapter.invokeAgent({ agencyId: "a", conversationId: "c", message: { id: "m2", bodyText: "Please help me plan." }, sendIfStillAiOwned: async (send) => ({ sent: true, result: await send({ signal: new AbortController().signal }) }) });
  assert.equal(result.sent, true);
  assert.equal(promptMessages[0].content.includes("AB1234567"), false);
  assert.equal(sent.text, "I can help plan your trip.");
});

test("WhatsApp agent defers when no model is configured instead of inventing a response", async () => {
  const adapter = createWhatsAppAgentAdapter({ db: {}, outbound: {}, modelFactory: () => null });
  const result = await adapter.invokeAgent({ agencyId: "a", conversationId: "c", message: { id: "m", bodyText: "Hi" } });
  assert.equal(result.deferred, true);
  assert.equal(result.reason, "AGENT_MODEL_NOT_CONFIGURED");
});
