// Keeps personal data and secrets out of logs. Use safeError(err) instead of logging an error object directly:
// database errors carry the offending VALUES in `detail` ("Key (email)=(a@b.c) already exists"), the SQL text in `query`,
// and supplier errors can carry whole payloads.
const SENSITIVE_KEY = /pass(word|port)|secret|token|authorization|api[_-]?key|cookie|card|cvv|iban|account_?number|date_?of_?birth|\bdob\b|_enc\b|encrypted|signature/i;
const PATTERNS = [
  [/\b[\w.+-]+@[\w-]+(\.[\w-]+)+\b/g, "[email]"],
  [/\b(tps|tapi|svc|sk|pk|whsec)_[A-Za-z0-9_-]{8,}/g, "[secret]"],
  [/\bBearer\s+[A-Za-z0-9._~+\/-]{8,}/gi, "Bearer [secret]"],
  [/\+?\b\d(?:[ -]?\d){12,18}\b/g, "[number]"],
  [/\+?\b\d{10,12}\b/g, "[phone]"],
];
function redactString(s) { let out = String(s); for (const [re, to] of PATTERNS) out = out.replace(re, to); return out; }

function redactValue(v, depth = 0) {
  if (v == null) return v;
  if (typeof v === "string") return redactString(v);
  if (typeof v !== "object" || depth > 5) return typeof v === "object" ? "[object]" : v;
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => redactValue(x, depth + 1));
  const out = {};
  for (const [k, val] of Object.entries(v)) out[k] = SENSITIVE_KEY.test(k) ? "[redacted]" : redactValue(val, depth + 1);
  return out;
}

// A log-safe summary of an error: class, code, a redacted message, and the first stack frames. No detail/query/params/body.
function safeError(err) {
  if (!err) return { message: "unknown error" };
  return {
    name: err.name, code: err.code, status: err.status,
    message: redactString(err.message || "").slice(0, 300),
    stack: String(err.stack || "").split("\n").slice(0, 6).map(redactString).join("\n"),
  };
}
module.exports = { redactString, redactValue, safeError, SENSITIVE_KEY };
