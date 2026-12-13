// Remote LetsFG MCP client. OAuth tokens are supplied per TAPI user and never
// written to logs or returned to the browser. Tool calls are intentionally
// generic until the connected server's live tool schemas have been inspected.
function createLetsFGMcpClient({ url = process.env.LETSFG_MCP_URL || "https://letsfg.co/mcp", clientName = "tapi", clientVersion = "1.0.0", ClientClass = null, TransportClass = null } = {}) {
  async function withClient(accessToken, fn) {
    if (!accessToken) throw Object.assign(new Error("LetsFG access token is required."), { code: "LETSFG_TOKEN_REQUIRED" });
    let ClientImpl = ClientClass; let TransportImpl = TransportClass;
    if (!ClientImpl || !TransportImpl) {
      ClientImpl = ClientImpl || require("@modelcontextprotocol/sdk/client/index.js").Client;
      TransportImpl = TransportImpl || require("@modelcontextprotocol/sdk/client/streamableHttp.js").StreamableHTTPClientTransport;
    }
    const endpoint = new URL(url);
    if (endpoint.protocol !== "https:" || endpoint.hostname !== "letsfg.co" || endpoint.username || endpoint.password) {
      throw Object.assign(new Error("LetsFG MCP endpoint must be the official HTTPS letsfg.co host."), { code: "LETSFG_MCP_ENDPOINT_INVALID" });
    }
    const client = new ClientImpl({ name: clientName, version: clientVersion }, { capabilities: {} });
    const transport = new TransportImpl(endpoint, {
      requestInit: { headers: { Authorization: `Bearer ${accessToken}` }, redirect: "error" },
    });
    await client.connect(transport);
    try { return await fn(client); }
    finally { if (typeof client.close === "function") await Promise.resolve(client.close()).catch(() => {}); }
  }

  async function listTools(accessToken) {
    return withClient(accessToken, async (client) => {
      const result = await client.listTools();
      return (result.tools || []).map((tool) => ({ name: tool.name, description: tool.description || "", inputSchema: tool.inputSchema || {} }));
    });
  }

  async function callTool(accessToken, name, args = {}) {
    return withClient(accessToken, async (client) => {
      const result = await client.callTool({ name, arguments: args });
      if (result.isError) {
        const message = (result.content || []).filter((part) => part.type === "text").map((part) => part.text).join("\n").slice(0, 500);
        throw Object.assign(new Error(message || `LetsFG MCP tool ${name} failed.`), { code: "LETSFG_MCP_TOOL_ERROR" });
      }
      return result;
    });
  }

  return { listTools, callTool };
}

module.exports = { createLetsFGMcpClient };
