const express = require("express");
const crypto = require("crypto");
const defaultDb = require("../db");
const { getFieldCrypto } = require("../services/fieldCrypto");
const { whatsappSignature } = require("../middleware/whatsappSignature");

function createWhatsAppRouter({ db = defaultDb, fieldCrypto = null, env = process.env } = {}) {
  const router = express.Router();
  const verifyToken = () => env.WHATSAPP_VERIFY_TOKEN;

  router.get("/", (req, res) => {
    const mode = req.query["hub.mode"];
    const token = req.query["hub.verify_token"];
    const challenge = req.query["hub.challenge"];
    if (mode !== "subscribe" || !verifyToken() || token !== verifyToken() || typeof challenge !== "string") {
      return res.sendStatus(403);
    }
    return res.status(200).type("text/plain").send(challenge);
  });

  router.post("/", whatsappSignature({ secret: () => env.WHATSAPP_APP_SECRET }), async (req, res, next) => {
    try {
      if (!Buffer.isBuffer(req.body)) return res.status(400).json({ code: "RAW_WEBHOOK_BODY_REQUIRED" });
      try { JSON.parse(req.body.toString("utf8")); } catch (_) {
        return res.status(400).json({ code: "INVALID_WEBHOOK_JSON" });
      }
      const fingerprint = crypto.createHash("sha256").update(req.body).digest("hex");
      const id = crypto.randomUUID();
      const cryptoService = fieldCrypto || getFieldCrypto();
      const encryptedPayload = cryptoService.encrypt(req.body.toString("base64"), `whatsapp-webhook:${id}`);
      const result = await db.query(
        `INSERT INTO whatsapp_webhook_inbox (id, event_fingerprint, encrypted_payload)
         VALUES ($1,$2,$3) ON CONFLICT (event_fingerprint) DO NOTHING RETURNING id`,
        [id, fingerprint, encryptedPayload]
      );
      return res.status(200).json({ received: true, duplicate: result.rows.length === 0 });
    } catch (err) { return next(err); }
  });

  return router;
}

module.exports = createWhatsAppRouter();
module.exports.createWhatsAppRouter = createWhatsAppRouter;
