// Last line of defence for API responses: whatever a query or serializer returns, secret-bearing fields never leave the server.
// It removes any property whose NAME marks it as secret storage (hashes, encrypted values, raw secrets) and reports the path
// (never the value) so the serializer can be fixed at its source. Legitimate one-time secrets (a new session token, a newly
// created API key) use other names (`token`, `key`) and are not touched.
const FORBIDDEN = /(^|_)(password|passwd)(_hash)?$|_hash$|^hash$|(^|_)enc(rypted)?(_|$)|_enc$|encrypted_|(^|_)secret($|_)|client_secret|code_verifier|refresh_token|access_token_enc|passport_number(_enc)?$|^passport_number$|^private_key$/i;
// camelCase twins of the same names
const FORBIDDEN_CAMEL = /^(passwordHash|keyHash|tokenHash|secretHash|encrypted[A-Z]\w*|\w+Encrypted|passportNumberEnc|passportNumber|clientSecret|codeVerifier|refreshToken)$/;

function strip(value, path, hits, depth = 0) {
  if (depth > 12 || value === null || typeof value !== "object") return value;
  if (value instanceof Date || Buffer.isBuffer(value)) return value;
  if (Array.isArray(value)) return value.map((v, i) => strip(v, `${path}[${i}]`, hits, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (FORBIDDEN.test(k) || FORBIDDEN_CAMEL.test(k)) { hits.push(`${path}.${k}`.replace(/^\./, "")); continue; }
    out[k] = strip(v, path ? `${path}.${k}` : k, hits, depth + 1);
  }
  return out;
}

function responseGuard({ log = (m) => console.warn(m) } = {}) {
  return (req, res, next) => {
    const original = res.json.bind(res);
    res.json = (body) => {
      const hits = [];
      const clean = strip(body, "", hits);
      if (hits.length) log(`[response-guard] removed secret-bearing field(s) from ${req.method} ${String(req.originalUrl).split("?")[0]}: ${[...new Set(hits)].slice(0, 8).join(", ")}`);
      return original(clean);
    };
    next();
  };
}
module.exports = { responseGuard, strip, FORBIDDEN, FORBIDDEN_CAMEL };
