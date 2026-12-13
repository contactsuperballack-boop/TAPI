// Public sign-up / sign-in endpoints, plus the signed-in user's own account calls.
// Mounted at /v1/account. Public routes are rate limited per IP and answer identically whether or not an
// address is already registered (see services/authService.js).
const express = require("express");
const { authenticate } = require("../middleware/auth");
const { perIpLimiter, perEmailLimiter } = require("../middleware/rateLimiter");
const { rejectUnknown } = require("../middleware/bodyGuard");
const { getAuthService } = require("../services/authContainer");
const { ApiError } = require("../domain/errors");
const { createWhatsAppIdentityService } = require("../services/whatsappIdentity");
const { createLetsFGOAuthService } = require("../services/letsfgOAuth");
const { createLetsFGMcpClient } = require("../services/letsfgMcpClient");

const router = express.Router();
const bad = (d) => new ApiError("VALIDATION_ERROR", 400, "Invalid request", d);
const str = (v, max = 200) => (typeof v === "string" && v.length <= max ? v : "");
const rawToken = (req) => (req.header("Authorization") || "").replace(/^Bearer\s+/i, "");

router.post("/signup", rejectUnknown(["email", "password", "firstName", "lastName"]), perIpLimiter({ name: "acct-signup", capacity: 5, refillPerSecond: 0.02 }), perEmailLimiter({ name: "acct-signup-email", capacity: 3, refillPerSecond: 3 / 3600 }), async (req, res, next) => {
  try {
    const b = req.body || {};
    res.status(202).json(await getAuthService().signupTraveller({ email: str(b.email), password: str(b.password, 128), firstName: str(b.firstName, 80), lastName: str(b.lastName, 80) }));
  } catch (err) { next(err); }
});

router.post("/login", rejectUnknown(["email", "password", "membershipId"]), perIpLimiter({ name: "acct-login", capacity: 10, refillPerSecond: 0.1 }), perEmailLimiter({ name: "acct-login-email", capacity: 20, refillPerSecond: 20 / 600 }), async (req, res, next) => {
  try {
    const b = req.body || {};
    res.json(await getAuthService().login({ email: str(b.email), password: str(b.password, 128), membershipId: str(b.membershipId, 64) || undefined, ip: req.ip, userAgent: req.header("User-Agent") }));
  } catch (err) { next(err); }
});

router.post("/verify-email", perIpLimiter({ name: "acct-verify", capacity: 10, refillPerSecond: 0.1 }), async (req, res, next) => {
  try { res.json(await getAuthService().verifyEmail(str(req.body && req.body.token, 200))); } catch (err) { next(err); }
});

router.post("/password-reset/request", perIpLimiter({ name: "acct-reset-req", capacity: 5, refillPerSecond: 0.02 }), perEmailLimiter({ name: "acct-reset-email", capacity: 3, refillPerSecond: 3 / 3600 }), async (req, res, next) => {
  try { res.status(202).json(await getAuthService().requestPasswordReset({ email: str(req.body && req.body.email) })); } catch (err) { next(err); }
});

router.post("/password-reset/confirm", rejectUnknown(["token", "password"]), perIpLimiter({ name: "acct-reset-confirm", capacity: 10, refillPerSecond: 0.1 }), async (req, res, next) => {
  try { const b = req.body || {}; res.json(await getAuthService().setPasswordWithToken({ token: str(b.token, 200), password: str(b.password, 128) })); } catch (err) { next(err); }
});

// --- signed-in ---
router.post("/whatsapp/link-challenge", perIpLimiter({ name: "acct-wa-link", capacity: 3, refillPerSecond: 0.02 }), authenticate, async (req, res, next) => {
  try {
    if (req.principal.type !== "session" || !req.principal.userId || req.principal.role !== "traveller") {
      throw new ApiError("FORBIDDEN", 403, "Account linking unavailable", "Sign in with a traveller account to link WhatsApp.");
    }
    const challenge = await createWhatsAppIdentityService().createLinkChallenge({
      agencyId: req.tenant.agencyId,
      userId: req.principal.userId,
    });
    // The one-time code is returned only to the authenticated account session; never log or email it.
    res.status(201).json(challenge);
  } catch (err) { next(err); }
});
// LetsFG uses its PFS OAuth lane and hosted MCP endpoint. The user approves in a browser;
// TAPI stores only encrypted bearer/refresh tokens. Initial default scope is search-only.
// LetsFG access is per PERSON: a traveller connects their own account, and a consultant connects theirs to search on a
// traveller's behalf. An agency API key has no person behind it, so it cannot hold a LetsFG connection.
function requireSessionUser(req) {
  if (req.principal.type !== "session" || !req.principal.userId) {
    throw new ApiError("FORBIDDEN", 403, "LetsFG connection unavailable", "Sign in with a personal account (not an API key) to connect LetsFG.");
  }
}
const requireTravellerSession = requireSessionUser; // kept for the existing call sites

router.post("/letsfg/connect", authenticate, perIpLimiter({ name: "acct-letsfg-connect", capacity: 5, refillPerSecond: 0.02 }), async (req, res, next) => {
  try {
    requireTravellerSession(req);
    const result = await createLetsFGOAuthService().start({ agencyId: req.tenant.agencyId, userId: req.principal.userId });
    res.status(201).json(result);
  } catch (err) { next(err); }
});

// OAuth callback is state-bound and single-use; no bearer token is returned in the redirect.
router.get("/letsfg/callback", async (req, res) => {
  res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  const base = String(process.env.PUBLIC_APP_URL || "").replace(/\/$/, "");
  try {
    await createLetsFGOAuthService().complete({ code: str(req.query.code, 2048), state: str(req.query.state, 256) });
    if (!base) return res.status(200).type("text/plain").send("LetsFG connected. You may return to TAPI.");
    return res.redirect(`${base}/app#/profile?letsfg=connected`);
  } catch (_) {
    // Never echo the OAuth callback query: it contains a short-lived authorization code and state.
    if (base) return res.redirect(`${base}/app#/profile?letsfg=error`);
    return res.status(400).type("text/plain").send("LetsFG connection could not be completed. Return to TAPI and try again.");
  }
});

router.get("/letsfg/status", authenticate, async (req, res, next) => {
  try { requireTravellerSession(req); res.json(await createLetsFGOAuthService().status({ agencyId: req.tenant.agencyId, userId: req.principal.userId })); }
  catch (err) { next(err); }
});

router.get("/letsfg/tools", authenticate, async (req, res, next) => {
  try {
    requireTravellerSession(req);
    const oauth = createLetsFGOAuthService();
    const accessToken = await oauth.getAccessToken({ agencyId: req.tenant.agencyId, userId: req.principal.userId });
    const tools = await createLetsFGMcpClient().listTools(accessToken);
    res.json({ tools });
  } catch (err) { next(err); }
});

// Capture a REAL result: runs one read-only search on the caller's own LetsFG connection and returns the raw tool output
// (clamped, never any token) so the result parser can be checked against what LetsFG really sends. Nothing is booked or paid.
router.post("/letsfg/probe-search", authenticate, perIpLimiter({ name: "acct-letsfg-probe", capacity: 3, refillPerSecond: 0.01 }), async (req, res, next) => {
  try {
    requireSessionUser(req);
    const b = req.body || {};
    if (!/^[A-Za-z]{3}$/.test(b.origin || "") || !/^[A-Za-z]{3}$/.test(b.destination || "") || !/^\d{4}-\d{2}-\d{2}$/.test(b.departDate || "")) {
      throw new ApiError("VALIDATION_ERROR", 400, "Invalid request", "origin and destination must be 3-letter IATA codes and departDate YYYY-MM-DD.");
    }
    const R = require("../services/letsfgMcpResults");
    const token = await createLetsFGOAuthService().getAccessToken({ agencyId: req.tenant.agencyId, userId: req.principal.userId });
    const mcp = createLetsFGMcpClient();
    const clamp = (v) => { const t = typeof v === "string" ? v : JSON.stringify(v); return t && t.length > 20000 ? `${t.slice(0, 20000)}…[truncated]` : t; };
    const record = (tool, args, result) => ({ tool, args, contentTypes: (result.content || []).map((c) => c.type), structured: result.structuredContent ? clamp(result.structuredContent) : null, text: clamp((result.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n")) });
    const searchArgs = { origin: b.origin.toUpperCase(), destination: b.destination.toUpperCase(), date_from: b.departDate, adults: 1, response_mode: "full", max_results: 3 };
    const first = await mcp.callTool(token, "search_flights", searchArgs);
    const steps = [record("search_flights", searchArgs, first)];
    const searchId = R.extractSearchId(R.parseMcpResult(first));
    if (searchId) {
      const resultArgs = { search_id: searchId, wait_for_all: true, response_mode: "full", max_results: 3 };
      steps.push(record("get_flight_results", resultArgs, await mcp.callTool(token, "get_flight_results", resultArgs)));
    }
    res.json({ note: "Read-only sample. Nothing was booked, held or charged. Send this output to the TAPI developers.", searchIdFound: Boolean(searchId), steps });
  } catch (err) { next(err); }
});

router.post("/letsfg/disconnect", authenticate, async (req, res, next) => {
  try { requireTravellerSession(req); res.json(await createLetsFGOAuthService().disconnect({ agencyId: req.tenant.agencyId, userId: req.principal.userId })); }
  catch (err) { next(err); }
});

router.get("/me", authenticate, (req, res) => {
  const p = req.principal;
  if (p.type !== "session") return res.json({ type: p.type, role: p.role, agencyId: p.agencyId });
  res.json({ type: "session", ...getAuthService().sessionView(p) });
});

router.post("/logout", authenticate, async (req, res, next) => {
  try {
    if (req.principal.type !== "session") throw bad("Only signed-in users have a session to end.");
    await getAuthService().logout(rawToken(req));
    res.json({ status: "signed_out" });
  } catch (err) { next(err); }
});

router.post("/logout-all", authenticate, async (req, res, next) => {
  try {
    if (req.principal.type !== "session") throw bad("Only signed-in users have sessions to end.");
    await getAuthService().logoutAll(req.principal.userId);
    res.json({ status: "signed_out_everywhere" });
  } catch (err) { next(err); }
});

router.post("/resend-verification", authenticate, perIpLimiter({ name: "acct-resend", capacity: 3, refillPerSecond: 0.01 }), async (req, res, next) => {
  try {
    if (req.principal.type !== "session") throw bad("Only signed-in users can verify an email.");
    res.status(202).json(await getAuthService().resendVerification(req.principal.userId));
  } catch (err) { next(err); }
});

module.exports = router;
