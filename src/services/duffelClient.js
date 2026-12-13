const { Errors } = require("../domain/errors");

const DEFAULT_BASE_URL = "https://api.duffel.com";
const DEFAULT_TIMEOUT_MS = 25_000;
// Duffel advises allowing at least 130 seconds for order creation because airline systems can be slow.
const ORDER_TIMEOUT_MS = 130_000;

function validateDuffelConfig({ token, environment = "test", baseUrl = DEFAULT_BASE_URL } = {}) {
  if (!["test", "live"].includes(environment)) throw new Error("DUFFEL_ENVIRONMENT must be 'test' or 'live'.");
  if (!token || typeof token !== "string") throw new Error("DUFFEL_ACCESS_TOKEN is required when Duffel is enabled.");
  const expectedPrefix = environment === "test" ? "duffel_test_" : "duffel_live_";
  if (!token.startsWith(expectedPrefix)) throw new Error(`DUFFEL_ACCESS_TOKEN must start with ${expectedPrefix} when DUFFEL_ENVIRONMENT=${environment}.`);
  let parsed;
  try { parsed = new URL(baseUrl); } catch (_) { throw new Error("DUFFEL_BASE_URL must be a valid URL."); }
  if (parsed.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(parsed.hostname)) {
    throw new Error("DUFFEL_BASE_URL must use HTTPS.");
  }
  return { token, environment, baseUrl: baseUrl.replace(/\/$/, "") };
}

function supplierError(body, status) {
  const error = body && body.errors && body.errors[0] ? body.errors[0] : {};
  return {
    type: String(error.type || error.code || "").toLowerCase(),
    code: String(error.code || error.type || "").toLowerCase(),
    message: String(error.message || error.title || "Duffel request failed").slice(0, 300),
    status,
    requestId: error.meta && (error.meta.request_id || error.meta.requestId),
  };
}

class DuffelClient {
  constructor({ token, environment = "test", baseUrl = DEFAULT_BASE_URL, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {}) {
    const config = validateDuffelConfig({ token, environment, baseUrl });
    if (typeof fetchImpl !== "function") throw new Error("A Fetch-compatible implementation is required.");
    this.token = config.token;
    this.environment = config.environment;
    this.baseUrl = config.baseUrl;
    this.timeoutMs = Number(timeoutMs) || DEFAULT_TIMEOUT_MS;
    this.fetch = fetchImpl;
  }

  async request(method, path, body, { timeoutMs, idempotencyKey } = {}) {
    const controller = new AbortController();
    const timeout = Number(timeoutMs) || this.timeoutMs;
    const timer = setTimeout(() => controller.abort(), timeout);
    const headers = {
      Authorization: `Bearer ${this.token}`,
      "Duffel-Version": "v2",
      Accept: "application/json",
      "Content-Type": "application/json",
    };
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    let response;
    let text;
    try {
      response = await this.fetch(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      // Keep the deadline active through body consumption, not just until response headers arrive.
      text = await response.text();
    } catch (err) {
      if (controller.signal.aborted || (err && (err.name === "AbortError" || err.name === "TimeoutError"))) {
        throw Errors.SupplierTimeout(`Duffel request timed out after ${timeout}ms.`);
      }
      throw Errors.SupplierUnavailable("Duffel network request failed; the supplier response could not be verified.");
    } finally {
      clearTimeout(timer);
    }

    let parsed;
    try { parsed = text ? JSON.parse(text) : {}; }
    catch (_) { throw Errors.SupplierUnavailable(`Duffel returned an unreadable response (HTTP ${response.status}).`); }

    if (!response.ok) {
      const e = supplierError(parsed, response.status);
      if (response.status === 429 || e.type === "rate_limit_error") {
        const err = new Error("Duffel rate limit reached. Retry later.");
        err.code = "SUPPLIER_RATE_LIMITED";
        err.status = 429;
        err.retryAfter = response.headers && response.headers.get ? response.headers.get("retry-after") : null;
        throw err;
      }
      if (response.status >= 400 && response.status < 500 && response.status !== 408) {
        const err = new Error(`Duffel rejected the request (${e.type || response.status}): ${e.message}`);
        err.code = "SUPPLIER_REJECTED";
        err.httpStatus = response.status;
        err.supplierCode = e.code;
        err.requestId = e.requestId || (response.headers && response.headers.get && response.headers.get("x-request-id")) || null;
        throw err;
      }
      throw Errors.SupplierUnavailable(`Duffel returned HTTP ${response.status}; the request outcome may require reconciliation.`);
    }

    if (parsed && parsed.data !== undefined) {
      const data = parsed.data;
      // Preserve pagination metadata for list endpoints without exposing the response envelope.
      if (data && typeof data === "object" && parsed.meta) data.meta = parsed.meta;
      return data;
    }
    return parsed;
  }
}

module.exports = { DuffelClient, validateDuffelConfig, DEFAULT_BASE_URL, DEFAULT_TIMEOUT_MS, ORDER_TIMEOUT_MS };
