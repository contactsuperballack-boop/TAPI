// Input shape rules that apply to every JSON request, plus a strict allow-list for routes where tampering matters.
//
//   bodyGuard()            global: refuses prototype-pollution keys, absurd nesting, huge arrays and runaway strings
//   rejectUnknown([...])   per route: a field the route does not know is an error, not a silent no-op, so a
//                          tampering attempt ("role":"admin", "agencyId":"...", "status":"paid") is visible and refused
//
// Zod schemas (validation/schemas.js) already drop unknown keys; this adds the loud refusal for the sensitive routes.
const { Errors } = require("../domain/errors");

const POLLUTION = new Set(["__proto__", "constructor", "prototype"]);
const LIMITS = { depth: 8, arrayLength: 500, stringLength: 10_000, keys: 200 };

function inspect(value, depth = 0) {
  if (depth > LIMITS.depth) return "is nested too deeply";
  if (typeof value === "string") return value.length > LIMITS.stringLength ? "contains a value that is too long" : null;
  if (Array.isArray(value)) {
    if (value.length > LIMITS.arrayLength) return "contains a list that is too long";
    for (const v of value) { const bad = inspect(v, depth + 1); if (bad) return bad; }
    return null;
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value);
    if (keys.length > LIMITS.keys) return "has too many fields";
    for (const k of keys) { if (POLLUTION.has(k)) return "contains a field name that is not allowed"; const bad = inspect(value[k], depth + 1); if (bad) return bad; }
  }
  return null;
}

function bodyGuard() {
  return (req, res, next) => {
    if (req.body === undefined || Buffer.isBuffer(req.body)) return next(); // not JSON (raw PDF upload, empty body)
    const problem = inspect(req.body);
    return problem ? next(Errors.ValidationFailed(`The request body ${problem}.`)) : next();
  };
}

function rejectUnknown(allowed) {
  const ok = new Set(allowed);
  return (req, res, next) => {
    const b = req.body;
    if (b === undefined || b === null) return next();
    if (typeof b !== "object" || Array.isArray(b)) return next(Errors.ValidationFailed("The request body must be a JSON object."));
    const extra = Object.keys(b).filter((k) => !ok.has(k));
    if (extra.length) return next(Errors.ValidationFailed(`Unknown field${extra.length > 1 ? "s" : ""}: ${extra.slice(0, 5).map((k) => String(k).slice(0, 40)).join(", ")}.`));
    return next();
  };
}

module.exports = { bodyGuard, rejectUnknown, inspect, LIMITS };
