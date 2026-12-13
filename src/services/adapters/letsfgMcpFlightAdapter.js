// SEARCH-ONLY flight supplier backed by LetsFG's hosted MCP service, using each traveller's OWN OAuth connection.
//
// What it can do: search flights, read results. What it deliberately cannot do: book, hold, pay, cancel, answer supplier
// questions. Booking tools are not merely unused: this adapter refuses to call any MCP tool outside ALLOWED_TOOLS, so even a
// coding mistake cannot reach book_flight or a payment tool. Booking stays gated on TAPI's payment-ownership decision.
//
// Needs a per-request context { agencyId, userId } (the supplier is a singleton; the credentials are per traveller).
const { FlightSupplier, DEFAULT_CAPABILITIES } = require("../flightSupplier.interface");
const { Errors } = require("../../domain/errors");
const R = require("../letsfgMcpResults");

const ALLOWED_TOOLS = Object.freeze(["search_flights", "get_flight_results", "find_airports"]);
const CABIN = { economy: "M", premium: "W", business: "C", first: "F" };
const REF_PREFIX = "mcp";

const refFor = (userId, searchId) => `${REF_PREFIX}:${userId}:${searchId}`;
function decodeRef(ref) {
  const m = /^mcp:([^:]+):(ws_[A-Za-z0-9_-]+)$/.exec(String(ref || ""));
  if (!m) throw Object.assign(new Error("This search was not started through LetsFG and cannot be read."), { code: "MCP_BAD_SEARCH_REF", status: 400 });
  return { userId: m[1], searchId: m[2] };
}

class LetsFGMcpFlightAdapter extends FlightSupplier {
  constructor({ oauth, mcp, now = () => new Date(), env = process.env } = {}) {
    super();
    this.oauth = oauth; this.mcp = mcp; this.now = now; this.env = env;
  }

  get capabilities() {
    return { ...DEFAULT_CAPABILITIES, bookable: false, asyncBooking: false, offerValidation: "none", sandbox: false };
  }

  async _call(ctx, tool, args) {
    if (!ALLOWED_TOOLS.includes(tool)) throw new Error(`LetsFG MCP tool '${tool}' is not allowed from TAPI's search-only adapter.`);
    if (!ctx || !ctx.userId) throw Errors.SupplierNotConfigured("Flight search uses your own LetsFG connection. Sign in with a personal account and connect LetsFG in My details.");
    const token = await this.oauth.getAccessToken({ agencyId: ctx.agencyId, userId: ctx.userId }); // throws LETSFG_NOT_CONNECTED (409) when not connected
    return this.mcp.callTool(token, tool, args);
  }

  async search(criteria, ctx) {
    const args = {
      origin: criteria.origin, destination: criteria.destination, date_from: criteria.departDate,
      adults: criteria.adults || 1, children: criteria.children || 0, infants: criteria.infants || 0,
      response_mode: "full", max_results: Number(this.env.LETSFG_MCP_MAX_RESULTS) || 10,
    };
    if (criteria.returnDate) args.return_from = criteria.returnDate;           // omitted = one-way
    if (criteria.cabinClass && CABIN[criteria.cabinClass]) args.cabin_class = CABIN[criteria.cabinClass];
    if (criteria.currency) args.currency = criteria.currency;
    const parsed = R.parseMcpResult(await this._call(ctx, "search_flights", args));
    const searchId = R.extractSearchId(parsed);
    if (!searchId) throw R.unrecognised("no search_id in the search result");
    return { supplierSearchRef: refFor(ctx.userId, searchId) };
  }

  async pollSearch(supplierSearchRef, ctx) {
    const { userId, searchId } = decodeRef(supplierSearchRef);
    if (!ctx || ctx.userId !== userId) throw Errors.Forbidden("This search was started by another user. Start a new search.");
    // Request an immediate snapshot. wait_for_all can block for ~20 s, and MCP connection setup
    // adds latency; the UI already polls this endpoint until the result settles.
    const parsed = R.parseMcpResult(await this._call(ctx, "get_flight_results", { search_id: searchId, wait_for_all: false, response_mode: "full", max_results: Number(this.env.LETSFG_MCP_MAX_RESULTS) || 10 }));
    const rawOffers = R.extractOffers(parsed);
    if (rawOffers === null) {
      if (R.isProgressUpdate(parsed)) return { status: "processing", offers: [] };
      throw R.unrecognised("no offers list in the results");
    }
    if (rawOffers.length === 0) return R.isProgressUpdate(parsed) ? { status: "processing", offers: [] } : { status: "completed", offers: [] };
    const offers = rawOffers.map((o) => R.normalizeMcpOffer(o, { searchId, now: this.now(), ttlMinutes: Number(this.env.LETSFG_MCP_OFFER_TTL_MINUTES) || 15 })).filter(Boolean);
    if (!offers.length) throw R.unrecognised("offers had no usable id or price");
    return { status: R.isProgressUpdate(parsed) ? "processing" : "completed", offers: R.isProgressUpdate(parsed) ? [] : offers };
  }

  async resolveLocation(query, ctx) {
    const parsed = R.parseMcpResult(await this._call(ctx, "find_airports", { query }));
    const list = parsed.json && (Array.isArray(parsed.json) ? parsed.json : parsed.json.airports || parsed.json.results);
    return Array.isArray(list) ? list.map((a) => ({ code: a.iata || a.code, name: a.name, city: a.city, country: a.country })).filter((a) => a.code) : [];
  }

  async getOffer() { throw Errors.NotSupported("Offers are read from TAPI's stored search results."); }
  async validateOffer() { throw Errors.NotSupported("This supplier connection is search-only: offers cannot be revalidated or booked through TAPI yet."); }
  async book() { throw Errors.NotSupported("Booking through LetsFG is not enabled. Add the offer to a trip and ask a consultant to book it."); }
  async getBooking() { throw Errors.NotSupported("Booking through LetsFG is not enabled."); }
  async cancel() { throw Errors.NotSupported("Booking through LetsFG is not enabled."); }
}

module.exports = { LetsFGMcpFlightAdapter, ALLOWED_TOOLS, CABIN, refFor, decodeRef };
