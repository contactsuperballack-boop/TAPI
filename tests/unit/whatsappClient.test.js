const test = require("node:test");
const assert = require("node:assert/strict");
const { createWhatsAppClient } = require("../../src/services/whatsappClient");

const env = { WHATSAPP_ACCESS_TOKEN: "test-token", WHATSAPP_PHONE_NUMBER_ID: "123456789", WHATSAPP_GRAPH_API_VERSION: "v23.0" };

test("WhatsApp Cloud API sends text through the configured version and phone number", async () => {
  let request;
  const client = createWhatsAppClient({ env, fetchImpl: async (url, options) => { request = { url, options }; return { ok: true, json: async () => ({ messages: [{ id: "wamid.1" }] }) }; } });
  const result = await client.sendText({ to: "2348012345678", text: "Hello" });
  assert.equal(result.messages[0].id, "wamid.1");
  assert.equal(request.url, "https://graph.facebook.com/v23.0/123456789/messages");
  assert.equal(request.options.headers.Authorization, "Bearer test-token");
  assert.deepEqual(JSON.parse(request.options.body).text, { body: "Hello", preview_url: false });
});

test("WhatsApp Cloud API fails closed when Graph API version is missing", async () => {
  const client = createWhatsAppClient({ env: { ...env, WHATSAPP_GRAPH_API_VERSION: "" }, fetchImpl: async () => { throw new Error("must not call"); } });
  await assert.rejects(() => client.sendText({ to: "2348012345678", text: "Hi" }), { code: "WHATSAPP_NOT_CONFIGURED" });
});

test("WhatsApp Cloud API marks network failures as ambiguous to prevent blind retries", async () => {
  const client = createWhatsAppClient({ env, fetchImpl: async () => { throw new Error("socket closed"); } });
  await assert.rejects(() => client.sendText({ to: "2348012345678", text: "Hi" }), { code: "WHATSAPP_NETWORK", outcomeUnknown: true });
});

test("WhatsApp Cloud API treats a success response without a message ID as ambiguous", async () => {
  const client = createWhatsAppClient({ env, fetchImpl: async () => ({ ok: true, json: async () => ({ messaging_product: "whatsapp" }) }) });
  await assert.rejects(() => client.sendText({ to: "2348012345678", text: "Hi" }), { code: "WHATSAPP_BAD_RESPONSE", outcomeUnknown: true });
});
