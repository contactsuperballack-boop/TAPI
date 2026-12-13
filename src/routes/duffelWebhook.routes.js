const express = require("express");
const crypto = require("crypto");
const db = require("../db");
const { getFieldCrypto } = require("../services/fieldCrypto");
const { verifyDuffelSignature } = require("../middleware/duffelSignature");

function createDuffelWebhookRouter({ database = db, fieldCrypto = null, env = process.env, now = () => Date.now() } = {}) {
  const router = express.Router();
  router.post("/", async (req, res, next) => {
    try {
      const raw = req.body;
      if (!Buffer.isBuffer(raw)) return res.status(400).json({ code: "RAW_WEBHOOK_BODY_REQUIRED" });
      const verification = verifyDuffelSignature(raw, req.get("X-Duffel-Signature"), env.DUFFEL_WEBHOOK_SECRET, { now });
      if (!verification.valid) return res.status(401).json({ code: "INVALID_WEBHOOK_SIGNATURE", reason: verification.reason });
      let event;
      try { event = JSON.parse(raw.toString("utf8")); } catch (_) { return res.status(400).json({ code: "INVALID_WEBHOOK_JSON" }); }
      if (!event || typeof event.id !== "string" || !event.id || typeof event.type !== "string" || !event.type || !event.data || typeof event.data !== "object") {
        return res.status(400).json({ code: "INVALID_DUFFEL_EVENT" });
      }
      const cryptoService = fieldCrypto || getFieldCrypto(env);
      const encryptedPayload = cryptoService.encrypt(raw.toString("base64"), `duffel-webhook:${event.id}`);
      const fingerprint = crypto.createHash("sha256").update(raw).digest("hex");
      const object = event.data.object || {};
      const supplierOrderId = event.type.startsWith("order_cancellation.")
        ? (object.order_id || object.order && object.order.id || event.idempotency_key)
        : (object.id || object.order_id || event.idempotency_key);
      const inserted = await database.query(
        `INSERT INTO duffel_webhook_inbox (event_id,event_type,live_mode,supplier_order_id,event_fingerprint,encrypted_payload)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
        [event.id, event.type, event.live_mode === true, supplierOrderId || null, fingerprint, encryptedPayload]
      );
      return res.status(200).json({ received: true, duplicate: inserted.rows.length === 0 });
    } catch (err) { return next(err); }
  });
  return router;
}

module.exports = createDuffelWebhookRouter();
module.exports.createDuffelWebhookRouter = createDuffelWebhookRouter;
