// Gemini adapter tests use a scripted fetch: no network or real API key required.
const test = require("node:test");
const assert = require("node:assert/strict");
const { create, toGeminiContents, toGeminiTools, API_BASE_URL, DEFAULT_MODEL } = require("../../src/agent/models/gemini");
const { getModel } = require("../../src/agent/modelFactory");
const { runAgentTurn } = require("../../src/agent/agentLoop");

const KEY = "AIzaSy-test-SECRET-KEY-123";
const ok = (parts, extra = {}) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ candidates: [{ content: { parts }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 13, candidatesTokenCount: 8 }, ...extra }) });
const err = (status, body, headers = {}) => ({ ok: false, status, headers: { get: (h) => headers[h.toLowerCase()] ?? null }, json: async () => body });
function scripted(...responses) {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); const r = responses.shift(); if (r instanceof Error) throw r; if (!r) throw new Error("no scripted response"); return r; };
  return { fetchImpl, calls };
}
const model = (fx, env = {}) => create({ GEMINI_API_KEY: KEY, ...env }, { fetchImpl: fx.fetchImpl, sleep: async () => {} });
const TOOLS = [{ name: "search_flights", description: "Search flights", inputSchema: { type: "object", properties: { origin: { type: "string" } }, required: ["origin"] } }];

test("factory: Gemini is off without provider/key and requires explicit free-tier data-use acknowledgement", () => {
  assert.equal(DEFAULT_MODEL, "gemini-3.8-flash");
  assert.equal(getModel({}), null);
  assert.equal(getModel({ AGENT_MODEL_PROVIDER: "gemini", GEMINI_API_KEY: KEY }), null);
  assert.equal(getModel({ AGENT_MODEL_PROVIDER: "gemini", GEMINI_FREE_TIER_DATA_USE_ACKNOWLEDGED: "true" }), null);
  const m = getModel({ AGENT_MODEL_PROVIDER: "gemini", GEMINI_API_KEY: KEY, GEMINI_FREE_TIER_DATA_USE_ACKNOWLEDGED: "true" });
  assert.equal(m.provider, "gemini");
  assert.equal(m.model, DEFAULT_MODEL);
  assert.equal(getModel({ AGENT_MODEL_PROVIDER: "gemini", GEMINI_API_KEY: KEY, GEMINI_FREE_TIER_DATA_USE_ACKNOWLEDGED: "true", GEMINI_MODEL: "gemini-3.8-flash" }).model, "gemini-3.8-flash");
  assert.equal(getModel({ AGENT_MODEL_PROVIDER: "unsupported", GEMINI_API_KEY: KEY }), null);
});

test("request: uses Gemini REST endpoint, x-goog-api-key header, system instruction and function declarations", async () => {
  const fx = scripted(ok([{ text: "Hi there" }]));
  await model(fx).generate({ system: "SYSTEM", messages: [{ role: "user", content: "hello" }], tools: TOOLS });
  const c = fx.calls[0];
  assert.equal(c.url, `${API_BASE_URL}/${DEFAULT_MODEL}:generateContent`);
  assert.equal(c.init.headers["x-goog-api-key"], KEY);
  assert.ok(!c.init.body.includes(KEY));
  assert.deepEqual(c.body.systemInstruction, { parts: [{ text: "SYSTEM" }] });
  assert.deepEqual(c.body.tools[0].functionDeclarations[0], { name: "search_flights", description: "Search flights", parameters: TOOLS[0].inputSchema });
  assert.equal(c.body.generationConfig.maxOutputTokens, 4096);
});

test("history conversion: user/model/function roles and consecutive tool results are represented safely", () => {
  const out = toGeminiContents([
    { role: "assistant", content: "stale leading assistant" },
    { role: "user", content: "find flights" },
    { role: "assistant", content: "Searching", toolCalls: [{ id: "c1", name: "search_flights", args: { origin: "ABV" } }] },
    { role: "tool", toolCallId: "c1", name: "search_flights", content: '{"offers":[]}' },
    { role: "tool", toolCallId: "c2", name: "search_flights", content: '{"offers":[1]}' },
    { role: "assistant", content: "Done" },
  ]);
  assert.deepEqual(out.map((m) => m.role), ["user", "model", "function", "model"]);
  assert.deepEqual(out[1].parts, [{ text: "Searching" }, { functionCall: { name: "search_flights", args: { origin: "ABV" } } }]);
  assert.equal(out[2].parts.length, 2);
  assert.deepEqual(out[2].parts[0].functionResponse, { name: "search_flights", response: { offers: [] } });
  assert.deepEqual(toGeminiTools([]), []);
});

test("response: extracts text, function calls and token usage", async () => {
  const fx = scripted(ok([{ text: "Searching " }, { text: "now" }, { functionCall: { name: "search_flights", args: { origin: "ABV" } } }]));
  const r = await model(fx).generate({ system: "s", messages: [{ role: "user", content: "x" }], tools: TOOLS });
  assert.equal(r.text, "Searching now");
  assert.equal(r.toolCalls.length, 1);
  assert.equal(r.toolCalls[0].name, "search_flights");
  assert.deepEqual(r.toolCalls[0].args, { origin: "ABV" });
  assert.deepEqual(r.usage, { inputTokens: 13, outputTokens: 8 });
});

test("errors never expose API key or provider response body; short retry-after is retried once", async () => {
  const retried = scripted(err(429, { error: { status: "RESOURCE_EXHAUSTED", message: `bad ${KEY}` } }, { "retry-after": "1" }), ok([{ text: "recovered" }]));
  assert.equal((await model(retried).generate({ system: "s", messages: [{ role: "user", content: "x" }] })).text, "recovered");
  assert.equal(retried.calls.length, 2);
  const failed = scripted(err(401, { error: { status: "UNAUTHENTICATED", message: `bad ${KEY}` } }));
  await assert.rejects(() => model(failed).generate({ system: "s", messages: [{ role: "user", content: "x" }] }), (e) => {
    assert.equal(e.code, "MODEL_ERROR");
    assert.match(e.message, /401 \(UNAUTHENTICATED\)/);
    assert.ok(!e.message.includes(KEY) && !JSON.stringify(e).includes(KEY));
    return true;
  });
  const busy = scripted(err(429, { error: { status: "RESOURCE_EXHAUSTED" } }));
  await assert.rejects(() => model(busy).generate({ system: "s", messages: [{ role: "user", content: "x" }] }), (e) => e.code === "MODEL_BUSY");
});

test("transport, malformed responses and truncated function calls fail closed", async () => {
  const gen = (fx) => model(fx).generate({ system: "s", messages: [{ role: "user", content: "x" }] });
  await assert.rejects(() => gen(scripted(Object.assign(new Error("boom"), { name: "TypeError" }))), (e) => e.code === "MODEL_NETWORK");
  await assert.rejects(() => gen(scripted({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ candidates: [] }) })), (e) => e.code === "MODEL_BAD_RESPONSE");
  const cut = scripted({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ candidates: [{ content: { parts: [{ functionCall: { name: "search_flights", args: {} } }] }, finishReason: "MAX_TOKENS" }] }) });
  await assert.rejects(() => model(cut).generate({ system: "s", messages: [{ role: "user", content: "x" }], tools: TOOLS }), (e) => e.code === "MODEL_TRUNCATED");
});

test("request timeout aborts the Gemini HTTP request", async () => {
  const fetchImpl = (url, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))));
  const m = create({ GEMINI_API_KEY: KEY, AGENT_HTTP_TIMEOUT_MS: "20" }, { fetchImpl, sleep: async () => {} });
  await assert.rejects(() => m.generate({ system: "s", messages: [{ role: "user", content: "x" }] }), (e) => e.code === "TIMEOUT");
});


test("provider-neutral agent loop completes a Gemini function-call round trip", async () => {
  const fx = scripted(
    ok([{ functionCall: { name: "search_flights", args: { origin: "ABV", destination: "LOS", departDate: "2026-12-10" } } }]),
    ok([{ text: "I found one option. It is an estimate, not a booking." }]),
  );
  const m = model(fx);
  let searches = 0;
  const out = await runAgentTurn({
    model: m,
    toolSpecs: TOOLS,
    handlers: { search_flights: async (args) => { searches++; return { status: "completed", offers: [{ offerId: "off1", ...args }] }; } },
    userMessage: "Find a flight from ABV to LOS on 2026-12-10",
  });
  assert.equal(out.degraded, false);
  assert.match(out.text, /estimate, not a booking/);
  assert.equal(searches, 1);
  assert.equal(fx.calls.length, 2);
  assert.equal(fx.calls[1].body.contents.at(-1).role, "function");
  assert.deepEqual(fx.calls[1].body.contents.at(-1).parts[0].functionResponse.response.status, "completed");
});
