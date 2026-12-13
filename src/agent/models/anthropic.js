// Anthropic (Claude) adapter for the provider-neutral agent loop. No SDK dependency: one HTTPS call per model round.
//   generate({ system, messages, tools }) -> { text?, toolCalls?: [{ id, name, args }], usage? }
//
// Safety properties (each covered by tests/unit/anthropicAdapter.test.js):
//   * the API key is only ever sent in the x-api-key header; it never appears in errors, logs or return values;
//   * message content is never logged here;
//   * only the loop's own messages and tool specs are sent: this module has no access to traveller records, so the PII
//     boundary (piiBoundary.js) is enforced upstream and verified at this vendor boundary by the end-to-end test;
//   * a response cut off at max_tokens while calling a tool is rejected (a half-written tool call is never executed).
const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";
const DEFAULT_MODEL = "claude-haiku-5-5";

function fail(code, message, extra = {}) { return Object.assign(new Error(message), { code, ...extra }); }

/** Loop messages -> Anthropic messages. Consecutive tool results are merged into ONE user turn (API requirement). */
function toAnthropicMessages(messages) {
  const out = [];
  const push = (role, blocks) => {
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks); else out.push({ role, content: [...blocks] });
  };
  for (const m of messages) {
    if (m.role === "user") {
      const text = String(m.content ?? "");
      if (text.trim()) push("user", [{ type: "text", text }]);
    } else if (m.role === "assistant") {
      const blocks = [];
      if (String(m.content || "").trim()) blocks.push({ type: "text", text: String(m.content) });
      for (const c of m.toolCalls || []) blocks.push({ type: "tool_use", id: c.id, name: c.name, input: c.args || {} });
      if (blocks.length) push("assistant", blocks);
    } else if (m.role === "tool") {
      push("user", [{ type: "tool_result", tool_use_id: m.toolCallId, content: String(m.content ?? "") }]);
    }
  }
  while (out.length && out[0].role !== "user") out.shift(); // the conversation must open with a user turn
  return out;
}

function toAnthropicTools(tools) {
  return (tools || []).map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema || { type: "object", properties: {} } }));
}

function create(env = process.env, { fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const apiKey = env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  const model = env.AGENT_MODEL || DEFAULT_MODEL;
  const maxTokens = Number(env.AGENT_MAX_TOKENS) || 4096;
  const timeoutMs = Number(env.AGENT_HTTP_TIMEOUT_MS) || 25_000;

  async function call(body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(API_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": API_VERSION },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (e) {
      const timedOut = ctrl.signal.aborted || (e && (e.name === "AbortError" || e.name === "TimeoutError"));
      throw fail(timedOut ? "TIMEOUT" : "MODEL_NETWORK", timedOut ? "model call timed out" : "model request could not be sent");
    } finally { clearTimeout(timer); }
    return res;
  }

  return {
    provider: "anthropic",
    model,
    async generate({ system, messages, tools }) {
      const body = { model, max_tokens: maxTokens, system, messages: toAnthropicMessages(messages), tools: toAnthropicTools(tools) };
      if (!body.tools.length) delete body.tools;
      if (!body.messages.length) throw fail("MODEL_BAD_REQUEST", "no user message to send");

      let res = await call(body);
      // One quick retry for rate limiting / overload, only when the server says it is brief. Everything else fails fast.
      if ((res.status === 429 || res.status === 529) && Number(res.headers && res.headers.get && res.headers.get("retry-after")) <= 2) {
        await sleep(Math.max(250, Number(res.headers.get("retry-after") || 0) * 1000));
        res = await call(body);
      }
      let data;
      try { data = await res.json(); } catch { data = null; }
      if (!res.ok) {
        // Only the status and Anthropic's error TYPE are surfaced: never the body, headers or key.
        const type = data && data.error && typeof data.error.type === "string" ? data.error.type : "unknown";
        throw fail(res.status === 429 || res.status === 529 ? "MODEL_BUSY" : "MODEL_ERROR", `model API error ${res.status} (${type})`, { status: res.status });
      }
      if (!data || !Array.isArray(data.content)) throw fail("MODEL_BAD_RESPONSE", "model API returned an unexpected response");

      const text = data.content.filter((b) => b.type === "text").map((b) => b.text).join("").trim();
      const toolCalls = data.content.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, name: b.name, args: b.input && typeof b.input === "object" ? b.input : {} }));
      if (data.stop_reason === "max_tokens" && toolCalls.length) throw fail("MODEL_TRUNCATED", "model response was cut off mid tool call");
      const u = data.usage || {};
      return { text, toolCalls, usage: { inputTokens: Number(u.input_tokens) || 0, outputTokens: Number(u.output_tokens) || 0 } };
    },
  };
}

module.exports = { create, toAnthropicMessages, toAnthropicTools, API_URL, DEFAULT_MODEL };
