const test = require("node:test");
const assert = require("node:assert/strict");
const { createConversationRouter } = require("../../src/services/conversationRouter");
const { normalizeMessage, sanitizeWhatsAppText, createWhatsAppInboxWorker } = require("../../src/services/whatsappInboxWorker");
const { createWhatsAppMessageWorker } = require("../../src/services/whatsappMessageWorker");

test("WhatsApp normalization never persists Flow response fields and redacts card/passport secrets", () => {
  const flow = normalizeMessage({ type: "interactive", interactive: { nfm_reply: { response_json: '{"passport":"AB1234567"}' } } });
  assert.equal(flow.messageType, "flow_response");
  assert.equal(flow.bodyText.includes("AB1234567"), false);
  assert.deepEqual(flow.payload, { type: "flow_response", received: true });
  const safe = sanitizeWhatsAppText("Passport number: AB1234567 and CVV 123, card number 4111 1111 1111 1111");
  assert.equal(safe.includes("AB1234567"), false);
  assert.equal(safe.includes("CVV 123"), false);
  assert.equal(safe.includes("4111 1111 1111 1111"), false);
});

test("WhatsApp inbox worker persists inbound messages into a separate durable routing queue", async () => {
  const statements = [];
  const db = {
    query: async (sql, params) => {
      statements.push(sql);
      if (sql.includes("FROM whatsapp_phone_numbers")) return { rows: [{ agency_id: "agency-1" }] };
      return { rows: [] };
    },
    withTransaction: async (fn) => fn({ query: async (sql, params) => {
      statements.push(sql);
      if (sql.includes("INSERT INTO channel_identities")) return { rows: [{ id: "identity-1", user_id: null, verification_status: "unverified" }] };
      if (sql.includes("SELECT * FROM channel_conversations")) return { rows: [] };
      if (sql.includes("INSERT INTO channel_conversations")) return { rows: [{ id: "conversation-1", agency_id: "agency-1", owner_type: "ai" }] };
      if (sql.includes("INSERT INTO channel_messages")) return { rows: [{ id: "message-1", body_text: "Hi", message_type: "text" }] };
      if (sql.includes("UPDATE channel_conversations")) return { rows: [{ id: "conversation-1", owner_type: "ai" }] };
      return { rows: [] };
    } }),
  };
  const worker = createWhatsAppInboxWorker({ db, fieldCrypto: {}, now: () => new Date("2026-11-21T12:00:00Z") });
  const result = await worker.processValue({ metadata: { phone_number_id: "meta-phone-1" }, messages: [{ id: "wamid-1", from: "2348012345678", timestamp: "1795262400", type: "text", text: { body: "Hi" } }] });
  assert.equal(result[1].kind, "message_persisted");
  assert.ok(statements.some((sql) => sql.includes("route_status")));
  assert.ok(statements.some((sql) => sql.includes("customer_window_expires_at")));
});

test("WhatsApp conversation router silences AI during human ownership", async () => {
  let invoked = 0;
  const router = createConversationRouter({ supportService: {}, invokeAgent: async () => { invoked++; return {}; } });
  const result = await router.routeInboundMessage({ agencyId: "a", conversation: { id: "c", owner_type: "human" }, message: { bodyText: "hello" }, identity: {} });
  assert.equal(result.aiInvoked, false);
  assert.equal(invoked, 0);
});

test("WhatsApp conversation router escalates explicit human requests and blocks AI", async () => {
  let invoked = 0; let escalated = null;
  const router = createConversationRouter({
    supportService: { escalateToHuman: async (args) => { escalated = args; return { id: "ticket-1" }; } },
    invokeAgent: async () => { invoked++; return {}; },
  });
  const result = await router.routeInboundMessage({ agencyId: "a", conversation: { id: "c", owner_type: "ai" }, message: { bodyText: "Please connect me to a human agent" }, identity: {} });
  assert.equal(result.escalated, true);
  assert.equal(result.ticketId, "ticket-1");
  assert.equal(invoked, 0);
  assert.equal(escalated.reasonCode, "customer_requested_human");
});

test("WhatsApp conversation router defers ordinary AI-owned messages until the agent adapter is configured", async () => {
  const router = createConversationRouter({ supportService: {} });
  const result = await router.routeInboundMessage({ agencyId: "a", conversation: { id: "c", owner_type: "ai" }, message: { bodyText: "hello" }, identity: {} });
  assert.equal(result.deferred, true);
  assert.equal(result.aiInvoked, false);
});

test("WhatsApp AI adapter receives an ownership-version send gate", async () => {
  let passed;
  const router = createConversationRouter({
    supportService: { withAiOwnershipLock: async (args) => ({ sent: true, args }) },
    invokeAgent: async (args) => { passed = args; return { sent: true }; },
  });
  await router.routeInboundMessage({ agencyId: "agency-1", conversation: { id: "conversation-1", owner_type: "ai", ownership_version: 7 }, message: { bodyText: "Find flights" }, identity: { user_id: "user-1" } });
  assert.equal(passed.ownershipVersion, 7);
  const guarded = await passed.sendIfStillAiOwned(async () => "sent");
  assert.equal(guarded.sent, true);
  assert.equal(guarded.args.expectedVersion, 7);
});

test("WhatsApp account-link command stores only a keyed digest, never the one-time code", () => {
  const digest = "a".repeat(64);
  const normalized = normalizeMessage({ type: "text", text: { body: "LINK 1234567890" } }, { linkCodeHash: digest });
  assert.equal(normalized.bodyText.includes("1234567890"), false);
  assert.equal(normalized.payload.command, "link");
  assert.equal(normalized.payload.linkCodeHash, digest);
});

test("WhatsApp message worker redeems a stored digest without exposing the one-time code", async () => {
  let received;
  const worker = createWhatsAppMessageWorker({
    db: {},
    identityService: { linkIdentityHash: async (args) => { received = args; return { linked: true }; } },
    conversationRouter: {},
  });
  const result = await worker.processMessage({
    agency_id: "agency-1", wa_id: "2348012345678", body_text: "Account-link verification code submitted.",
    payload_json: { command: "link", linkCodeHash: "b".repeat(64) },
  });
  assert.equal(result.linked, true);
  assert.equal(received.digest, "b".repeat(64));
  assert.equal(received.waId, "2348012345678");
});

test("WhatsApp conversation router preserves deferred state when the agent adapter is not ready", async () => {
  const router = createConversationRouter({ supportService: {}, invokeAgent: async () => ({ deferred: true, reason: "AGENT_MODEL_NOT_CONFIGURED" }) });
  const result = await router.routeInboundMessage({ agencyId: "a", conversation: { id: "c", owner_type: "ai" }, message: { bodyText: "Hello" }, identity: {} });
  assert.equal(result.deferred, true);
  assert.equal(result.reason, "AGENT_MODEL_NOT_CONFIGURED");
});
