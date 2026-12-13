// Audit regression: a failed or ambiguous SEND must never cause the queue to re-run the AI turn and send again.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createWhatsAppAgentAdapter } = require("../../src/services/whatsappAgentAdapter");
const { createWhatsAppMessageWorker } = require("../../src/services/whatsappMessageWorker");
const { createConversationRouter } = require("../../src/services/conversationRouter");

const model = { generate: async () => ({ text: "Here are some ideas for Lagos.", toolCalls: [] }) };
function adapterWith(sendAiText, db) {
  return createWhatsAppAgentAdapter({ db: db || { query: async () => ({ rows: [] }) }, outbound: { sendAiText }, modelFactory: () => model, env: {} });
}
const args = { agencyId: "a", conversationId: "c", message: { id: "m", bodyText: "Plan Lagos" }, sendIfStillAiOwned: async () => ({ sent: true }) };
const quiet = async (fn) => { const w = process.stderr.write; process.stderr.write = () => true; try { return await fn(); } finally { process.stderr.write = w; } };

test("ambiguous send (timeout/5xx): the turn is finished, not failed, and flagged as outcome-unknown", async () => {
  const err = Object.assign(new Error("timed out; delivery may be unknown"), { code: "WHATSAPP_TIMEOUT", outcomeUnknown: true });
  const r = await quiet(() => adapterWith(async () => { throw err; }).invokeAgent(args));
  assert.equal(r.sendFailed, true); assert.equal(r.outcomeUnknown, true); assert.equal(r.sent, false); assert.equal(r.deferred, false);
});

test("definitive send refusals (window closed, consent withdrawn, API 4xx) are finished too, not retried", async () => {
  for (const code of ["WHATSAPP_SEND_NOT_ALLOWED", "WHATSAPP_API_ERROR", "WHATSAPP_INVALID_TEXT"]) {
    const r = await quiet(() => adapterWith(async () => { throw Object.assign(new Error("x"), { code }); }).invokeAgent(args));
    assert.equal(r.sendFailed, true, code); assert.equal(r.outcomeUnknown, false, code);
  }
});

test("infrastructure errors before sending (database down) still propagate so the message is retried", async () => {
  const dbDown = { query: async () => { throw new Error("connection refused"); } };
  await assert.rejects(() => adapterWith(async () => ({}), dbDown).invokeAgent(args), /connection refused/);
});

test("end to end through the real router and worker: one ambiguous send => exactly one AI turn and one Graph send, message marked processed", async () => {
  let clock = Date.parse("2026-11-21T10:00:00Z");
  const now = () => new Date(clock);
  const msg = { id: "m1", conversation_id: "c1", agency_id: "a1", owner_type: "ai", body_text: "Plan Lagos", message_type: "text", payload_json: {}, wa_id: "2348012345678", route_attempts: 0, created_at: now(), ownership_version: 0 };
  const st = { status: "pending", available: new Date(clock - 1000), attempts: 0 };
  const db = { async query(sql, params) {
    if (/WITH candidates/.test(sql)) { const due = (st.status === "pending" || st.status === "failed") && st.available <= params[0]; if (!due) return { rows: [] }; st.status = "processing"; st.attempts++; msg.route_attempts = st.attempts; return { rows: [{ id: "m1" }] }; }
    if (/SELECT m\.\*/.test(sql)) return { rows: [{ ...msg }] };
    if (/route_status='failed'/.test(sql)) { st.status = "failed"; st.available = params[1]; return { rows: [] }; }
    if (/route_status='processed'/.test(sql)) { st.status = "processed"; return { rows: [] }; }
    return { rows: [] };
  } };
  let turns = 0, sends = 0;
  const countingModel = { generate: async () => { turns++; return { text: "Ideas for Lagos", toolCalls: [] }; } };
  const outbound = { sendAiText: async () => { sends++; throw Object.assign(new Error("timed out"), { code: "WHATSAPP_TIMEOUT", outcomeUnknown: true }); } };
  const agent = createWhatsAppAgentAdapter({ db: { query: async () => ({ rows: [] }) }, outbound, modelFactory: () => countingModel, env: {} });
  const router = createConversationRouter({ supportService: { withAiOwnershipLock: async () => ({ sent: true }) }, invokeAgent: agent.invokeAgent });
  const worker = createWhatsAppMessageWorker({ db, identityService: {}, conversationRouter: router, now });
  await quiet(async () => { for (let i = 0; i < 4; i++) { await worker.processBatch(5); clock += 30 * 60 * 1000; } });
  assert.equal(turns, 1); assert.equal(sends, 1); assert.equal(st.status, "processed");
});
