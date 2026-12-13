const crypto = require("crypto");
const { PaymentProvider } = require("../paymentProvider.interface");
const { toMinor, fromMinor } = require("../../domain/money");

class PaystackPaymentProvider extends PaymentProvider {
  constructor({ secretKey, webhookSecret, baseUrl = "https://api.paystack.co", fetchImpl = global.fetch, now = () => Date.now(), timeoutMs = 15000 } = {}) {
    super();
    this.secretKey = secretKey || "";
    this.webhookSecret = webhookSecret || "";
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.fetch = fetchImpl;
    this.now = now;
    this.timeoutMs = timeoutMs;
    this.code = "paystack";
    if (typeof this.fetch !== "function") throw new Error("Paystack requires a Fetch implementation (Node 18+).");
  }

  // Paystack charges immediately. It does not provide the authorise/capture/void
  // lifecycle required by the generic manual-capture path.
  get capabilities() { return { authorizeCapture: false, partialCapture: false, partialRefund: true, void: false }; }

  _assertConfigured() {
    if (!this.secretKey || !/^sk_(test|live)_/.test(this.secretKey)) throw new Error("PAYSTACK_SECRET_KEY must be a Paystack test or live secret key.");
  }

  async _request(method, path, body) {
    this._assertConfigured();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response;
    try {
      response = await this.fetch(`${this.baseUrl}${path}`, {
        method,
        headers: { Authorization: `Bearer ${this.secretKey}`, "Content-Type": "application/json", Accept: "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
      });
      const text = await response.text();
      let payload;
      try { payload = text ? JSON.parse(text) : {}; } catch (_) { throw new Error("Paystack returned a non-JSON response."); }
      if (!response.ok || payload.status === false) {
        const error = new Error(payload.message || `Paystack request failed (${response.status}).`);
        error.httpStatus = response.status;
        error.definitive = response.status >= 400 && response.status < 500 && response.status !== 409;
        error.providerCode = payload.code || null;
        throw error;
      }
      return payload.data;
    } catch (err) {
      if (err.name === "AbortError") {
        const timeout = new Error(`Paystack ${method} ${path} timed out; outcome may be unknown.`);
        timeout.definitive = false;
        throw timeout;
      }
      if (err.httpStatus !== undefined) throw err;
      err.definitive = false;
      throw err;
    } finally { clearTimeout(timer); }
  }

  async createCheckout({ orderId, amount, currency, idempotencyKey, customerEmail, callbackUrl }) {
    if (currency !== "NGN") throw new Error(`Paystack checkout is configured for NGN only; received ${currency}. Create and approve an NGN customer quote first.`);
    if (!customerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) throw new Error("A valid customer email is required for Paystack checkout.");
    const amountMinor = toMinor(amount, "NGN");
    if (amountMinor <= 0) throw new Error("Paystack checkout amount must be positive.");
    // Stable reference allows an operator to reconcile an ambiguous initialize
    // request. Paystack documents uniqueness for transaction references; we do
    // not claim a generic provider idempotency header exists.
    const digest = crypto.createHash("sha256").update(String(idempotencyKey)).digest("hex").slice(0, 40);
    const reference = `TAPI-${digest}`;
    let data;
    try {
      data = await this._request("POST", "/transaction/initialize", {
        email: customerEmail,
        amount: amountMinor,
        currency: "NGN",
        reference,
        ...(callbackUrl ? { callback_url: callbackUrl } : {}),
        metadata: { tapi_order_id: orderId, tapi_payment_key_hash: digest },
      });
    } catch (err) {
      if (err.definitive !== true || /duplicate.*reference/i.test(err.message || "")) {
        err.providerRef = reference;
        err.definitive = false;
      }
      throw err;
    }
    if (!data || data.reference !== reference || !data.authorization_url) {
      const err = new Error("Paystack initialize response did not contain the expected reference and authorization URL; reconcile before retrying.");
      err.providerRef = reference; err.definitive = false; throw err;
    }
    return { providerRef: reference, checkoutUrl: data.authorization_url, status: "pending", accessCode: data.access_code };
  }

  verifyWebhookSignature(rawBody, headers) {
    if (!Buffer.isBuffer(rawBody)) return false;
    const h = Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    const modern = h["paystack-signature"];
    if (modern && this.webhookSecret) {
      const parts = String(modern).split(",").map((x) => x.trim());
      const timestamp = parts.find((x) => x.startsWith("t="))?.slice(2);
      const signatures = parts.filter((x) => x.startsWith("v1=")).map((x) => x.slice(3).split(":").slice(1).join(":"));
      const seconds = Number(timestamp);
      if (!Number.isSafeInteger(seconds) || Math.abs(Math.floor(this.now() / 1000) - seconds) > 300) return false;
      const expected = crypto.createHmac("sha512", this.webhookSecret).update(`${timestamp}.`).update(rawBody).digest();
      return signatures.some((hex) => {
        if (!/^[a-f0-9]{128}$/.test(hex)) return false;
        const supplied = Buffer.from(hex, "hex");
        return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
      });
    }
    // Backward compatibility while the dashboard signing secret is being
    // enabled. Prefer Paystack-Signature (whsec_) once it is available.
    const legacy = h["x-paystack-signature"];
    if (!legacy || !this.secretKey || !/^[a-f0-9]{128}$/.test(String(legacy))) return false;
    const expected = crypto.createHmac("sha512", this.secretKey).update(rawBody).digest();
    const supplied = Buffer.from(String(legacy), "hex");
    return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
  }

  parseWebhookEvent(rawBody) {
    const event = JSON.parse(rawBody.toString("utf8"));
    const data = event && event.data || {};
    const type = String(event && event.event || "");
    const result = {
      eventType: type,
      providerRef: data.reference || (data.transaction && data.transaction.reference) || null,
      refundReference: data.reference || null,
      status: "ignored",
      amount: Number.isSafeInteger(data.amount) ? fromMinor(data.amount, data.currency || "NGN") : null,
      amountMinor: Number.isSafeInteger(data.amount) ? data.amount : null,
      currency: data.currency || (data.transaction && data.transaction.currency) || null,
      eventId: `${type}:${data.id || data.reference || "unknown"}`,
    };
    if (type === "charge.success") result.status = "captured";
    else if (type === "charge.failed") result.status = "failed";
    else if (type === "refund.processed") result.status = "refund_processed";
    else if (type === "refund.failed") result.status = "refund_failed";
    else if (type === "refund.pending" || type === "refund.processing") result.status = "refund_pending";
    return result;
  }

  async verifyTransaction(reference) {
    const data = await this._request("GET", `/transaction/verify/${encodeURIComponent(reference)}`);
    return {
      providerRef: data.reference,
      status: data.status,
      amountMinor: data.amount,
      amount: fromMinor(data.amount, data.currency),
      currency: data.currency,
      transactionId: data.id,
    };
  }

  getRefundReference(idempotencyKey) {
    const refundDigest = crypto.createHash("sha256").update(String(idempotencyKey)).digest("hex").slice(0, 40);
    return `TAPIREF-${refundDigest}`;
  }

  async refund({ providerRef, amount, amountMinor, idempotencyKey }) {
    if (!providerRef) throw new Error("Paystack refund requires the original transaction reference.");
    const refundReference = this.getRefundReference(idempotencyKey);
    const minor = amountMinor == null ? toMinor(amount, "NGN") : amountMinor;
    try {
      const data = await this._request("POST", "/refund", {
        transaction: providerRef,
        amount: minor,
        reference: refundReference,
        currency: "NGN",
        merchant_note: `TAPI refund ${refundReference}`,
      });
      return { status: String(data.status || "pending").toLowerCase(), providerRef, refundReference: data.reference || refundReference, refundedMinor: data.amount, currency: data.currency || "NGN" };
    } catch (err) {
      err.refundReference = refundReference;
      err.providerRef = providerRef;
      if (err.httpStatus !== 409) throw err;
      // Paystack documents that a reused refund reference returns 409 and
      // directs callers to GET /refund?reference=...; retrieve, never create
      // a second refund with a fresh reference on an ambiguous retry.
      const query = await this._request("GET", `/refund?reference=${encodeURIComponent(refundReference)}`);
      const existing = Array.isArray(query) ? query.find((r) => String(r.reference).toLowerCase() === refundReference.toLowerCase()) : null;
      if (!existing) { const e = new Error("Paystack reported a duplicate refund reference but the existing refund could not be retrieved."); e.definitive = false; throw e; }
      return { status: String(existing.status || "pending").toLowerCase(), providerRef, refundReference: existing.reference, refundedMinor: existing.amount, currency: existing.currency || "NGN", alreadyExists: true };
    }
  }
}

module.exports = { PaystackPaymentProvider };
