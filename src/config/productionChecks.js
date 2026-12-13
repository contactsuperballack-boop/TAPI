// Fail-fast configuration checks for production. Run at server start (src/server.js) and on demand
// (`npm run security:check`). Messages name the setting, never its value, so logs stay safe to share.
const { parseKeys } = require("../services/fieldCrypto");

const isHttps = (u) => /^https:\/\//i.test(String(u || ""));
const isLocal = (u) => /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(String(u || ""));

function checkProductionConfig(env = process.env) {
  const out = []; const err = (code, message) => out.push({ level: "error", code, message }); const warn = (code, message) => out.push({ level: "warn", code, message });
  if (env.NODE_ENV !== "production") return out;

  if (!env.DATABASE_URL) err("DATABASE_URL_MISSING", "DATABASE_URL is not set.");
  else if (!/sslmode=(require|verify-full|verify-ca)/i.test(env.DATABASE_URL) && !/@(localhost|127\.0\.0\.1|postgres|db)(:|\/)/i.test(env.DATABASE_URL)) warn("DATABASE_TLS_UNSET", "DATABASE_URL does not ask for TLS (add ?sslmode=require unless the database is on a private network).");

  try { const k = parseKeys(env); if (k.keys.size === 0) err("FIELD_KEY_MISSING", "FIELD_ENCRYPTION_KEYS is not set; passport numbers cannot be stored safely."); }
  catch (e) { err("FIELD_KEY_INVALID", `Field encryption key configuration is invalid (${e.code || "error"}).`); }

  if (!env.INTERNAL_SERVICE_TOKEN || String(env.INTERNAL_SERVICE_TOKEN).length < 32) err("SERVICE_TOKEN_WEAK", "INTERNAL_SERVICE_TOKEN must be set to at least 32 random characters.");
  if (!isHttps(env.PUBLIC_APP_URL)) err("PUBLIC_URL_NOT_HTTPS", "PUBLIC_APP_URL must be an https:// URL (emailed links and payment callbacks are built from it).");

  if (env.DISABLE_RATE_LIMIT === "true") err("RATE_LIMIT_DISABLED", "DISABLE_RATE_LIMIT=true is a test setting and must not be set in production.");
  if (env.LOGIN_GUARD_DISABLED === "true") err("LOGIN_GUARD_DISABLED", "LOGIN_GUARD_DISABLED=true removes sign-in lockout and must not be set in production.");

  const origins = String(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (origins.includes("*")) err("CORS_WILDCARD", "ALLOWED_ORIGINS contains *; list the exact web origins instead.");
  for (const o of origins) if (!isHttps(o) && !isLocal(o)) warn("CORS_NOT_HTTPS", "ALLOWED_ORIGINS lists a non-https origin.");

  if (env.PAYSTACK_ENABLED === "true") {
    if (!env.PAYSTACK_SECRET_KEY) err("PAYSTACK_KEY_MISSING", "PAYSTACK_ENABLED=true but PAYSTACK_SECRET_KEY is not set.");
    if (!env.PAYSTACK_WEBHOOK_SECRET) err("PAYSTACK_WEBHOOK_SECRET_MISSING", "PAYSTACK_ENABLED=true but PAYSTACK_WEBHOOK_SECRET is not set (payment webhooks could not be verified).");
    if (env.PAYSTACK_LIVE_PAYMENTS_ENABLED === "true" && /^sk_test_/.test(env.PAYSTACK_SECRET_KEY || "")) err("PAYSTACK_TEST_KEY_LIVE", "Live payments are enabled with a Paystack test key.");
    if (env.PAYSTACK_LIVE_PAYMENTS_ENABLED !== "true" && /^sk_live_/.test(env.PAYSTACK_SECRET_KEY || "")) warn("PAYSTACK_LIVE_KEY_GATED", "A Paystack live key is configured but live payments are not enabled.");
  }
  if (env.DUFFEL_ACCESS_TOKEN && !env.DUFFEL_WEBHOOK_SECRET) err("DUFFEL_WEBHOOK_SECRET_MISSING", "DUFFEL_ACCESS_TOKEN is set but DUFFEL_WEBHOOK_SECRET is not (webhooks could not be verified).");
  if (env.WHATSAPP_ACCESS_TOKEN && !env.WHATSAPP_APP_SECRET) err("WHATSAPP_APP_SECRET_MISSING", "WhatsApp is configured without WHATSAPP_APP_SECRET (inbound messages could not be verified).");

  if (env.RLS_MODE === "enforce") { if (!env.DATABASE_URL_APP) err("RLS_APP_URL_MISSING", "RLS_MODE=enforce needs DATABASE_URL_APP, the restricted tapi_app connection."); else if (env.DATABASE_URL_APP === env.DATABASE_URL) err("RLS_SAME_ROLE", "DATABASE_URL_APP must be a different, restricted role: row-level security does not apply to the table owner."); }
  else warn("RLS_OFF", "Row-level security is not enforced (RLS_MODE). The application still filters by agency, but the database is not a second wall. See docs/security/rls_roles.sql.");
  if (!env.TRUST_PROXY) warn("TRUST_PROXY_UNSET", "TRUST_PROXY is not set; assuming one proxy hop. A wrong value lets clients spoof the IP the rate limiter and lockout see.");
  if (!env.MAIL_TRANSPORT) warn("MAIL_NOT_CONFIGURED", "MAIL_TRANSPORT is not set; sign-up, verification and password reset will answer 503.");
  if ((env.RATE_LIMIT_STORE || "memory") === "memory") warn("RATE_LIMIT_PER_INSTANCE", "Rate limits are kept in memory per instance. Run one instance, or move to a shared store, before scaling out.");
  if (Number(env.SESSION_STAFF_IDLE_HOURS) > 24) warn("STAFF_IDLE_LONG", "SESSION_STAFF_IDLE_HOURS is above 24; staff sessions will stay open for a long time when unattended.");
  return out;
}

module.exports = { checkProductionConfig };
