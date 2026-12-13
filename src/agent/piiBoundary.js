// What the language model may see about a traveller. Allowlist, not
// redaction: a field that isn't listed here can never reach the model, even
// if someone adds it to the profile later. Passport, date of birth, phone and
// email are resolved server-side from `travelers` at booking time by id.

const MODEL_VISIBLE_FIELDS = ["homeAirport", "preferences"];
const MODEL_VISIBLE_PREFS = ["cabinClass", "seatPreference", "dietary", "hotelTier", "maxLayovers"];

function toModelView(traveller) {
  const view = {};
  for (const k of MODEL_VISIBLE_FIELDS) if (traveller && traveller[k] !== undefined) view[k] = traveller[k];
  if (view.preferences && typeof view.preferences === "object") {
    const prefs = {};
    for (const k of MODEL_VISIBLE_PREFS) if (view.preferences[k] !== undefined) prefs[k] = view.preferences[k];
    view.preferences = prefs;
  }
  return view;
}

// Test/guard helper: throws if any secret value appears anywhere in a payload.
function assertNoSecrets(payload, secrets) {
  const haystack = JSON.stringify(payload);
  for (const s of secrets.filter(Boolean)) {
    if (haystack.includes(String(s))) throw new Error("PII leak: a protected value appears in the payload");
  }
}

// For API responses to the UI: never return a full passport number.
function maskPassport(n) {
  if (!n) return null;
  const c = String(n).trim();
  return c.length <= 4 ? "••••" : `${"•".repeat(Math.max(4, c.length - 3))}${c.slice(-3)}`;
}

// Free text typed by a user can contain anything. Before it is stored or sent to the model, obvious identifiers are
// replaced: emails, phone/card-like digit runs (9+ digits), and passport-like tokens. ISO dates are protected first so
// "2026-12-15" is never mistaken for a phone number. This is data minimisation, not a guarantee: users can still type
// identifying text in other forms, and the UI should say so.
function redactFreeText(text) {
  if (typeof text !== "string") return text;
  const dates = [];
  let t = text.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (d) => { dates.push(d); return `\u0001${dates.length - 1}\u0001`; });
  t = t.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email removed]");
  t = t.replace(/\b[A-Z]{1,2}\d{6,9}\b/g, "[id number removed]");
  t = t.replace(/\+?\d[\d ().-]{7,}\d/g, (m) => (m.replace(/\D/g, "").length >= 9 ? "[number removed]" : m));
  return t.replace(/\u0001(\d+)\u0001/g, (_, i) => dates[Number(i)]);
}

module.exports = { toModelView, assertNoSecrets, maskPassport, redactFreeText, MODEL_VISIBLE_FIELDS };
