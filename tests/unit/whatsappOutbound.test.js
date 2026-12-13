const test = require("node:test");
const assert = require("node:assert/strict");
const { createWhatsAppOutbound } = require("../../src/services/whatsappOutbound");

test("WhatsApp outbound persists a sent message and provider id", async () => {
  const sql = [];
  const db = { query: async (q, p) => {
    sql.push(q);
    if (q.includes("SELECT c.id,c.agency_id")) return { rows: [{ id: "c", agency_id: "a", owner_type: "human", wa_id: "2348012345678", customer_window_expires_at: new Date(Date.now() + 3600000) }] };
    if (q.includes("INSERT INTO channel_messages")) return { rows: [{ id: "m", created_at: new Date() }] };
    return { rows: [] };
  } };
  const supportService = { withHumanOwnershipLock: async ({ send }) => ({ sent: true, result: await send({ signal: new AbortController().signal }) }) };
  const outbound = createWhatsAppOutbound({ db, supportService, client: { sendText: async () => ({ messages: [{ id: "wamid.2" }] }) }, identityService: { canSend: async () => ({ allowed: true }) } });
  const result = await outbound.sendHumanText({ agencyId: "a", conversationId: "c", actorId: "agent", actorRole: "admin", text: "Hello" });
  assert.equal(result.status, "sent");
  assert.equal(result.waMessageId, "wamid.2");
  assert.ok(sql.some((q) => q.includes("wa_message_id=$2")));
});

test("WhatsApp outbound never sends a human reply while AI owns the conversation", async () => {
  let sends = 0;
  const db = { query: async (q) => q.includes("SELECT c.id,c.agency_id") ? { rows: [{ id: "c", owner_type: "ai", wa_id: "2348012345678" }] } : { rows: [] } };
  const outbound = createWhatsAppOutbound({ db, client: { sendText: async () => { sends++; } }, identityService: { canSend: async () => ({ allowed: true }) } });
  await assert.rejects(() => outbound.sendHumanText({ agencyId: "a", conversationId: "c", actorId: "agent", actorRole: "admin", text: "Hi" }), { code: "HUMAN_OWNERSHIP_REQUIRED" });
  assert.equal(sends, 0);
});

test("WhatsApp outbound blocks session sends when the 24-hour or consent policy denies them", async () => {
  let sends = 0;
  const db = { query: async (q) => {
    if (q.includes("SELECT c.id,c.agency_id")) return { rows: [{ id: "c", owner_type: "human", assigned_agent_id: "agent", wa_id: "2348012345678", customer_window_expires_at: new Date(Date.now() - 1000) }] };
    if (q.includes("INSERT INTO channel_messages")) return { rows: [{ id: "m", created_at: new Date() }] };
    return { rows: [] };
  } };
  const supportService = { withHumanOwnershipLock: async ({ send }) => ({ sent: true, result: await send({ signal: new AbortController().signal }) }) };
  const outbound = createWhatsAppOutbound({ db, supportService, client: { sendText: async () => { sends++; return { messages: [{ id: "wamid" }] }; } }, identityService: { canSend: async () => ({ allowed: false, reason: "customer_service_window_closed" }) } });
  await assert.rejects(() => outbound.sendHumanText({ agencyId: "a", conversationId: "c", actorId: "agent", actorRole: "agent", text: "Hello" }), { code: "WHATSAPP_SEND_NOT_ALLOWED" });
  assert.equal(sends, 0);
});
