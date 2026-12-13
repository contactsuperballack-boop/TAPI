const crypto = require("crypto");
const { getFieldCrypto } = require("./fieldCrypto");

const OAUTH_BASE = "https://letsfg.co";
const STATE_TTL_MS = 10 * 60 * 1000;
const ACCESS_TOKEN_SKEW_MS = 60 * 1000;
const b64u = (b) => Buffer.from(b).toString("base64url");
const hash = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const fail = (code, message, status = 400) => Object.assign(new Error(message), { code, status });

function createLetsFGOAuthService({ db = null, fieldCrypto = getFieldCrypto(), env = process.env, fetchImpl = globalThis.fetch, now = () => new Date(), randomBytes = crypto.randomBytes } = {}) {
  db = db || require("../db");
  const clientId = () => String(env.LETSFG_OAUTH_CLIENT_ID || "").trim();
  const redirectUri = () => String(env.LETSFG_OAUTH_REDIRECT_URI || "").trim();
  const scopes = () => String(env.LETSFG_OAUTH_SCOPES || "flights:search").split(/\s+/).filter(Boolean);
  const assertConfig = () => {
    if (!clientId() || !redirectUri()) throw fail("LETSFG_OAUTH_NOT_CONFIGURED", "LetsFG OAuth client ID and exact registered redirect URI must be configured.", 503);
    const allowed = new Set(["flights:search", "flights:book", "hotels:search", "hotels:book", "profile:read"]);
    if (!scopes().length || scopes().some((s) => !allowed.has(s))) throw fail("LETSFG_OAUTH_BAD_SCOPES", "LETSFG_OAUTH_SCOPES contains an unsupported scope.", 500);
  };

  async function tokenRequest(params) {
    // A token call must never hang: refresh holds a per-connection lock while it runs.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Number(env.LETSFG_OAUTH_TIMEOUT_MS) || 15000);
    let response;
    try {
      response = await fetchImpl(`${OAUTH_BASE}/developers/api/oauth/token`, {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams(params).toString(), signal: controller.signal,
      });
    } catch (err) {
      throw fail("LETSFG_OAUTH_UNREACHABLE", "Could not reach LetsFG to exchange or refresh the token.", 502);
    } finally { clearTimeout(timer); }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) {
      const error = String(data.error || `http_${response.status}`);
      throw fail(`LETSFG_OAUTH_${error.toUpperCase()}`, String(data.error_description || "LetsFG OAuth token exchange failed.").slice(0, 300), response.status >= 500 ? 502 : 400);
    }
    if (!data.access_token || !data.refresh_token) throw fail("LETSFG_OAUTH_BAD_TOKEN_RESPONSE", "LetsFG did not return both access and refresh tokens.", 502);
    return data;
  }

  async function start({ agencyId, userId }) {
    assertConfig();
    if (!agencyId || !userId) throw fail("LETSFG_OAUTH_IDENTITY_REQUIRED", "A signed-in TAPI user is required.", 401);
    const state = b64u(randomBytes(32));
    const verifier = b64u(randomBytes(32));
    const challenge = b64u(crypto.createHash("sha256").update(verifier).digest());
    const id = crypto.randomUUID();
    const encryptedVerifier = fieldCrypto.encrypt(verifier, `letsfg-oauth-state:${id}`);
    const expiresAt = new Date(now().getTime() + STATE_TTL_MS);
    await db.query(
      `INSERT INTO letsfg_oauth_states (id,agency_id,user_id,state_hash,encrypted_code_verifier,redirect_uri,requested_scopes,expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, agencyId, userId, hash(state), encryptedVerifier, redirectUri(), scopes(), expiresAt]
    );
    const url = new URL("/connect", OAUTH_BASE);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", clientId());
    url.searchParams.set("redirect_uri", redirectUri());
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", state);
    url.searchParams.set("scope", scopes().join(" "));
    return { authorizationUrl: url.toString(), expiresAt };
  }

  async function complete({ code, state }) {
    assertConfig();
    if (!code || !state || String(code).length > 2048 || String(state).length > 256) throw fail("LETSFG_OAUTH_INVALID_CALLBACK", "OAuth callback is missing its code or state.");
    const consumed = await db.query(
      `UPDATE letsfg_oauth_states SET consumed_at=$2
        WHERE state_hash=$1 AND consumed_at IS NULL AND expires_at > $2
        RETURNING id,agency_id,user_id,encrypted_code_verifier,redirect_uri,requested_scopes`, [hash(state), now()]
    );
    const pending = consumed.rows[0];
    if (!pending) throw fail("LETSFG_OAUTH_STATE_INVALID", "LetsFG authorization state is invalid, expired or already used.");
    const verifier = fieldCrypto.decrypt(pending.encrypted_code_verifier, `letsfg-oauth-state:${pending.id}`);
    const token = await tokenRequest({
      grant_type: "authorization_code", code: String(code), client_id: clientId(),
      redirect_uri: pending.redirect_uri, code_verifier: verifier, access_token_ttl: "3600",
    });
    const connectionId = crypto.randomUUID();
    const expiresAt = new Date(now().getTime() + Math.max(60, Number(token.expires_in) || 3600) * 1000);
    await db.withTransaction(async (q) => {
      const existing = (await q.query(`SELECT id FROM letsfg_connections WHERE agency_id=$1 AND user_id=$2 FOR UPDATE`, [pending.agency_id, pending.user_id])).rows[0];
      const id = existing ? existing.id : connectionId;
      const access = fieldCrypto.encrypt(token.access_token, `letsfg-connection:${id}:access`);
      const refresh = fieldCrypto.encrypt(token.refresh_token, `letsfg-connection:${id}:refresh`);
      await q.query(
        `INSERT INTO letsfg_connections (id,agency_id,user_id,oauth_client_id,encrypted_access_token,encrypted_refresh_token,access_token_expires_at,granted_scopes,status,connected_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'active',$9,$9)
         ON CONFLICT (agency_id,user_id) DO UPDATE SET oauth_client_id=EXCLUDED.oauth_client_id,
           encrypted_access_token=EXCLUDED.encrypted_access_token,encrypted_refresh_token=EXCLUDED.encrypted_refresh_token,
           access_token_expires_at=EXCLUDED.access_token_expires_at,granted_scopes=EXCLUDED.granted_scopes,
           status='active',connected_at=EXCLUDED.connected_at,updated_at=EXCLUDED.updated_at`,
        [id, pending.agency_id, pending.user_id, clientId(), access, refresh, expiresAt, pending.requested_scopes, now()]
      );
    });
    return { connected: true, agencyId: pending.agency_id, userId: pending.user_id, expiresAt };
  }

  async function getConnection({ agencyId, userId }) {
    const { rows } = await db.query(
      `SELECT id,agency_id,user_id,oauth_client_id,encrypted_access_token,encrypted_refresh_token,access_token_expires_at,granted_scopes,status,connected_at,updated_at
         FROM letsfg_connections WHERE agency_id=$1 AND user_id=$2`, [agencyId, userId]
    );
    return rows[0] || null;
  }

  const tokenStillValid = (c) => new Date(c.access_token_expires_at).getTime() > now().getTime() + ACCESS_TOKEN_SKEW_MS;

  async function getAccessToken({ agencyId, userId }) {
    const connection = await getConnection({ agencyId, userId });
    if (!connection || connection.status !== "active") throw fail("LETSFG_NOT_CONNECTED", "Connect your LetsFG account before using its MCP tools.", 409);
    if (tokenStillValid(connection)) return fieldCrypto.decrypt(connection.encrypted_access_token, `letsfg-connection:${connection.id}:access`);

    // LetsFG refresh tokens ROTATE: presenting an already-rotated token is invalid_grant and can revoke the whole grant.
    // Two concurrent requests that both find the access token expired must therefore not both refresh. Serialise per
    // connection, re-read after taking the lock (the other request may already have refreshed), and only then refresh.
    const outcome = await db.withTransaction(async (q) => {
      await q.query("SELECT pg_advisory_xact_lock(hashtext($1))", [connection.id]);
      const fresh = (await q.query(
        `SELECT id,status,encrypted_access_token,encrypted_refresh_token,access_token_expires_at FROM letsfg_connections WHERE id=$1 AND agency_id=$2`,
        [connection.id, agencyId])).rows[0];
      if (!fresh || fresh.status !== "active") return { error: fail("LETSFG_NOT_CONNECTED", "Connect your LetsFG account before using its MCP tools.", 409) };
      if (tokenStillValid(fresh)) return { token: fieldCrypto.decrypt(fresh.encrypted_access_token, `letsfg-connection:${fresh.id}:access`) };
      const refresh = fieldCrypto.decrypt(fresh.encrypted_refresh_token, `letsfg-connection:${fresh.id}:refresh`);
      let token;
      try {
        token = await tokenRequest({ grant_type: "refresh_token", refresh_token: refresh, client_id: clientId(), access_token_ttl: "3600" });
      } catch (err) { return { error: err }; } // returned, not thrown: a throw would roll back and lose the status update below
      const expiresAt = new Date(now().getTime() + Math.max(60, Number(token.expires_in) || 3600) * 1000);
      await q.query(
        `UPDATE letsfg_connections SET encrypted_access_token=$2,encrypted_refresh_token=$3,access_token_expires_at=$4,updated_at=$5 WHERE id=$1`,
        [fresh.id, fieldCrypto.encrypt(token.access_token, `letsfg-connection:${fresh.id}:access`),
          fieldCrypto.encrypt(token.refresh_token, `letsfg-connection:${fresh.id}:refresh`), expiresAt, now()]);
      return { token: token.access_token };
    });
    if (outcome.error) {
      if (String(outcome.error.code || "").includes("INVALID_GRANT")) {
        await db.query(`UPDATE letsfg_connections SET status='reauthorization_required',updated_at=$3 WHERE id=$1 AND agency_id=$2`, [connection.id, agencyId, now()]);
      }
      throw outcome.error;
    }
    return outcome.token;
  }

  async function status({ agencyId, userId }) {
    const row = await getConnection({ agencyId, userId });
    return row ? { connected: row.status === "active", status: row.status, scopes: row.granted_scopes, connectedAt: row.connected_at, accessTokenExpiresAt: row.access_token_expires_at } : { connected: false, status: "not_connected", scopes: [] };
  }

  async function disconnect({ agencyId, userId }) {
    const { rowCount } = await db.query(
      `UPDATE letsfg_connections SET status='disconnected',encrypted_access_token='',encrypted_refresh_token='',updated_at=$3 WHERE agency_id=$1 AND user_id=$2 AND status<>'disconnected'`, [agencyId, userId, now()]
    );
    return { disconnected: rowCount > 0 };
  }

  return { start, complete, getConnection, getAccessToken, status, disconnect, tokenRequest };
}

module.exports = { createLetsFGOAuthService, STATE_TTL_MS, ACCESS_TOKEN_SKEW_MS, OAUTH_BASE };
