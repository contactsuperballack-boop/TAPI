// The Claude adapter, with a scripted fake fetch: no network, no key.
const test = require("node:test");
const assert = require("node:assert/strict");
const { create, toAnthropicMessages, toAnthropicTools, API_URL, DEFAULT_MODEL } = require("../../src/agent/models/anthropic");
const { getModel } = require("../../src/agent/modelFactory");

const KEY = "sk-ant-test-SECRET-KEY-123";
const ok = (content, extra = {}) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ content, stop_reason: "end_turn", usage: { input_tokens: 11, output_tokens: 7 }, ...extra }) });
const err = (status, body, headers = {}) => ({ ok: false, status, headers: { get: (h) => headers[h.toLowerCase()] ?? null }, json: async () => body });
function scripted(...responses) {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init, body: JSON.parse(init.body) }); const r = responses.shift(); if (r instanceof Error) throw r; if (!r) throw new Error("no scripted response"); return r; };
  return { fetchImpl, calls };
}
const model = (fx, env = {}) => create({ ANTHROPIC_API_KEY: KEY, ...env }, { fetchImpl: fx.fetchImpl, sleep: async () => {} });
const TOOLS = [{ name: "search_flights", description: "Search", inputSchema: { type: "object", properties: { origin: { type: "string" } } } }];

test("factory: off without a provider or key; unknown providers stay off; anthropic needs a key", () => {
  assert.equal(DEFAULT_MODEL, "claude-haiku-5-5");
  assert.equal(getModel({}), null);
  assert.equal(getModel({ AGENT_MODEL_PROVIDER: "something-else", ANTHROPIC_API_KEY: KEY }), null);
  assert.equal(getModel({ AGENT_MODEL_PROVIDER: "anthropic" }), null);
  const m = getModel({ AGENT_MODEL_PROVIDER: "anthropic", ANTHROPIC_API_KEY: KEY });
  assert.equal(m.provider, "anthropic");
  assert.equal(m.model, DEFAULT_MODEL);
  assert.equal(getModel({ AGENT_MODEL_PROVIDER: "anthropic", ANTHROPIC_API_KEY: KEY, AGENT_MODEL: "claude-haiku-5-5" }).model, "claude-haiku-5-5");
});

test("request: right endpoint and headers; the key is only in x-api-key; tools use input_schema", async () => {
  const fx = scripted(ok([{ type: "text", text: "hi" }]));
  await model(fx).generate({ system: "SYS", messages: [{ role: "user", content: "hello" }], tools: TOOLS });
  const c = fx.calls[0];
  assert.equal(c.url, API_URL);
  assert.equal(c.init.headers["x-api-key"], KEY);
  assert.equal(c.init.headers["anthropic-version"], "2023-06-01");
  assert.equal(c.body.model, DEFAULT_MODEL);
  assert.equal(c.body.max_tokens, 4096);
  assert.equal(c.body.system, "SYS");
  assert.deepEqual(c.body.tools[0], { name: "search_flights", description: "Search", input_schema: TOOLS[0].inputSchema });
  assert.ok(!c.init.body.includes(KEY), "key must not be in the request body");
});

test("messages: opens with a user turn, drops empty turns, merges consecutive tool results into one user turn", () => {
  const out = toAnthropicMessages([
    { role: "assistant", content: "stale leading assistant turn" },
    { role: "user", content: "find flights" },
    { role: "assistant", content: "", toolCalls: [{ id: "t1", name: "search_flights", args: { origin: "ABV" } }, { id: "t2", name: "search_flights", args: { origin: "LOS" } }] },
    { role: "tool", toolCallId: "t1", name: "search_flights", content: "{\"a\":1}" },
    { role: "tool", toolCallId: "t2", name: "search_flights", content: "{\"b\":2}" },
    { role: "assistant", content: "   " },
    { role: "assistant", content: "Here you go" },
  ]);
  assert.deepEqual(out.map((m) => m.role), ["user", "assistant", "user", "assistant"]);
  assert.deepEqual(out[1].content.map((b) => [b.type, b.id || null]), [["tool_use", "t1"], ["tool_use", "t2"]]);
  assert.deepEqual(out[2].content.map((b) => [b.type, b.tool_use_id]), [["tool_result", "t1"], ["tool_result", "t2"]]);
  assert.equal(out[3].content[0].text, "Here you go");
  assert.deepEqual(toAnthropicMessages([{ role: "assistant", content: "only me" }]), []);
});

test("response: text, tool calls (args), and token usage", async () => {
  const fx = scripted(ok([{ type: "text", text: "Looking " }, { type: "text", text: "now" }, { type: "tool_use", id: "tu1", name: "search_flights", input: { origin: "ABV" } }]));
  const r = await model(fx).generate({ system: "s", messages: [{ role: "user", content: "x" }], tools: TOOLS });
  assert.equal(r.text, "Looking now");
  assert.deepEqual(r.toolCalls, [{ id: "tu1", name: "search_flights", args: { origin: "ABV" } }]);
  assert.deepEqual(r.usage, { inputTokens: 11, outputTokens: 7 });
});

test("errors never leak the key or the response body; only status and error type surface", async () => {
  const fx = scripted(err(401, { error: { type: "authentication_error", message: `invalid key ${KEY}` } }));
  await assert.rejects(() => model(fx).generate({ system: "s", messages: [{ role: "user", content: "x" }] }), (e) => {
    assert.equal(e.code, "MODEL_ERROR"); assert.equal(e.status, 401);
    assert.match(e.message, /401 \(authentication_error\)/);
    assert.ok(!e.message.includes(KEY) && !JSON.stringify(e).includes(KEY));
    return true;
  });
});

test("rate limits: a brief retry-after is retried once; a long one fails fast as MODEL_BUSY", async () => {
  const retried = scripted(err(429, { error: { type: "rate_limit_error" } }, { "retry-after": "1" }), ok([{ type: "text", text: "after retry" }]));
  assert.equal((await model(retried).generate({ system: "s", messages: [{ role: "user", content: "x" }] })).text, "after retry");
  assert.equal(retried.calls.length, 2);
  const slow = scripted(err(429, { error: { type: "rate_limit_error" } }, { "retry-after": "30" }));
  await assert.rejects(() => model(slow).generate({ system: "s", messages: [{ role: "user", content: "x" }] }), (e) => e.code === "MODEL_BUSY");
  assert.equal(slow.calls.length, 1);
});

test("transport and shape failures are classified", async () => {
  const gen = (fx) => model(fx).generate({ system: "s", messages: [{ role: "user", content: "x" }] });
  await assert.rejects(() => gen(scripted(Object.assign(new Error("boom"), { name: "TypeError" }))), (e) => e.code === "MODEL_NETWORK");
  await assert.rejects(() => gen(scripted(Object.assign(new Error("aborted"), { name: "AbortError" }))), (e) => e.code === "TIMEOUT");
  await assert.rejects(() => gen(scripted({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ nope: 1 }) })), (e) => e.code === "MODEL_BAD_RESPONSE");
  await assert.rejects(() => gen(scripted(err(500, { error: { type: "api_error" } }))), (e) => e.code === "MODEL_ERROR" && e.status === 500);
  await assert.rejects(() => model(scripted()).generate({ system: "s", messages: [{ role: "assistant", content: "no user turn" }] }), (e) => e.code === "MODEL_BAD_REQUEST");
});

test("a reply cut off at max_tokens mid tool call is rejected; a truncated text-only reply is returned", async () => {
  const cut = scripted(ok([{ type: "tool_use", id: "t", name: "search_flights", input: { origin: "AB" } }], { stop_reason: "max_tokens" }));
  await assert.rejects(() => model(cut).generate({ system: "s", messages: [{ role: "user", content: "x" }], tools: TOOLS }), (e) => e.code === "MODEL_TRUNCATED");
  const txt = scripted(ok([{ type: "text", text: "long answer…" }], { stop_reason: "max_tokens" }));
  assert.equal((await model(txt).generate({ system: "s", messages: [{ role: "user", content: "x" }] })).text, "long answer…");
});

test("the real HTTP timeout aborts the request", async () => {
  const fetchImpl = (url, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))));
  const m = create({ ANTHROPIC_API_KEY: KEY, AGENT_HTTP_TIMEOUT_MS: "20" }, { fetchImpl, sleep: async () => {} });
  await assert.rejects(() => m.generate({ system: "s", messages: [{ role: "user", content: "x" }] }), (e) => e.code === "TIMEOUT");
});
