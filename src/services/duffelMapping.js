const MAX_TEXT = 500;

function clampText(value, max = MAX_TEXT) {
  if (typeof value !== "string") return value;
  return value.slice(0, max);
}

function clampSupplierData(value, depth = 0) {
  if (depth > 8) return null;
  if (typeof value === "string") return clampText(value);
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => clampSupplierData(item, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value).slice(0, 100)) out[key] = clampSupplierData(item, depth + 1);
    return out;
  }
  return value;
}

function mapCabinClass(value) {
  if (value === "premium") return "premium_economy";
  return value || "economy";
}

function buildOfferRequest(criteria) {
  const adults = Number(criteria.adults || 1);
  const childrenAges = Array.isArray(criteria.childrenAges) ? criteria.childrenAges : [];
  const infantAges = Array.isArray(criteria.infantAges) ? criteria.infantAges : [];
  const children = Number(criteria.children || 0);
  const infants = Number(criteria.infants || 0);
  if (children !== childrenAges.length || infants !== infantAges.length) {
    const err = new Error("Duffel family searches require the age of every child and infant. Supply childrenAges and infantAges matching the passenger counts.");
    err.code = "VALIDATION_FAILED";
    err.status = 400;
    throw err;
  }
  const slices = [{ origin: criteria.origin, destination: criteria.destination, departure_date: criteria.departDate }];
  if (criteria.returnDate) slices.push({ origin: criteria.destination, destination: criteria.origin, departure_date: criteria.returnDate });
  const passengers = [
    ...Array.from({ length: adults }, () => ({ type: "adult" })),
    ...childrenAges.map((age) => ({ age })),
    ...infantAges.map((age) => ({ age })),
  ];
  return { data: { slices, passengers, cabin_class: mapCabinClass(criteria.cabinClass), return_offers: false } };
}

function mapSegment(segment) {
  const origin = segment.origin || {};
  const destination = segment.destination || {};
  const marketing = segment.marketing_carrier || {};
  const operating = segment.operating_carrier || {};
  return {
    origin: origin.iata_code || null,
    originName: clampText(origin.name || "", 120) || null,
    destination: destination.iata_code || null,
    destinationName: clampText(destination.name || "", 120) || null,
    departure_time: segment.departing_at || null,
    arrival_time: segment.arriving_at || null,
    marketing_carrier: marketing.iata_code || null,
    marketing_carrier_name: clampText(marketing.name || "", 120) || null,
    flight_number: segment.marketing_carrier_flight_number || null,
    operating_carrier: operating.iata_code || null,
    aircraft: segment.aircraft && (segment.aircraft.name || segment.aircraft.iata_code) || null,
    duration: segment.duration || null,
  };
}

function mapSlice(slice) {
  return { segments: (slice.segments || []).map(mapSegment), duration: slice.duration || null };
}

function mapBaggage(passengers) {
  const values = [];
  for (const passenger of passengers || []) {
    for (const bag of passenger.baggages || []) {
      values.push({ type: bag.type || null, quantity: bag.quantity ?? null, ...((bag.conditionality && bag.conditionality.price) ? { price: bag.conditionality.price } : {}) });
    }
  }
  return values;
}

function mapFareConditions(conditions) {
  if (!conditions) return null;
  const change = conditions.change_before_departure || null;
  const refund = conditions.refund_before_departure || null;
  return {
    changeBeforeDeparture: change ? { allowed: change.allowed ?? null, penaltyAmount: change.penalty_amount ?? null, penaltyCurrency: change.penalty_currency ?? null } : null,
    refundBeforeDeparture: refund ? { allowed: refund.allowed ?? null, penaltyAmount: refund.penalty_amount ?? null, penaltyCurrency: refund.penalty_currency ?? null } : null,
  };
}

function normalizeDuffelOffer(raw, { now = new Date() } = {}) {
  if (!raw || typeof raw !== "object" || !raw.id) return null;
  const price = Number(raw.total_amount);
  const currency = String(raw.total_currency || "");
  const expiry = raw.expires_at ? new Date(raw.expires_at) : null;
  if (!Number.isFinite(price) || price <= 0 || !/^[A-Z]{3}$/.test(currency) || !expiry || !Number.isFinite(expiry.getTime()) || expiry <= now) return null;
  const slices = (raw.slices || []).map(mapSlice);
  const owner = raw.owner || {};
  const passengers = raw.passengers || [];
  const firstSlice = slices[0] || { segments: [] };
  const secondSlice = slices[1] || null;
  const stops = firstSlice.segments.length ? Math.max(0, firstSlice.segments.length - 1) : null;
  return {
    supplierOfferRef: String(raw.id),
    supplierSearchId: raw.offer_request_id || null,
    airline: owner.name || owner.iata_code || null,
    airlineCode: owner.iata_code || null,
    cabinClass: raw.cabin_class || null,
    fareFamily: raw.fare_family || null,
    price: raw.total_amount,
    currency,
    baseAmount: raw.base_amount ?? null,
    taxAmount: raw.tax_amount ?? null,
    outbound: firstSlice,
    inbound: secondSlice,
    stops,
    baggage: mapBaggage(passengers),
    fareConditions: mapFareConditions(raw.conditions),
    passengerIds: passengers.map((p) => p.id).filter(Boolean),
    passengerRefs: passengers.map((p) => ({ id: p.id || null, age: Number.isInteger(p.age) ? p.age : null, type: p.type || null })),
    identityDocumentsRequired: raw.passenger_identity_documents_required === true,
    supportedPassengerIdentityDocumentTypes: Array.isArray(raw.supported_passenger_identity_document_types) ? raw.supported_passenger_identity_document_types.slice(0, 20) : [],
    paymentRequirements: raw.payment_requirements ? clampSupplierData(raw.payment_requirements) : null,
    expiresAt: expiry.toISOString(),
    bookingUrl: null,
    source: "duffel",
    rawSupplierOffer: clampSupplierData(raw),
  };
}

function calculateAgeOn(dateOfBirth, travelDate) {
  const dob = new Date(`${dateOfBirth}T00:00:00Z`);
  const on = new Date(travelDate);
  if (!Number.isFinite(dob.getTime()) || !Number.isFinite(on.getTime()) || dob > on) return null;
  let age = on.getUTCFullYear() - dob.getUTCFullYear();
  const beforeBirthday = on.getUTCMonth() < dob.getUTCMonth() || (on.getUTCMonth() === dob.getUTCMonth() && on.getUTCDate() < dob.getUTCDate());
  if (beforeBirthday) age--;
  return age;
}

function mapDuffelPassengers(offer, passengers, contact = {}) {
  if (!Array.isArray(passengers) || !Array.isArray(offer.passengerRefs) || passengers.length !== offer.passengerRefs.length) {
    throw Object.assign(new Error("Passenger details must match the passenger list used to search this Duffel offer."), { code: "VALIDATION_FAILED", status: 400 });
  }
  const ids = offer.passengerRefs;
  const lastSlice = offer.inbound || offer.outbound || { segments: [] };
  const departureDates = (lastSlice.segments || []).map((s) => s.departure_time).filter(Boolean);
  const travelDate = departureDates.length ? departureDates[departureDates.length - 1] : null;
  const mapped = passengers.map((p, index) => {
    const ref = ids[index];
    if (!ref || !ref.id) throw Object.assign(new Error("Duffel did not return a passenger identifier for this offer. Search again before booking."), { code: "VALIDATION_FAILED", status: 400 });
    for (const field of ["firstName", "lastName", "dateOfBirth", "gender"]) {
      if (!p[field]) throw Object.assign(new Error(`Passenger ${index + 1} is missing ${field}.`), { code: "VALIDATION_FAILED", status: 400 });
    }
    const age = travelDate ? calculateAgeOn(p.dateOfBirth, travelDate) : null;
    if (Number.isInteger(ref.age) && age !== ref.age) throw Object.assign(new Error(`Passenger ${index + 1} age no longer matches the Duffel search. Search again with the correct date of birth.`), { code: "VALIDATION_FAILED", status: 400 });
    if (ref.type === "adult" && age !== null && age < 18) throw Object.assign(new Error(`Passenger ${index + 1} is under 18 but was searched as an adult. Search again with the passenger's age.`), { code: "VALIDATION_FAILED", status: 400 });
    const passenger = {
      id: ref.id,
      given_name: String(p.firstName).trim(),
      family_name: String(p.lastName).trim(),
      born_on: p.dateOfBirth,
      gender: p.gender,
      email: p.email,
      phone_number: p.phoneNumber,
      ...(p.title ? { title: p.title } : {}),
    };
    if (!passenger.email || !passenger.phone_number || !/^\+[1-9]\d{7,14}$/.test(passenger.phone_number)) throw Object.assign(new Error(`Passenger ${index + 1} must have their own email address and an E.164 phone number (for example +2348012345678).`), { code: "VALIDATION_FAILED", status: 400 });
    if (p.nationality) passenger.nationality = p.nationality;
    if (p.infantPassengerId) passenger.infant_passenger_id = p.infantPassengerId;
    if (offer.identityDocumentsRequired) {
      if (!p.passportNumber || !p.passportCountry || !p.passportExpiry) throw Object.assign(new Error(`Passenger ${index + 1} must provide passport number, issuing country and expiry for this itinerary.`), { code: "VALIDATION_FAILED", status: 400 });
      if (!offer.supportedPassengerIdentityDocumentTypes.includes("passport")) throw Object.assign(new Error("Duffel's offer does not declare passport documents as supported. This itinerary requires manual review."), { code: "VALIDATION_FAILED", status: 400 });
      passenger.identity_documents = [{ type: "passport", unique_identifier: p.passportNumber, issuing_country_code: p.passportCountry, expires_on: p.passportExpiry }];
    }
    return passenger;
  });
  const infantIds = mapped.filter((p) => {
    const ref = ids.find((r) => r.id === p.id);
    return ref && (ref.type === "infant" || (Number.isInteger(ref.age) && ref.age <= 1));
  }).map((p) => p.id);
  const linked = mapped.filter((p) => p.infant_passenger_id);
  if (infantIds.length !== linked.length || new Set(linked.map((p) => p.infant_passenger_id)).size !== infantIds.length || linked.some((p) => !infantIds.includes(p.infant_passenger_id))) {
    if (infantIds.length) throw Object.assign(new Error("Every infant must be linked to one unique responsible adult. Add infantPassengerId to the responsible adult passenger."), { code: "VALIDATION_FAILED", status: 400 });
  }
  return mapped;
}

function mapDuffelOrder(order) {
  const documents = Array.isArray(order && order.documents) ? order.documents : [];
  const ticketNumbers = documents.filter((d) => /ticket|electronic/i.test(String(d.type || ""))).map((d) => d.unique_identifier || d.number).filter(Boolean);
  const pnr = order && order.booking_reference || null;
  let state = "in_progress";
  if (order && (order.cancelled_at || order.cancellation && order.cancellation.confirmed_at)) state = "cancelled";
  else if (pnr && ticketNumbers.length) state = "confirmed";
  else if (pnr) state = "ticketing_pending";
  else state = "needs_attention";
  return { supplierBookingRef: order && order.id || null, status: order && order.type || null, state, pnr, ticketNumbers, failureReason: null, raw: order };
}

module.exports = { buildOfferRequest, mapCabinClass, normalizeDuffelOffer, mapSegment, mapSlice, mapFareConditions, mapBaggage, clampSupplierData, mapDuffelPassengers, mapDuffelOrder, calculateAgeOn };
