const test = require("node:test");
const assert = require("node:assert/strict");
const { createLetsFGOAuthService } = require("../../src/services/letsfgOAuth");

function cryptoMock() {
  const values = new Map();
  return {
    encrypt(value, context) { const key = `encrypted:${context}:${values.size}`; values.set(key, String(value)); return key; },
    decrypt(value) { if (!values.has(value)) throw new Error("missing encrypted value"); return values.get(value); },
  };
}

const env = { LETSFG_OAUTH_CLIENT_ID: "lfg_client_test", LETSFG_OAUTH_REDIRECT_URI: "https://tapi.example/v1/account/letsfg/callback", LETSFG_OAUTH_SCOPES: "flights:search" };

test("LetsFG OAuth start creates a short-lived state and PKCE authorization URL", async () => {
  let inserted;
  const db = { query: async (sql, params) => { inserted = { sql, params }; return { rows: [] }; } };
  const service = createLetsFGOAuthService({ db, fieldCrypto: cryptoMock(), env, now: () => new Date("2026-11-21T12:00:00Z"), randomBytes: (n) => Buffer.alloc(n, 7) });
  const result = await service.start({ agencyId: "agency-1", userId: "user-1" });
  const url = new URL(result.authorizationUrl);
  assert.equal(url.origin, "https://letsfg.co");
  assert.equal(url.pathname, "/connect");
  assert.equal(url.searchParams.get("client_id"), "lfg_client_test");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("scope"), "flights:search");
  assert.ok(inserted.sql.includes("INSERT INTO letsfg_oauth_states"));
  assert.equal(inserted.params[1], "agency-1");
  assert.equal(inserted.params[2], "user-1");
  assert.equal(result.expiresAt.toISOString(), "2026-11-21T12:10:00.000Z");
});

test("LetsFG OAuth callback consumes state once, exchanges PKCE code and encrypts tokens", async () => {
  const calls = [];
  const fieldCrypto = cryptoMock();
  const pending = { id: "state-1", agency_id: "agency-1", user_id: "user-1", encrypted_code_verifier: fieldCrypto.encrypt("verifier", "letsfg-oauth-state:state-1"), redirect_uri: env.LETSFG_OAUTH_REDIRECT_URI, requested_scopes: ["flights:search"] };
  const db = {
    query: async (sql, params) => { calls.push({ sql, params }); if (sql.includes("UPDATE letsfg_oauth_states")) return { rows: [pending] }; return { rows: [] }; },
    withTransaction: async (fn) => fn({ query: async (sql, params) => { calls.push({ sql, params }); if (sql.includes("SELECT id FROM letsfg_connections")) return { rows: [] }; return { rows: [] }; } }),
  };
  let tokenBody;
  const service = createLetsFGOAuthService({ db, fieldCrypto, env, now: () => new Date("2026-11-21T12:00:00Z"), fetchImpl: async (url, options) => { tokenBody = new URLSearchParams(options.body); return { ok: true, json: async () => ({ access_token: "access-secret", refresh_token: "refresh-secret", expires_in: 3600 }) }; } });
  const result = await service.complete({ code: "auth-code", state: "random-state" });
  assert.equal(result.connected, true);
  assert.equal(tokenBody.get("grant_type"), "authorization_code");
  assert.equal(tokenBody.get("code_verifier"), "verifier");
  assert.equal(tokenBody.get("redirect_uri"), env.LETSFG_OAUTH_REDIRECT_URI);
  assert.ok(calls.some((c) => c.sql.includes("INSERT INTO letsfg_connections")));
  const insert = calls.find((c) => c.sql.includes("INSERT INTO letsfg_connections"));
  assert.notEqual(insert.params[4], "access-secret");
  assert.notEqual(insert.params[5], "refresh-secret");
});

test("LetsFG OAuth refresh rotates and persists both tokens", async () => {
  const fieldCrypto = cryptoMock();
  const id = "connection-1";
  const access = fieldCrypto.encrypt("expired-access", `letsfg-connection:${id}:access`);
  const refresh = fieldCrypto.encrypt("old-refresh", `letsfg-connection:${id}:refresh`);
  const calls = [];
  const db = { query: async (sql, params) => {
    calls.push({ sql, params });
    if (sql.includes("FROM letsfg_connections")) return { rows: [{ id, status: "active", encrypted_access_token: access, encrypted_refresh_token: refresh, access_token_expires_at: new Date("2026-11-21T11:00:00Z") }] };
    return { rows: [] };
  } };
  db.withTransaction = async (fn) => fn({ query: db.query });
  let body;
  const service = createLetsFGOAuthService({ db, fieldCrypto, env, now: () => new Date("2026-11-21T12:00:00Z"), fetchImpl: async (_url, options) => { body = new URLSearchParams(options.body); return { ok: true, json: async () => ({ access_token: "new-access", refresh_token: "new-refresh", expires_in: 3600 }) }; } });
  assert.equal(await service.getAccessToken({ agencyId: "a", userId: "u" }), "new-access");
  assert.equal(body.get("grant_type"), "refresh_token");
  assert.equal(body.get("refresh_token"), "old-refresh");
  assert.ok(calls.some((c) => c.sql.includes("UPDATE letsfg_connections SET encrypted_access_token")));
});

// ---- refresh-token rotation safety (audit finding) -----------------------------------------------------------------
function rotatingWorld({ latencyMs = 15 } = {}) {
  const fieldCrypto = { encrypt: (v) => `enc(${v})`, decrypt: (v) => String(v).replace(/^enc\(|\)$/g, "") };
  let clock = Date.parse("2026-11-21T10:00:00Z");
  const row = { id: "conn1", agency_id: "a1", user_id: "u1", status: "active", encrypted_access_token: "enc(A1)", encrypted_refresh_token: "enc(R1)", access_token_expires_at: new Date(clock - 1000), granted_scopes: ["flights:search"] };
  const server = { valid: "R1", issued: 1, refreshCalls: 0 };
  const fetchImpl = async (_url, init) => {
    server.refreshCalls++;
    const p = new URLSearchParams(init.body);
    await new Promise((r) => setTimeout(r, latencyMs));
    if (p.get("refresh_token") !== server.valid) return { ok: false, status: 400, json: async () => ({ error: "invalid_grant", error_description: "refresh token already used" }) };
    server.issued++; server.valid = `R${server.issued}`;
    return { ok: true, status: 200, json: async () => ({ access_token: `A${server.issued}`, refresh_token: server.valid, expires_in: 3600 }) };
  };
  // Models the advisory lock: transactions for the same connection run one at a time.
  let chain = Promise.resolve();
  const query = async (sql, params) => {
    if (/FROM letsfg_connections WHERE agency_id/.test(sql) || /FROM letsfg_connections WHERE id=/.test(sql)) return { rows: [{ ...row }] };
    if (/SET status='reauthorization_required'/.test(sql)) { row.status = "reauthorization_required"; return { rows: [] }; }
    if (/SET encrypted_access_token=\$2/.test(sql)) { row.encrypted_access_token = params[1]; row.encrypted_refresh_token = params[2]; row.access_token_expires_at = params[3]; return { rows: [] }; }
    return { rows: [] };
  };
  const db = { query, withTransaction: (fn) => { const run = chain.then(() => fn({ query })); chain = run.catch(() => {}); return run; } };
  const service = createLetsFGOAuthService({ db, fieldCrypto, fetchImpl, now: () => new Date(clock), env });
  return { service, row, server };
}

test("LetsFG OAuth: concurrent requests with an expired token refresh ONCE and neither fails or loses the connection", async () => {
  const w = rotatingWorld();
  const out = await Promise.all([1, 2, 3, 4].map(() => w.service.getAccessToken({ agencyId: "a1", userId: "u1" })));
  assert.deepEqual(new Set(out), new Set(["A2"]));            // everyone got the same fresh token
  assert.equal(w.server.refreshCalls, 1);                      // the rotated token was never presented twice
  assert.equal(w.row.status, "active");                        // and nobody was thrown out for a non-problem
  assert.equal(w.row.encrypted_refresh_token, "enc(R2)");
});

test("LetsFG OAuth: a genuine invalid_grant still marks the connection for re-authorisation", async () => {
  const w = rotatingWorld();
  w.server.valid = "SOMETHING_ELSE";                           // the stored refresh token is really dead
  await assert.rejects(() => w.service.getAccessToken({ agencyId: "a1", userId: "u1" }), (e) => /INVALID_GRANT/.test(e.code));
  assert.equal(w.row.status, "reauthorization_required");     // the status update survives (it is not rolled back with the failed refresh)
});

test("LetsFG OAuth: a hung token endpoint is aborted instead of holding the lock forever", async () => {
  const fieldCrypto = { encrypt: (v) => v, decrypt: (v) => v };
  const row = { id: "c", status: "active", encrypted_access_token: "x", encrypted_refresh_token: "r", access_token_expires_at: new Date(0) };
  const query = async () => ({ rows: [{ ...row }] });
  const db = { query, withTransaction: (fn) => fn({ query }) };
  const hang = (_u, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))));
  const service = createLetsFGOAuthService({ db, fieldCrypto, fetchImpl: hang, now: () => new Date("2026-11-21T12:00:00Z"), env: { ...env, LETSFG_OAUTH_TIMEOUT_MS: "30" } });
  await assert.rejects(() => service.getAccessToken({ agencyId: "a", userId: "u" }), (e) => e.code === "LETSFG_OAUTH_UNREACHABLE");
});
