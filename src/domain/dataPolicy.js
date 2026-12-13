// Data rules as code: what client data TAPI keeps, why, for how long, and how it is removed; plus the per-country
// rules that change the clocks and the paperwork. The retention job and the erasure service read the numbers here,
// and docs/security/03_DATA_RULES.md explains them in plain language. Change a number here, not in two places.
//
// Not legal advice. The legal periods below are conservative operating defaults; have counsel confirm them for each
// market before launch.
const DAY = 1;
const YEAR = 365;

const RETENTION = {
  emailTokenDays: 7 * DAY,                 // used or expired verify / reset / invite tokens
  sessionDays: 30 * DAY,                   // revoked or expired sign-in sessions
  throttleDays: 7 * DAY,                   // idle sign-in lockout counters
  oauthStateDays: 1 * DAY,                 // expired OAuth handshake states
  webhookInboxDays: { whatsapp: 30, duffel: 90 },   // processed provider webhook payloads (encrypted at rest)
  chatContentDays: 1 * YEAR,               // WhatsApp / support message text after the conversation (content is redacted, metadata kept)
  passportAfterLastTripDays: 180 * DAY,    // saved passport number, issue country and expiry
  financialRecordYears: 7,                 // orders, payments, ledgers, refunds, audit events: kept, then reviewed for deletion
};
const retentionFromEnv = (env = process.env) => ({ ...RETENTION, passportAfterLastTripDays: Number.isFinite(Number(env.PASSPORT_RETENTION_DAYS)) && env.PASSPORT_RETENTION_DAYS !== undefined && env.PASSPORT_RETENTION_DAYS !== "" ? Number(env.PASSPORT_RETENTION_DAYS) : RETENTION.passportAfterLastTripDays });

// What is kept. `basis`: contract = needed to make the booking; legal = a record-keeping duty; consent = the person agreed;
// legit = legitimate interest (security, fraud). `onErasure`: how a deletion request treats it.
const DATA_INVENTORY = [
  { id: "account", data: "name, email, password hash, verification status", tables: ["users", "memberships", "user_tokens"], basis: "contract", retention: "while the account is open", onErasure: "anonymise (account disabled, email and name replaced, password hash removed)" },
  { id: "traveller_profile", data: "name, date of birth, nationality, phone", tables: ["travelers", "customers"], basis: "contract", retention: "while the account is open", onErasure: "anonymise" },
  { id: "passport", data: "passport number (encrypted), issue country, expiry, last four digits", tables: ["travelers"], basis: "contract", retention: `${RETENTION.passportAfterLastTripDays} days after the last trip ends, or on request`, onErasure: "delete" },
  { id: "trips", data: "trip briefs, itinerary items, approvals, chat with the assistant", tables: ["agent_trips", "agent_trip_items", "agent_trip_messages", "agent_trip_approvals"], basis: "contract", retention: `${RETENTION.financialRecordYears} years after the trip (booking evidence)`, onErasure: "keep booking facts, remove personal free text" },
  { id: "payments", data: "order, payment, refund and ledger records (no card numbers; the payment provider holds them)", tables: ["orders", "payments", "payment_refund_requests", "ledger_entries", "supplier_ledger_entries", "prepayment_checkouts"], basis: "legal", retention: `${RETENTION.financialRecordYears} years`, onErasure: "keep (legal duty); personal fields already detached by anonymising the profile" },
  { id: "messages", data: "WhatsApp and support conversation text, delivery events, handover notes", tables: ["channel_messages", "channel_message_events", "support_tickets", "support_ticket_notes"], basis: "contract", retention: `${RETENTION.chatContentDays} days, then text is redacted`, onErasure: "redact text" },
  { id: "security", data: "sessions (IP, browser), sign-in lockout counters (hashed), audit trail of changes", tables: ["user_sessions", "auth_throttles", "audit_events", "audit_logs"], basis: "legit", retention: "sessions 30 days after they end; counters 7 days idle; audit trail with the financial records", onErasure: "sessions deleted; audit trail kept with the person's id replaced" },
  { id: "provider_payloads", data: "raw webhook payloads from WhatsApp and the flight supplier (encrypted)", tables: ["whatsapp_webhook_inbox", "duffel_webhook_inbox"], basis: "legit", retention: "30 and 90 days after processing", onErasure: "delete after retention" },
  { id: "supplier_connections", data: "OAuth tokens for a person's own supplier account (encrypted)", tables: ["letsfg_connections", "letsfg_oauth_states"], basis: "consent", retention: "until disconnected", onErasure: "delete" },
];

// Country rules that change what TAPI must do. Regime names and the main clocks only; confirm details with counsel.
// breachNoticeHours: the regulator notice clock from becoming aware (null = "as soon as reasonably practicable").
// dsarDays: how long to answer an access / erasure request. crossBorder: how data may leave the country.
const COUNTRY_RULES = {
  NG: { regime: "Nigeria Data Protection Act 2023 (NDPA) and the NDPC GAID 2025", regulator: "Nigeria Data Protection Commission (NDPC)", breachNoticeHours: 72, dsarDays: 30, crossBorder: "adequacy decision or approved safeguards; a data protection impact assessment is required for transfers", extra: ["register with the NDPC if classed as a data controller of major importance", "annual compliance audit return by 31 March where registered", "tell affected people without delay when the breach risk is high"] },
  EU: { regime: "GDPR", regulator: "the member state's supervisory authority", breachNoticeHours: 72, dsarDays: 30, crossBorder: "adequacy decision or standard contractual clauses", extra: ["erasure right applies unless a legal duty requires keeping the record", "appoint an EU representative if not established in the EU"] },
  UK: { regime: "UK GDPR and Data Protection Act 2018", regulator: "Information Commissioner's Office (ICO)", breachNoticeHours: 72, dsarDays: 30, crossBorder: "UK adequacy regulations or the UK addendum / IDTA", extra: [] },
  ZA: { regime: "Protection of Personal Information Act (POPIA)", regulator: "Information Regulator", breachNoticeHours: null, dsarDays: 30, crossBorder: "recipient bound by equivalent law or contract, or consent", extra: ["notify the Regulator and affected people as soon as reasonably possible"] },
  KE: { regime: "Data Protection Act 2019", regulator: "Office of the Data Protection Commissioner (ODPC)", breachNoticeHours: 72, dsarDays: 30, crossBorder: "safeguards or consent; some data may need to stay in Kenya", extra: ["register as a data controller or processor"] },
  GH: { regime: "Data Protection Act 2012 (Act 843)", regulator: "Data Protection Commission", breachNoticeHours: null, dsarDays: 30, crossBorder: "adequate protection in the destination", extra: ["register with the Commission"] },
  US: { regime: "state laws, e.g. California CCPA/CPRA", regulator: "state attorney general / California Privacy Protection Agency", breachNoticeHours: null, dsarDays: 45, crossBorder: "no general restriction", extra: ["state-specific breach notice laws apply"] },
};
const DEFAULT_RULES = { regime: "strictest applicable rules (treat as GDPR/NDPA)", regulator: "check the person's country", breachNoticeHours: 72, dsarDays: 30, crossBorder: "safeguards", extra: [] };
const EU_COUNTRIES = new Set(["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE", "IS", "LI", "NO"]);
function rulesFor(countryCode) {
  const c = String(countryCode || "").trim().toUpperCase();
  if (EU_COUNTRIES.has(c)) return { country: c, ...COUNTRY_RULES.EU };
  if (c === "GB") return { country: c, ...COUNTRY_RULES.UK };
  return { country: c || null, ...(COUNTRY_RULES[c] || DEFAULT_RULES) };
}
// When a person from several countries is involved (traveller in KE, agency in NG), the shortest clock wins.
function strictestRules(countryCodes) {
  const all = (countryCodes || []).map(rulesFor);
  if (!all.length) return { ...DEFAULT_RULES, countries: [] };
  return { countries: all.map((r) => r.country), breachNoticeHours: Math.min(...all.map((r) => r.breachNoticeHours == null ? 72 : r.breachNoticeHours)), dsarDays: Math.min(...all.map((r) => r.dsarDays)), regimes: all.map((r) => r.regime) };
}

module.exports = { RETENTION, retentionFromEnv, DATA_INVENTORY, COUNTRY_RULES, rulesFor, strictestRules };
