const express = require("express");
const helmet = require("helmet");
const { bodyGuard } = require("./middleware/bodyGuard");
const { responseGuard } = require("./middleware/responseGuard");
const cors = require("cors");
const { errorHandler } = require("./middleware/errorHandler");
const { requireRole, authenticate } = require("./middleware/auth");
const { perIpLimiter, perTenantLimiter, perPrincipalLimiter } = require("./middleware/rateLimiter");
const { auditMutations } = require("./middleware/auditLog");
const { requestContext } = require("./middleware/requestContext");
const { requestTimeout } = require("./middleware/requestTimeout");
const flightRoutes = require("./routes/flights.routes");
const hotelRoutes = require("./routes/hotels.routes");
const busRoutes = require("./routes/buses.routes");
const mobilityRoutes = require("./routes/mobility.routes");
const authRoutes = require("./routes/auth.routes");
const orderRoutes = require("./routes/orders.routes");
const fxRoutes = require("./routes/fx.routes");
const treasuryRoutes = require("./routes/treasury.routes");
const tripRoutes = require("./routes/trips.routes");
const accountRoutes = require("./routes/account.routes");
const staffRoutes = require("./routes/staff.routes");
const fulfilmentRoutes = require("./routes/fulfilment.routes");
const travelerRoutes = require("./routes/travelers.routes");
const paymentWebhookRoutes = require("./routes/payments.routes");
const whatsappRoutes = require("./routes/whatsapp.routes");
const duffelWebhookRoutes = require("./routes/duffelWebhook.routes");
const supportDeskRoutes = require("./routes/supportDesk.routes");
const opsRoutes = require("./routes/ops.routes");
const db = require("./db");
const path = require("path");
const { getSupplierHealth } = require("./services/supplierRegistry");
const { getPaymentProvider } = require("./services/paymentProviderRegistry");

// Fail at startup, not on the first payment request, when production payment
// configuration is missing or the mock provider has accidentally been selected.
if (process.env.PAYMENT_PROVIDER === "paystack" || process.env.NODE_ENV === "production") getPaymentProvider();
if (process.env.NODE_ENV === "production") { require("./services/internalAuth").getServiceToken(); require("./services/fieldCrypto").getFieldCrypto(); }

const app = express();
// req.ip must reflect the real client, but `true` trusts every X-Forwarded-For hop, so any client could spoof its IP and dodge the per-IP
// limiters (login brute-force guard). Trust exactly TRUST_PROXY hops (default 1: one load balancer, e.g. Render). Use 0 when exposed directly.
const trustHops = process.env.TRUST_PROXY === undefined || process.env.TRUST_PROXY === "" ? 1 : Number(process.env.TRUST_PROXY);
app.set("trust proxy", Number.isInteger(trustHops) && trustHops >= 0 ? trustHops : 1);
app.use(helmet());
app.use(cors({ origin: (process.env.ALLOWED_ORIGINS || "").split(",").filter(Boolean) }));
app.use(requestContext); // correlation ID + structured request logging (Master Spec §19), before anything else
app.use(requestTimeout(Number(process.env.REQUEST_TIMEOUT_MS) || 30_000));

app.get("/healthz", (req, res) => res.json({ status: "ok" }));
// The developer console keeps an API key in browser storage, so it is off in production unless ENABLE_DEV_CONSOLE=true.
if (process.env.NODE_ENV !== "production" || process.env.ENABLE_DEV_CONSOLE === "true") app.use("/console", express.static(path.join(__dirname, "../console")));
// TAPI Agent web UI (built with `cd web && npm run build`). Hash-routed single page, so no catch-all route needed.
// Hashed bundle files (app-XXXX.js/css, chunks/*) never change, so browsers may keep them for a year; index.html and the
// unhashed logo files are always revalidated so a deploy shows up immediately.
app.use("/app", express.static(path.join(__dirname, "../web/dist"), {
  setHeaders(res, filePath) { res.setHeader("Cache-Control", /-[A-Z0-9]{8}\.(js|css)$/.test(filePath) ? "public, max-age=31536000, immutable" : "no-cache"); },
}));

// Real readiness check (Master Spec §19: "Health/readiness endpoints") —
// distinct from /healthz (process is up) vs /readyz (dependencies are up).
// A load balancer or orchestrator should route traffic based on THIS, not
// /healthz — a process that's running but can't reach its database isn't
// ready to serve requests.
app.get("/readyz", async (req, res) => {
  try {
    await db.query("SELECT 1");
    // Sprint 2 hardening: surfaces per-supplier circuit-breaker state
    // alongside the DB check — a supplier stuck "open" is exactly the kind
    // of degraded-but-not-fully-down condition a readiness check should
    // report, even though it doesn't fail the check outright (TAPI itself
    // is still up and can still serve requests for other suppliers/verticals).
    // Public: only "ready". Supplier circuit-breaker detail is for operators (READYZ_DETAILS=true), not the internet.
    res.json(process.env.READYZ_DETAILS === "true" ? { status: "ready", database: "connected", suppliers: getSupplierHealth() } : { status: "ready" });
  } catch (err) {
    res.status(503).json({ status: "not_ready" }); // no err.message: it can contain hostnames and connection details
  }
});

// Payment webhook MUST be mounted with express.raw() and BEFORE the global
// express.json() parser below — signature verification needs the exact raw
// bytes the provider signed, not a re-serialized JSON object. Not behind
// `authenticate`: the provider calls this, not an agency; it's protected by
// signature verification instead (see routes/payments.routes.js).
app.use("/v1/payments", express.raw({ type: "application/json" }), paymentWebhookRoutes);
// Meta signs the exact wire bytes. Mount before express.json(), just like payment webhooks.
app.use("/webhooks/whatsapp", express.raw({ type: "application/json", limit: "1mb" }), whatsappRoutes);
// Duffel signs timestamp + exact raw bytes; verify and persist before JSON parsing.
app.use("/webhooks/duffel", express.raw({ type: "application/json", limit: "1mb" }), duffelWebhookRoutes);

app.use(express.json({ limit: "100kb" })); // explicit: no endpoint here needs a larger JSON body
app.use(bodyGuard());     // prototype-pollution keys, absurd nesting, runaway strings
app.use(responseGuard()); // secret-bearing field names never leave the server

// Global per-IP guard against brute-forcing API keys or hammering
// unauthenticated endpoints — runs BEFORE `authenticate`, so cycling through
// invalid keys doesn't bypass it. Generous limit; the tenant-scoped limiters
// below are the ones that actually protect expensive operations.
app.use("/v1", perIpLimiter({ name: "global-ip", capacity: 60, refillPerSecond: 2 }));

// Every /v1 route below requires agency/API-key auth + tenant scoping
// (T-020, T-021), then audits mutating requests (T-097 / Master Spec §11) —
// this applies identically whether the caller is a REST client or the MCP
// server, since MCP calls these same authenticated endpoints rather than
// reimplementing its own auth/audit story. See mcp/ directory.
// Sign-up / sign-in / verify / reset. Public (rate limited per IP inside the router); /me, /logout, /resend authenticate themselves.
app.use("/v1/account", accountRoutes);
// API-key management is admin-only: agents (non-admin staff) and travellers must not mint or revoke keys.
app.use("/v1/auth", authenticate, requireRole("admin"), perTenantLimiter({ name: "auth-keys", capacity: 10, refillPerSecond: 0.2 }), auditMutations, authRoutes);
app.use("/v1/fulfilment", authenticate, requireRole("admin", "agent"), perTenantLimiter({ name: "fulfilment", capacity: 60, refillPerSecond: 2 }), auditMutations, fulfilmentRoutes);
app.use("/v1/staff", authenticate, requireRole("admin"), perTenantLimiter({ name: "staff", capacity: 20, refillPerSecond: 1 }), auditMutations, staffRoutes);
app.use("/v1/flights", authenticate, perTenantLimiter({ name: "flights", capacity: 30, refillPerSecond: 3 }), perPrincipalLimiter({ name: "flights-person", capacity: 15, refillPerSecond: 1.5 }), auditMutations, flightRoutes);
app.use("/v1/hotels", authenticate, perTenantLimiter({ name: "hotels", capacity: 30, refillPerSecond: 3 }), perPrincipalLimiter({ name: "hotels-person", capacity: 15, refillPerSecond: 1.5 }), auditMutations, hotelRoutes);
app.use("/v1/buses", authenticate, perTenantLimiter({ name: "buses", capacity: 30, refillPerSecond: 3 }), auditMutations, busRoutes);
app.use("/v1/mobility", authenticate, perTenantLimiter({ name: "mobility", capacity: 60, refillPerSecond: 5 }), auditMutations, mobilityRoutes);
app.use("/v1/travelers", authenticate, perTenantLimiter({ name: "travelers", capacity: 30, refillPerSecond: 3 }), perPrincipalLimiter({ name: "travelers-person", capacity: 15, refillPerSecond: 1.5 }), auditMutations, travelerRoutes);
app.use("/v1/trips", authenticate, perTenantLimiter({ name: "trips", capacity: 30, refillPerSecond: 3 }), perPrincipalLimiter({ name: "trips-person", capacity: 20, refillPerSecond: 2 }), auditMutations, tripRoutes);
app.use("/v1/orders", authenticate, perTenantLimiter({ name: "orders", capacity: 20, refillPerSecond: 2 }), perPrincipalLimiter({ name: "orders-person", capacity: 10, refillPerSecond: 1 }), auditMutations, orderRoutes);
app.use("/v1/fx", authenticate, perTenantLimiter({ name: "fx-quotes", capacity: 20, refillPerSecond: 1 }), auditMutations, fxRoutes);
app.use("/v1/treasury", authenticate, requireRole("admin"), perTenantLimiter({ name: "treasury", capacity: 30, refillPerSecond: 1 }), auditMutations, treasuryRoutes);
app.use("/v1/ops", authenticate, requireRole("admin", "agent"), perTenantLimiter({ name: "ops", capacity: 60, refillPerSecond: 2 }), auditMutations, opsRoutes);
app.use("/v1/support", authenticate, requireRole("admin", "agent"), perTenantLimiter({ name: "support-desk", capacity: 120, refillPerSecond: 4 }), auditMutations, supportDeskRoutes);

app.use(errorHandler); // must be last

module.exports = app;
