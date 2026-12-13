import test from "node:test";
import assert from "node:assert/strict";
import { createApi } from "../src/api.js";

test("support desk and LetsFG account methods call tenant-authenticated endpoints", async () => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200, json: async () => ({ tickets: [], agents: [], connected: false, tools: [], authorizationUrl: "https://letsfg.co/connect" }) };
  };
  const api = createApi({ apiKey: "session-token", fetchImpl });
  await api.listSupportTickets("waiting");
  await api.listSupportAgents();
  await api.sendSupportReply("ticket-1", "Hello");
  await api.sendSupportTemplate("ticket-1", "booking_confirmed", []);
  await api.letsfgStatus();
  await api.startLetsFGConnect();
  await api.letsfgTools();
  await api.disconnectLetsFG();
  assert.deepEqual(calls.map((c) => c.url), [
    "/v1/support?status=waiting", "/v1/support/agents", "/v1/support/ticket-1/reply", "/v1/support/ticket-1/template",
    "/v1/account/letsfg/status", "/v1/account/letsfg/connect", "/v1/account/letsfg/tools", "/v1/account/letsfg/disconnect",
  ]);
  assert.ok(calls.every((c) => c.options.headers.Authorization === "Bearer session-token"));
  assert.deepEqual(JSON.parse(calls[2].options.body), { text: "Hello" });
  assert.deepEqual(JSON.parse(calls[3].options.body), { templateName: "booking_confirmed", components: [], language: "en" });
});
