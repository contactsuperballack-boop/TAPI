// Google Gemini Developer API adapter for the provider-neutral TAPI agent loop.
// Uses generateContent with server-side function execution by TAPI's own allowlisted loop.
// Never logs request/response content or exposes the API key in errors.
const API_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models";
const DEFAULT_MODEL = "gemini-3.8-flash";

function fail(code, message, extra = {}) { return Object.assign(new Error(message), { code, ...extra }); }

function parseToolResult(content) {
  try {
    const parsed = JSON.parse(String(content ?? "{}"));
    return parsed && typeof parsed === "object" ? parsed : { result: parsed };
  } catch {
    return { content: String(content ?? "") };
  }
}

/** Convert provider-neutral history to Gemini Content objects. */
function toGeminiContents(messages) {
  const out = [];
  const push = (role, parts) => {
    if (!parts.length) return;
    const last = out[out.length - 1];
    if (last && last.role === role && role === "function") last.parts.push(...parts);
    else out.push({ role, parts: [...parts] });
  };

  for (const m of messages || []) {
    if (m.role === "user") {
      const text = String(m.content ?? "");
      if (text.trim()) push("user", [{ text }]);
    } else if (m.role === "assistant") {
      const parts = [];
      if (String(m.content || "").trim()) parts.push({ text: String(m.content) });
      for (const call of m.toolCalls || []) {
        if (call && typeof call.name === "string" && call.name) {
          parts.push({ functionCall: { name: call.name, args: call.args && typeof call.args === "object" ? call.args : {} } });
        }
      }
      push("model", parts);
    } else if (m.role === "tool") {
      const name = String(m.name || "").trim();
      if (!name) continue;
      push("function", [{ functionResponse: { name, response: parseToolResult(m.content) } }]);
    }
  }
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

function toGeminiTools(tools) {
  const declarations = (tools || []).map((tool) => ({
    name: tool.name,
    description: tool.description || "",
    parameters: tool.inputSchema || { type: "object", properties: {} },
  }));
  return declarations.length ? [{ functionDeclarations: declarations }] : [];
}

function create(env = process.env, { fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const apiKey = env.GEMINI_API_KEY;
  if (!apiKey) return null;
  const model = env.GEMINI_MODEL || DEFAULT_MODEL;
  const maxTokens = Number(env.AGENT_MAX_TOKENS) || 4096;
  const timeoutMs = Number(env.AGENT_HTTP_TIMEOUT_MS) || 25_000;
  const apiUrl = `${API_BASE_URL}/${encodeURIComponent(model)}:generateContent`;

  async function call(body) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(apiUrl, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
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
    provider: "gemini",
    model,
    async generate({ system, messages, tools }) {
      const contents = toGeminiContents(messages);
      if (!contents.length) throw fail("MODEL_BAD_REQUEST", "no user message to send");
      const body = {
        systemInstruction: { parts: [{ text: String(system || "") }] },
        contents,
        generationConfig: { maxOutputTokens: maxTokens },
      };
      const geminiTools = toGeminiTools(tools);
      if (geminiTools.length) body.tools = geminiTools;

      let res = await call(body);
      const retryAfterHeader = res.headers && res.headers.get ? res.headers.get("retry-after") : null;
      const retryAfterSeconds = retryAfterHeader == null || retryAfterHeader === "" ? NaN : Number(retryAfterHeader);
      if ((res.status === 429 || res.status === 503) && Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0 && retryAfterSeconds <= 2) {
        await sleep(Math.max(250, retryAfterSeconds * 1000));
        res = await call(body);
      }
      let data;
      try { data = await res.json(); } catch { data = null; }
      if (!res.ok) {
        const statusCode = data && data.error && typeof data.error.status === "string" ? data.error.status : "unknown";
        throw fail(res.status === 429 || res.status === 503 ? "MODEL_BUSY" : "MODEL_ERROR", `model API error ${res.status} (${statusCode})`, { status: res.status });
      }
      const candidate = data && Array.isArray(data.candidates) ? data.candidates[0] : null;
      const parts = candidate && candidate.content && Array.isArray(candidate.content.parts) ? candidate.content.parts : null;
      if (!parts) throw fail("MODEL_BAD_RESPONSE", "model API returned an unexpected response");

      const text = parts.filter((p) => typeof p.text === "string").map((p) => p.text).join("").trim();
      const toolCalls = parts.filter((p) => p.functionCall && typeof p.functionCall.name === "string").map((p, i) => ({
        id: `gemini-${Date.now()}-${i}`,
        name: p.functionCall.name,
        args: p.functionCall.args && typeof p.functionCall.args === "object" ? p.functionCall.args : {},
      }));
      if (candidate.finishReason === "MAX_TOKENS" && toolCalls.length) throw fail("MODEL_TRUNCATED", "model response was cut off mid tool call");
      const usage = data.usageMetadata || {};
      return {
        text,
        toolCalls,
        usage: { inputTokens: Number(usage.promptTokenCount) || 0, outputTokens: Number(usage.candidatesTokenCount) || 0 },
      };
    },
  };
}

module.exports = { create, toGeminiContents, toGeminiTools, parseToolResult, API_BASE_URL, DEFAULT_MODEL };
