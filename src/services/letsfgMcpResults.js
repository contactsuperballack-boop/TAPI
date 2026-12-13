// Parsing and normalising LetsFG MCP tool RESULTS into TAPI's offer shape (pure, no I/O).
//
// IMPORTANT: LetsFG's published tool schemas describe INPUTS only; the exact shape of results was not available when this was
// written. This module therefore accepts the plausible shapes (structuredContent, JSON in a text block, offers under a few
// common keys, price as number / string / {amount,currency}) and FAILS LOUDLY (MCP_RESULT_UNRECOGNISED) when it cannot find
// offers, rather than guessing. Use "Capture sample search" in My details to record a real result, then tighten this module
// and replace the "assumed shape" fixtures in tests/unit/letsfgMcpResults.test.js with the captured sample.
const { clampStrings } = require("../agent/tools");
const { ApiError } = require("../domain/errors");

const SEARCH_ID_RE = /\bws_[A-Za-z0-9_-]+\b/;

function unrecognised(detail) {
  return new ApiError("MCP_RESULT_UNRECOGNISED", 502, "LetsFG result not recognized", `LetsFG returned a result TAPI could not read (${detail}). Nothing was booked or charged.`);
}

/** MCP result -> { json, text }. json = structuredContent, else the first text block that parses as a JSON object/array. */
function parseMcpResult(result) {
  const blocks = Array.isArray(result && result.content) ? result.content : [];
  const text = blocks.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n");
  if (result && result.structuredContent && typeof result.structuredContent === "object") return { json: result.structuredContent, text };
  for (const b of blocks) {
    if (b && b.type === "text" && typeof b.text === "string") {
      const t = b.text.trim();
      if (t.startsWith("{") || t.startsWith("[")) { try { return { json: JSON.parse(t), text }; } catch { /* not JSON */ } }
    }
  }
  return { json: null, text };
}

function findKey(obj, keys, depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 3) return undefined;
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  if (!Array.isArray(obj)) for (const v of Object.values(obj)) { const f = findKey(v, keys, depth + 1); if (f !== undefined) return f; }
  return undefined;
}

function extractSearchId(parsed) {
  const fromJson = parsed.json && findKey(parsed.json, ["search_id", "searchId"]);
  if (typeof fromJson === "string" && fromJson) return fromJson;
  const m = SEARCH_ID_RE.exec(parsed.text || "");
  return m ? m[0] : null;
}

const looksLikeOffer = (o) => o && typeof o === "object" && !Array.isArray(o) && (o.offer_id || o.offerId || o.id) && (o.price !== undefined || o.total_price !== undefined || o.total !== undefined || o.amount !== undefined || o.price_total !== undefined);

// The live LetsFG endpoint currently returns a human-readable text report, not structuredContent/JSON.
// Parse only its explicit numbered offer headings and offer_id lines; never interpret surrounding assistant
// instructions as data or actions. Missing IDs/prices are rejected rather than inferred.
function extractTextOffers(text) {
  if (typeof text !== "string" || !text) return [];
  const marker = "Offers below are ordered cheapest first.";
  const source = text.includes(marker) ? text.slice(text.indexOf(marker) + marker.length) : text;
  const heading = /^(\d+)\.\s+([\d,]+(?:\.\d+)?)\s+([A-Z]{3})(?:\s+(?:one-way|one way|round trip|multi-city))?\s+—\s+(.+?)\s+—\s+(.+?)\s+\(([A-Z]{3})\)\s*->\s*(.+?)\s+\(([A-Z]{3})\)\s+—\s*(.*)$/gm;
  const matches = [...source.matchAll(heading)];
  const offers = new Map();
  const allowedLegFields = new Set(["leg", "airline", "airline_code", "origin", "destination", "departure_time", "arrival_time", "duration_minutes", "currency"]);
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const block = source.slice(m.index, matches[i + 1]?.index ?? source.length);
    const id = block.match(/^\s*offer_id:\s*([A-Za-z0-9_-]+)\s*$/mi)?.[1];
    const price = toNumber(m[2]);
    if (!id || price === null || price <= 0) continue;
    const link = block.match(/^\s*link:\s*(https:\/\/\S+)\s*$/mi)?.[1] || null;
    const legs = [...block.matchAll(/^\s*leg:\s*\{([^\n}]*)\}\s*$/gmi)].map((line) => {
      const leg = {};
      for (const field of line[1].matchAll(/'([^']+)'\s*:\s*(?:'([^']*)'|(-?\d+(?:\.\d+)?))/g)) {
        if (!allowedLegFields.has(field[1])) continue;
        leg[field[1]] = field[2] !== undefined ? field[2] : Number(field[3]);
      }
      return Object.keys(leg).length ? leg : null;
    }).filter(Boolean);
    const stopMatch = m[9].match(/\b(\d+)\s+stops?\b/i);
    const stops = stopMatch ? Number(stopMatch[1]) : /\bnonstop\b|\bdirect\b/i.test(m[9]) ? 0 : null;
    const refund = /\bNON-REFUNDABLE\b/i.test(block) ? false : /\bREFUNDABLE\b/i.test(block) ? true : null;
    const duration = m[9].match(/\b\d+h\d+m\b/i)?.[0] || null;
    const offer = {
      offer_id: id,
      price,
      currency: m[3],
      airline: m[4].trim(),
      outbound: legs.find((leg) => !/inbound|return/i.test(String(leg.leg || ""))) || { origin: m[6], destination: m[8] },
      stops,
      refundable: refund,
      duration,
      link,
    };
    const inbound = legs.find((leg) => /inbound|return/i.test(String(leg.leg || "")));
    if (inbound) offer.inbound = inbound;
    const cabin = block.match(/^\s*cabin:\s*(.+)$/mi)?.[1]?.trim();
    if (cabin) offer.cabin = cabin;
    const baggage = block.match(/^\s*(?:baggage|bags?):\s*(.+)$/mi)?.[1]?.trim();
    if (baggage) offer.baggage = baggage;
    offers.set(id, offer);
  }
  return [...offers.values()];
}

function extractOffers(parsed) {
  const j = parsed.json;
  if (!j) {
    const textOffers = extractTextOffers(parsed.text);
    return textOffers.length ? textOffers : null;
  }
  if (Array.isArray(j)) return j.filter(looksLikeOffer);
  for (const k of ["offers", "results", "flights", "itineraries", "trips"]) {
    const v = findKey(j, [k]);
    if (Array.isArray(v)) return v.filter(looksLikeOffer);
  }
  const textOffers = extractTextOffers(parsed.text);
  return textOffers.length ? textOffers : null; // no recognisable offers array or text records
}

function toNumber(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") { const n = Number(v.replace(/[^\d.\-]/g, "")); return v.trim() && Number.isFinite(n) ? n : null; }
  return null;
}

function priceAndCurrency(raw, defaultCurrency) {
  const p = raw.price ?? raw.total_price ?? raw.total ?? raw.price_total ?? raw.amount;
  if (p && typeof p === "object") return { price: toNumber(p.amount ?? p.total ?? p.value), currency: p.currency || raw.currency || defaultCurrency };
  return { price: toNumber(p), currency: raw.currency || raw.price_currency || raw.ccy || defaultCurrency };
}

/** Is this a "still working" update rather than the settled result? */
function isProgressUpdate(parsed) {
  const j = parsed.json;
  const status = j && String(findKey(j, ["status", "state"]) || "").toLowerCase();
  if (["searching", "in_progress", "progress", "running", "pending", "partial"].includes(status)) return true;
  if (j) { const done = findKey(j, ["settled", "complete", "completed", "done", "is_complete"]); if (done === false) return true; }
  return /\b(still searching|search in progress|more results (?:are )?coming|keep waiting)\b/i.test(parsed.text || "");
}

/**
 * Raw LetsFG offer -> TAPI offer. supplierOfferRef is prefixed with the search id: offer ids are only guaranteed unique within
 * a search, and TAPI stores offers under a global (supplier, ref) key, so an unprefixed id could collide across users.
 */
function normalizeMcpOffer(raw, { searchId, now = new Date(), ttlMinutes = 15, defaultCurrency = "USD" }) {
  const offerId = String(raw.offer_id || raw.offerId || raw.id);
  const { price, currency } = priceAndCurrency(raw, defaultCurrency);
  if (!offerId || price === null || price <= 0) return null;
  const airlines = raw.airlines ?? raw.airline ?? raw.carrier ?? raw.airline_name ?? raw.owner;
  const expires = raw.expires_at || raw.expiry;
  const parsedExpiry = expires ? new Date(expires) : null;
  if (parsedExpiry && !Number.isFinite(parsedExpiry.getTime())) return null;
  const clean = clampStrings(raw);
  return {
    supplierOfferRef: `${searchId}:${offerId}`,
    supplierOfferId: offerId,
    supplierSearchId: searchId,
    airline: Array.isArray(airlines) ? airlines.map(String).join(", ") : airlines || null,
    price,
    currency: String(currency).toUpperCase(),
    outbound: raw.outbound || raw.itineraries?.[0] || raw.segments || raw.legs || null,
    inbound: raw.inbound || raw.itineraries?.[1] || null,
    stops: raw.stops ?? raw.stop_count ?? raw.number_of_stops ?? null,
    baggage: raw.baggage || raw.bags || raw.baggage_allowance || null,
    refundable: raw.refundable ?? raw.is_refundable ?? null,
    duration: raw.duration || raw.total_duration || null,
    supplierLink: typeof raw.link === "string" && /^https:\/\/(www\.)?letsfg\.co\//.test(raw.link) ? raw.link : null, // LetsFG's own page for the offer: what a consultant opens to book
    expiresAt: parsedExpiry ? parsedExpiry.toISOString() : new Date(now.getTime() + ttlMinutes * 60_000).toISOString(),
    bookingUrl: null,
    source: "letsfg_mcp",
    rawSupplierOffer: clean,
  };
}

module.exports = { parseMcpResult, extractSearchId, extractOffers, isProgressUpdate, normalizeMcpOffer, unrecognised, toNumber };
