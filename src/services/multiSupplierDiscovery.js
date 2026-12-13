const crypto = require("crypto");

const DEFAULT_SEARCH_SUPPLIERS = Object.freeze(["letsfg_mcp"]);
const ALLOWED_SEARCH_SUPPLIERS = new Set(["letsfg_mcp", "duffel", "letsfg"]);

function configuredSearchSuppliers(env = process.env) {
  const configured = String(env.MULTI_SUPPLIER_CODES || "").split(",").map((v) => v.trim()).filter(Boolean);
  const requested = configured.length ? configured : [...DEFAULT_SEARCH_SUPPLIERS];
  const unique = [...new Set(requested)];
  return unique.filter((code) => {
    if (!ALLOWED_SEARCH_SUPPLIERS.has(code)) return false;
    if (code === "duffel") return env.DUFFEL_ENABLED === "true" && (env.DUFFEL_ENVIRONMENT || "test") === "test";
    if (code === "letsfg") return env.LETSFG_LEGACY_DEVELOPER_API_ENABLED === "true";
    return env.LETSFG_MCP_SEARCH_ENABLED !== "false";
  });
}

function itineraryFingerprint(offer) {
  const legs = [offer.outbound, offer.inbound].filter(Boolean);
  const segments = legs.flatMap((leg) => Array.isArray(leg) ? leg : (Array.isArray(leg?.segments) ? leg.segments : []));
  if (!segments.length) return null;
  const signature = segments.map((s) => [
    s.origin || s.origin_iata || s.from || "", s.destination || s.destination_iata || s.to || "",
    s.departure_time || s.departing_at || s.departure || "", s.arrival_time || s.arriving_at || s.arrival || "",
    s.flight_number || s.marketing_carrier_flight_number || s.flightNumber || "",
  ].join("/")).join("|");
  if (!signature.replace(/[|/]/g, "")) return null;
  return crypto.createHash("sha256").update(signature.toLowerCase()).digest("hex").slice(0, 20);
}

function rankAndGroupOffers(offers) {
  const byCurrency = new Map();
  for (const offer of offers) {
    const currency = String(offer.currency || "").toUpperCase();
    if (!byCurrency.has(currency)) byCurrency.set(currency, []);
    byCurrency.get(currency).push(offer);
  }
  const grouped = new Map();
  for (const offer of offers) {
    const fingerprint = itineraryFingerprint(offer);
    if (fingerprint) {
      if (!grouped.has(fingerprint)) grouped.set(fingerprint, []);
      grouped.get(fingerprint).push(offer.offerId);
    }
  }
  const result = [];
  for (const [currency, rows] of byCurrency) {
    rows.sort((a, b) => Number(a.price) - Number(b.price));
    rows.forEach((offer, index) => result.push({
      ...offer,
      priceRank: index + 1,
      equivalentOfferIds: grouped.get(itineraryFingerprint(offer))?.filter((id) => id !== offer.offerId) || [],
    }));
  }
  // Never compare raw numeric prices across currencies. Keep currencies in
  // separate blocks, then sort those blocks alphabetically for determinism.
  return result.sort((a, b) => a.currency.localeCompare(b.currency) || a.priceRank - b.priceRank);
}

function aggregateStatus(suppliers) {
  if (!suppliers.length) return "failed";
  const terminal = suppliers.every((s) => ["completed", "failed"].includes(s.status));
  if (!terminal) return "processing";
  return suppliers.some((s) => s.status === "completed") ? "completed" : "failed";
}

module.exports = { DEFAULT_SEARCH_SUPPLIERS, ALLOWED_SEARCH_SUPPLIERS, configuredSearchSuppliers, itineraryFingerprint, rankAndGroupOffers, aggregateStatus };
