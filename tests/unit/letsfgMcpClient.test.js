const test = require("node:test");
const assert = require("node:assert/strict");
const { createLetsFGMcpClient } = require("../../src/services/letsfgMcpClient");

class MockTransport { constructor(url, options) { this.url = url; this.options = options; } }
class MockClient {
  constructor(info, options) { this.info = info; this.options = options; }
  async connect(transport) { this.transport = transport; }
  async listTools() { return { tools: [{ name: "search_flights", description: "Search flights", inputSchema: { type: "object" } }] }; }
  async callTool(request) { this.request = request; return { content: [{ type: "text", text: '{"status":"searching"}' }] }; }
  async close() { this.closed = true; }
}

test("LetsFG MCP client connects to hosted endpoint with per-user OAuth bearer token", async () => {
  let client;
  class CaptureClient extends MockClient { constructor(...args) { super(...args); client = this; } }
  const gateway = createLetsFGMcpClient({ ClientClass: CaptureClient, TransportClass: MockTransport });
  const tools = await gateway.listTools("per-user-access-token");
  assert.equal(tools[0].name, "search_flights");
  assert.equal(client.transport.url.toString(), "https://letsfg.co/mcp");
  assert.equal(client.transport.options.requestInit.headers.Authorization, "Bearer per-user-access-token");
  assert.equal(client.closed, true);
});

test("LetsFG MCP tool errors are surfaced without leaking credentials", async () => {
  class ErrorClient extends MockClient { async callTool() { return { isError: true, content: [{ type: "text", text: "payment_method_required" }] }; } }
  const gateway = createLetsFGMcpClient({ ClientClass: ErrorClient, TransportClass: MockTransport });
  await assert.rejects(() => gateway.callTool("secret", "book_flight", {}), { code: "LETSFG_MCP_TOOL_ERROR" });
});

test("LetsFG MCP client refuses non-official endpoints before sending bearer tokens", async () => {
  const gateway = createLetsFGMcpClient({ url: "https://example.com/mcp", ClientClass: MockClient, TransportClass: MockTransport });
  await assert.rejects(() => gateway.listTools("secret"), { code: "LETSFG_MCP_ENDPOINT_INVALID" });
});
