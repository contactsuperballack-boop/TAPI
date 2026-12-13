const { FlightSupplier, DEFAULT_CAPABILITIES } = require("../flightSupplier.interface");
const { Errors } = require("../../domain/errors");
const { DuffelClient, ORDER_TIMEOUT_MS } = require("../duffelClient");
const { buildOfferRequest, normalizeDuffelOffer, mapDuffelPassengers, mapDuffelOrder } = require("../duffelMapping");

const SEARCH_REF_PREFIX = "duffel:";
const MAX_OFFER_PAGES = 10;
const PAGE_SIZE = 50;

function encodeSearchRef(id) { return `${SEARCH_REF_PREFIX}${encodeURIComponent(id)}`; }
function decodeSearchRef(ref) {
  if (typeof ref !== "string" || !ref.startsWith(SEARCH_REF_PREFIX)) throw Errors.ValidationFailed("Invalid Duffel search reference.");
  try { return decodeURIComponent(ref.slice(SEARCH_REF_PREFIX.length)); }
  catch (_) { throw Errors.ValidationFailed("Invalid Duffel search reference."); }
}

function priceChanged(message) {
  return Object.assign(new Error(message || "Duffel changed the offer price. Obtain a new quote and approval before booking."), { code: "PRICE_CHANGED", status: 409 });
}

class DuffelFlightAdapter extends FlightSupplier {
  constructor({ client, token, environment = process.env.DUFFEL_ENVIRONMENT || "test", baseUrl = process.env.DUFFEL_BASE_URL, timeoutMs, allowTestBooking = process.env.DUFFEL_TEST_BOOKING_ENABLED === "true", passengerSecretResolver = null } = {}) {
    super();
    this.client = client || new DuffelClient({ token: token || process.env.DUFFEL_ACCESS_TOKEN, environment, baseUrl, timeoutMs });
    this.allowTestBooking = Boolean(allowTestBooking);
    this.passengerSecretResolver = passengerSecretResolver;
  }

  get capabilities() {
    const testBooking = this.client.environment === "test" && this.allowTestBooking;
    return { ...DEFAULT_CAPABILITIES, bookable: testBooking, asyncBooking: true, reserveThenTicket: true, supportsCancel: false, offerValidation: "explicit", sandbox: this.client.environment === "test", lookupByKey: false };
  }

  async resolveLocation(query) {
    const code = String(query || "").trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) return [];
    const result = await this.client.request("GET", `/air/airports?iata_code=${encodeURIComponent(code)}&limit=5`);
    const airports = Array.isArray(result) ? result : (result.data || []);
    return airports.filter((a) => a.iata_code === code).map((a) => ({ code: a.iata_code, name: a.name, city: a.city && a.city.name || a.city || null, country: a.iata_country_code || null }));
  }

  async search(criteria) {
    const payload = buildOfferRequest(criteria);
    const result = await this.client.request("POST", "/air/offer_requests", payload, { timeoutMs: Number(process.env.DUFFEL_SEARCH_TIMEOUT_MS) || 25_000 });
    if (!result || !result.id) throw Errors.SupplierUnavailable("Duffel offer request response did not contain an offer request id.");
    return { supplierSearchRef: encodeSearchRef(result.id) };
  }

  async pollSearch(supplierSearchRef) {
    const offerRequestId = decodeSearchRef(supplierSearchRef);
    const offers = [];
    let after = null;
    for (let page = 0; page < MAX_OFFER_PAGES; page++) {
      const query = new URLSearchParams({ offer_request_id: offerRequestId, sort: "total_amount", limit: String(PAGE_SIZE) });
      if (after) query.set("after", after);
      const result = await this.client.request("GET", `/air/offers?${query.toString()}`);
      const rows = Array.isArray(result) ? result : (result.data || []);
      for (const raw of rows) {
        const mapped = normalizeDuffelOffer(raw);
        if (mapped) offers.push(mapped);
      }
      const next = result.meta && result.meta.after;
      if (!next || !rows.length) break;
      after = next;
    }
    return { status: "completed", offers };
  }

  async getOffer(supplierOfferRef) {
    const raw = await this.client.request("GET", `/air/offers/${encodeURIComponent(supplierOfferRef)}`);
    const offer = normalizeDuffelOffer(raw);
    if (!offer) throw Object.assign(new Error("Duffel offer is expired, incomplete or unavailable. Search again."), { code: "OFFER_EXPIRED", status: 410 });
    return offer;
  }

  async _preparePassengers(offer, passengers, contact, context = {}) {
    let enrichedPassengers = passengers;
    if (offer.identityDocumentsRequired && this.passengerSecretResolver && Array.isArray(context.travelerIds) && context.travelerIds.length) {
      if (context.travelerIds.length !== passengers.length) throw Object.assign(new Error("Saved traveller selection must match the passenger list."), { code: "VALIDATION_FAILED", status: 400 });
      const secrets = await this.passengerSecretResolver({ travelerIds: context.travelerIds, agencyId: context.agencyId });
      enrichedPassengers = passengers.map((p, i) => ({ ...secrets[i], ...p, ...((!p.passportNumber && secrets[i]?.passportNumber) ? { passportNumber: secrets[i].passportNumber } : {}) }));
    }
    return mapDuffelPassengers(offer, enrichedPassengers, contact);
  }

  async validateOffer(supplierOfferRef, context = {}) {
    try {
      const offer = await this.getOffer(supplierOfferRef);
      const preparedPassengers = Array.isArray(context.passengers)
        ? await this._preparePassengers(offer, context.passengers, context.contact || {}, context)
        : undefined;
      return { valid: true, offer, preparedPassengers };
    } catch (err) {
      if (err.code === "OFFER_EXPIRED" || err.httpStatus === 404 || err.httpStatus === 410) return { valid: false, offer: null, reason: "expired" };
      throw err;
    }
  }

  async book(supplierOfferRef, passengers, contact, context = {}) {
    if (!this.capabilities.bookable) throw Errors.NotSupported("Duffel booking is disabled. Only explicitly enabled Duffel test-mode bookings are permitted in this release; live booking requires separate PSP, treasury and account approval.");
    // Always re-fetch immediately before the order. The earlier validation call is not a price lock.
    const latest = await this.getOffer(supplierOfferRef);
    if (context.expectedPrice !== undefined && (Number(latest.price) !== Number(context.expectedPrice) || String(latest.currency).toUpperCase() !== String(context.expectedCurrency || "").toUpperCase())) {
      throw priceChanged();
    }
    const mappedPassengers = Array.isArray(context.preparedPassengers)
      ? context.preparedPassengers
      : await this._preparePassengers(latest, passengers, contact, context);
    const expectedPassengerIds = latest.passengerRefs.map((p) => p.id);
    if (mappedPassengers.length !== expectedPassengerIds.length || mappedPassengers.some((p, i) => p.id !== expectedPassengerIds[i])) {
      throw priceChanged("Duffel changed the passenger identifiers for this offer. Search again and obtain fresh approval.");
    }
    if (latest.identityDocumentsRequired && mappedPassengers.some((p) => !Array.isArray(p.identity_documents) || !p.identity_documents.some((d) => d.type === "passport"))) {
      throw Object.assign(new Error("The latest Duffel offer requires passport documents that were not validated. Review traveller details and try again."), { code: "VALIDATION_FAILED", status: 400 });
    }
    const orderRequest = { data: {
      type: "instant",
      selected_offers: [supplierOfferRef],
      payments: [{ type: "balance", currency: latest.currency, amount: String(latest.price) }],
      passengers: mappedPassengers,
      metadata: {
        tapi_booking_id: String(context.bookingId || ""),
        tapi_submission_key: String(context.idempotencyKey || ""),
      },
    } };
    const result = await this.client.request("POST", "/air/orders", orderRequest, {
      timeoutMs: ORDER_TIMEOUT_MS,
      idempotencyKey: context.idempotencyKey,
    });
    if (!result || !result.id) throw Errors.SupplierUnavailable("Duffel order response did not contain an order id; the result must be reconciled before retrying.");
    const mapped = mapDuffelOrder(result);
    return { status: mapped.state, supplierBookingRef: result.id, pnr: mapped.pnr, raw: result };
  }

  async getOrderDetails(supplierBookingRef) {
    return this.client.request("GET", `/air/orders/${encodeURIComponent(supplierBookingRef)}`);
  }

  async getBooking(supplierBookingRef) {
    const result = await this.getOrderDetails(supplierBookingRef);
    return mapDuffelOrder(result);
  }

  async createCancellationQuote(supplierBookingRef) {
    const order = await this.getOrderDetails(supplierBookingRef);
    if (!Array.isArray(order.available_actions) || !order.available_actions.includes("cancel")) {
      throw Errors.NotSupported("Duffel does not expose cancellation for this order. Refer it to the supplier support desk.");
    }
    return this.client.request("POST", "/air/order_cancellations", { data: { order_id: supplierBookingRef } });
  }

  async confirmCancellation(cancellationId) {
    return this.client.request("POST", `/air/order_cancellations/${encodeURIComponent(cancellationId)}/actions/confirm`);
  }
}

module.exports = { DuffelFlightAdapter, encodeSearchRef, decodeSearchRef, MAX_OFFER_PAGES, PAGE_SIZE, priceChanged };
