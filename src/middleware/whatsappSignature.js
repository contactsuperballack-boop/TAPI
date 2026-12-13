const crypto = require("crypto");

function verifyWhatsAppSignature(rawBody, signatureHeader, appSecret) {
  if (!Buffer.isBuffer(rawBody) || !signatureHeader || !appSecret) return false;
  const match = /^sha256=([a-f0-9]{64})$/i.exec(String(signatureHeader).trim());
  if (!match) return false;
  const expected = crypto.createHmac("sha256", appSecret).update(rawBody).digest();
  const supplied = Buffer.from(match[1], "hex");
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

function whatsappSignature({ secret = () => process.env.WHATSAPP_APP_SECRET } = {}) {
  return (req, res, next) => {
    const key = typeof secret === "function" ? secret() : secret;
    if (!verifyWhatsAppSignature(req.body, req.get("X-Hub-Signature-256"), key)) {
      return res.status(401).json({ code: "INVALID_WHATSAPP_SIGNATURE", detail: "Webhook signature verification failed." });
    }
    return next();
  };
}

module.exports = { verifyWhatsAppSignature, whatsappSignature };
