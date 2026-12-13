const crypto = require("crypto");

const DEFAULT_TOLERANCE_SECONDS = 300;
function verifyDuffelSignature(rawBody, header, secret, { now = () => Date.now(), toleranceSeconds = DEFAULT_TOLERANCE_SECONDS } = {}) {
  if (!Buffer.isBuffer(rawBody) || typeof header !== "string" || !secret) return { valid: false, reason: "missing_input" };
  const fields = Object.fromEntries(header.split(",").map((part) => {
    const i = part.indexOf("=");
    return i < 1 ? ["", ""] : [part.slice(0, i).trim(), part.slice(i + 1).trim()];
  }));
  if (!/^\d{10}$/.test(fields.t || "") || !/^[a-f0-9]{64}$/i.test(fields.v1 || "")) return { valid: false, reason: "invalid_format" };
  const timestamp = Number(fields.t);
  if (!Number.isFinite(timestamp) || Math.abs(Math.floor(now() / 1000) - timestamp) > toleranceSeconds) return { valid: false, reason: "timestamp_out_of_tolerance" };
  const expected = crypto.createHmac("sha256", secret).update(Buffer.from(`${fields.t}.`)).update(rawBody).digest();
  const supplied = Buffer.from(fields.v1, "hex");
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return { valid: false, reason: "invalid_signature" };
  return { valid: true, timestamp };
}

module.exports = { verifyDuffelSignature, DEFAULT_TOLERANCE_SECONDS };
