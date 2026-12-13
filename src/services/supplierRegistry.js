// One entry per configured supplier. LetsFG MCP remains the default search-only
// supplier; Duffel is opt-in and test-only. Its simulated booking path requires
// DUFFEL_TEST_BOOKING_ENABLED=true; live booking remains locked behind payment,
// treasury, account and route-coverage gates.
//
// Construction is LAZY and memoized — fixes a confirmed bug: adapters used
// to be constructed eagerly at module load, unconditionally. Their
// constructors throw synchronously if required env vars are missing (e.g.
// PFS mode with no bearer token), which meant simply requiring app.js
// crashed for any test — or any request — that had nothing to do with
// suppliers at all, purely because LetsFG credentials weren't set. Now a
// supplier is only constructed the first time something actually asks for
// it, and misconfiguration surfaces as a proper 503 ApiError on that
// specific request, not a process crash on module load.
const { LetsFGAdapter } = require("./adapters/letsfgAdapter");
const { LetsFGHotelAdapter } = require("./adapters/letsfgHotelAdapter");
const { NigerianDomesticAdapter } = require("./adapters/nigerianDomesticAdapter");
const { TiqwaAdapter } = require("./adapters/tiqwaAdapter");
const { DuffelFlightAdapter } = require("./adapters/duffelFlightAdapter");
const { assertFlightSupplier } = require("./flightSupplier.interface");
const { Errors } = require("../domain/errors");

let _letsfg = null;
let _letsfgHotel = null;
let _ngDomestic = null;
let _tiqwa = null;
let _duffel = null;
let _mockBus = null;

// Flight supplier codes this build knows about. A code being known does not make
// it usable: scaffolds are gated behind explicit env flags below.
const KNOWN_FLIGHT_SUPPLIERS = ["letsfg", "letsfg_mcp", "ng_domestic", "tiqwa", "duffel"];
let _letsfgMcp = null;

/** The supplier new flight searches run against. Override with FLIGHT_SUPPLIER_CODE. */
function defaultFlightSupplierCode() {
  // Default: LetsFG over MCP (each traveller's own connection, search-only). The legacy Developer API is used only if an
  // operator explicitly enables it for a controlled migration environment.
  const code = process.env.FLIGHT_SUPPLIER_CODE || (process.env.LETSFG_LEGACY_DEVELOPER_API_ENABLED === "true" ? "letsfg" : "letsfg_mcp");
  if (!KNOWN_FLIGHT_SUPPLIERS.includes(code)) {
    throw Errors.SupplierNotConfigured(`FLIGHT_SUPPLIER_CODE '${code}' is not a known flight supplier (${KNOWN_FLIGHT_SUPPLIERS.join(", ")}).`);
  }
  return code;
}

/** Validated accessor: every adapter handed out is checked against the FlightSupplier contract once. */
function getSupplier(code) {
  const adapter = _getSupplierUnchecked(code);
  if (!adapter.__contractChecked) {
    try { assertFlightSupplier(adapter, `flight supplier '${code}'`); } catch (err) { throw Errors.SupplierNotConfigured(err.message); }
    Object.defineProperty(adapter, "__contractChecked", { value: true });
  }
  return adapter;
}

function _getSupplierUnchecked(code) {
  if (code === "duffel") {
    if (process.env.DUFFEL_ENABLED !== "true") throw Errors.SupplierNotConfigured("Duffel is disabled. Set DUFFEL_ENABLED=true only after configuring a Duffel test token.");
    if ((process.env.DUFFEL_ENVIRONMENT || "test") !== "test") throw Errors.SupplierNotConfigured("Duffel live mode is locked until account eligibility, route coverage, payment, treasury and test-mode booking gates are signed off.");
    if (!_duffel) {
      try {
        _duffel = new DuffelFlightAdapter({
        token: process.env.DUFFEL_ACCESS_TOKEN,
        environment: process.env.DUFFEL_ENVIRONMENT || "test",
        baseUrl: process.env.DUFFEL_BASE_URL,
        timeoutMs: Number(process.env.DUFFEL_REQUEST_TIMEOUT_MS) || 25_000,
        allowTestBooking: process.env.DUFFEL_TEST_BOOKING_ENABLED === "true",
        passengerSecretResolver: async ({ travelerIds, agencyId }) => {
          const { Travelers } = require("../repositories");
          return Travelers.getDuffelBookingDetails(travelerIds, agencyId);
        },
      });
      } catch (err) {
        throw Errors.SupplierNotConfigured(`Duffel adapter misconfigured: ${err.message}`);
      }
    }
    return _duffel;
  }
  if (code === "letsfg_mcp") {
    if (process.env.LETSFG_MCP_SEARCH_ENABLED === "false") throw Errors.SupplierNotConfigured("LetsFG MCP search is switched off (LETSFG_MCP_SEARCH_ENABLED=false).");
    if (!_letsfgMcp) {
      // Lazy requires: the OAuth service pulls in the database layer, which the registry must not load at import time.
      const { createLetsFGOAuthService } = require("./letsfgOAuth");
      const { createLetsFGMcpClient } = require("./letsfgMcpClient");
      const { LetsFGMcpFlightAdapter } = require("./adapters/letsfgMcpFlightAdapter");
      _letsfgMcp = new LetsFGMcpFlightAdapter({ oauth: createLetsFGOAuthService(), mcp: createLetsFGMcpClient() });
    }
    return _letsfgMcp;
  }
  if (code !== "letsfg") {
    if (code === "tiqwa" && process.env.TIQWA_ENABLED === "true") {
      // Scaffold: every method throws until Tiqwa's API is verified and contracted. See tiqwaAdapter.js.
      _tiqwa = _tiqwa || new TiqwaAdapter({ baseUrl: process.env.TIQWA_BASE_URL });
      return _tiqwa;
    }
    if (code === "ng_domestic" && process.env.DOMESTIC_SUPPLIER_ENABLED === "true") {
      // See nigerianDomesticAdapter.js — this flag removes the registry
      // guard only; every method on the adapter itself still throws
      // NOT_READY. There is no env var that makes this a real integration.
      _ngDomestic = _ngDomestic || new NigerianDomesticAdapter();
      return _ngDomestic;
    }
    throw Errors.SupplierNotConfigured(`Unknown flight supplier: ${code}`);
  }
  if (!_letsfg) {
    // The historical adapter uses the paid Developer API product. LetsFG's current
    // agent guide directs agents to PFS OAuth/MCP instead; keep legacy access off
    // unless an operator explicitly enables a controlled migration environment.
    if (process.env.LETSFG_LEGACY_DEVELOPER_API_ENABLED !== "true") {
      throw Errors.SupplierNotConfigured("LetsFG legacy Developer API access is disabled. Connect a traveller through the PFS OAuth/MCP flow; supplier search mapping remains gated on live MCP tool-schema verification and the TAPI payment-ownership decision.");
    }
    try {
      _letsfg = new LetsFGAdapter({
        authMode: process.env.LETSFG_AUTH_MODE || "developer",
        bearerToken: process.env.LETSFG_BEARER_TOKEN,
        apiKey: process.env.LETSFG_API_KEY,
        baseUrl: process.env.LETSFG_BASE_URL,
        environment: process.env.LETSFG_ENVIRONMENT || "production",
      });
    } catch (err) {
      throw Errors.SupplierNotConfigured(`LetsFG flight adapter misconfigured: ${err.message}`);
    }
  }
  return _letsfg;
}

function getBusSupplier(code = process.env.BUS_SUPPLIER_CODE || "mock_bus") {
  if (code === "mock_bus") {
    if (!_mockBus) {
      const { MockBusAdapter } = require("./adapters/mockBusAdapter");
      _mockBus = new MockBusAdapter();
    }
    return _mockBus;
  }
  throw Errors.SupplierNotConfigured(`Unknown bus supplier: ${code}`);
}

function getHotelSupplier(code) {
  if (code !== "letsfg") {
    throw Errors.SupplierNotConfigured(`Unknown hotel supplier: ${code}`);
  }
  if (!_letsfgHotel) {
    if (process.env.LETSFG_LEGACY_DEVELOPER_API_ENABLED !== "true") {
      throw Errors.SupplierNotConfigured("LetsFG hotel Developer API access is disabled. PFS/MCP hotel tool schemas and connected-account payment requirements must be verified before enabling hotel search.");
    }
    // Historical Developer API hotel adapter. Current LetsFG PFS guidance says
    // the same OAuth Bearer token can access hotels; MCP tool mapping is pending.
    if ((process.env.LETSFG_ENVIRONMENT || "production") === "sandbox") {
      throw Errors.SupplierNotConfigured("LetsFG hotel search is disabled in sandbox: LetsFG does not document a hotel sandbox, and this configuration blocks live hotel calls.");
    }
    if (!process.env.LETSFG_API_KEY) {
      throw Errors.SupplierNotConfigured("Legacy hotel Developer API adapter requires LETSFG_API_KEY; use the PFS OAuth/MCP connection for current agent access.");
    }
    try {
      _letsfgHotel = new LetsFGHotelAdapter({
        authMode: "developer",
        apiKey: process.env.LETSFG_API_KEY,
        baseUrl: process.env.LETSFG_BASE_URL,
        environment: process.env.LETSFG_ENVIRONMENT || "production",
      });
    } catch (err) {
      throw Errors.SupplierNotConfigured(`LetsFG hotel adapter misconfigured: ${err.message}`);
    }
  }
  return _letsfgHotel;
}

// Sprint 2 hardening: exposes circuit-breaker state for /readyz. Only
// reports on suppliers actually constructed so far in this process (lazy
// construction, see comment above) — a supplier nothing has called yet
// simply won't appear, which is accurate: there's no health signal for it
// yet, not a false "healthy".
function getSupplierHealth() {
  const health = {};
  if (_letsfg) health.letsfg_flights = _letsfg.client.breaker.getStatus();
  if (_letsfgHotel) health.letsfg_hotels = _letsfgHotel.client.breaker.getStatus();
  return health;
}

module.exports = { KNOWN_FLIGHT_SUPPLIERS, defaultFlightSupplierCode, getSupplier, getHotelSupplier, getBusSupplier, getSupplierHealth };
