const test = require("node:test");
const assert = require("node:assert/strict");
const { buildOfferRequest, normalizeDuffelOffer, mapCabinClass } = require("../../src/services/duffelMapping");

const fixture = {
  id: "off_123", offer_request_id: "orq_123", total_amount: "542.30", total_currency: "USD",
  base_amount: "400.00", tax_amount: "142.30", expires_at: "2027-01-01T00:00:00Z",
  owner: { name: "Example Air", iata_code: "EA" },
  slices: [{ duration: "PT6H", segments: [{ origin: { iata_code: "LOS", name: "Lagos" }, destination: { iata_code: "ADD", name: "Addis Ababa" }, departing_at: "2026-12-01T08:00:00", arriving_at: "2026-12-01T14:00:00", marketing_carrier: { iata_code: "EA", name: "Example Air" }, marketing_carrier_flight_number: "101", aircraft: { name: "A350" } }] }],
  passengers: [{ id: "pas_1", baggages: [{ type: "checked", quantity: 1 }] }],
  conditions: { change_before_departure: { allowed: true, penalty_amount: "50.00", penalty_currency: "USD" }, refund_before_departure: { allowed: false } },
};

test("Duffel offer request maps one-way and return slices and cabin class", () => {
  const oneWay = buildOfferRequest({ origin: "LOS", destination: "ADD", departDate: "2026-12-01", adults: 2, cabinClass: "premium" });
  assert.equal(oneWay.data.slices.length, 1);
  assert.deepEqual(oneWay.data.passengers, [{ type: "adult" }, { type: "adult" }]);
  assert.equal(oneWay.data.cabin_class, "premium_economy");
  const roundTrip = buildOfferRequest({ origin: "LOS", destination: "LHR", departDate: "2026-12-01", returnDate: "2026-12-10", adults: 1, cabinClass: "business" });
  assert.equal(roundTrip.data.slices.length, 2);
  assert.equal(roundTrip.data.slices[1].origin, "LHR");
  assert.equal(mapCabinClass("premium"), "premium_economy");
});

test("Duffel search refuses children/infants until age collection exists", () => {
  assert.throws(() => buildOfferRequest({ origin: "LOS", destination: "LHR", departDate: "2026-12-01", adults: 1, children: 1 }), /require the age of every child/);
  const family = buildOfferRequest({ origin: "LOS", destination: "LHR", departDate: "2026-12-01", adults: 1, children: 1, infants: 1, childrenAges: [8], infantAges: [1] });
  assert.deepEqual(family.data.passengers, [{ type: "adult" }, { age: 8 }, { age: 1 }]);
});

test("Duffel offer normaliser preserves supplier currency and maps only supplied fields", () => {
  const offer = normalizeDuffelOffer(fixture, { now: new Date("2026-11-26T00:00:00Z") });
  assert.equal(offer.supplierOfferRef, "off_123");
  assert.equal(offer.price, "542.30");
  assert.equal(offer.currency, "USD");
  assert.equal(offer.baseAmount, "400.00");
  assert.equal(offer.taxAmount, "142.30");
  assert.equal(offer.airline, "Example Air");
  assert.equal(offer.passengerRefs[0].id, "pas_1");
  assert.equal(offer.identityDocumentsRequired, false);
  assert.equal(offer.outbound.segments[0].origin, "LOS");
  assert.equal(offer.outbound.segments[0].flight_number, "101");
  assert.equal(offer.baggage[0].quantity, 1);
  assert.equal(offer.fareConditions.changeBeforeDeparture.allowed, true);
  assert.equal(offer.rawSupplierOffer.id, "off_123");
});

test("Duffel offer normaliser rejects missing/expired expiry, missing currency and invalid price", () => {
  assert.equal(normalizeDuffelOffer({ ...fixture, expires_at: undefined }), null);
  assert.equal(normalizeDuffelOffer({ ...fixture, expires_at: "2026-01-01T00:00:00Z" }, { now: new Date("2026-11-26T00:00:00Z") }), null);
  assert.equal(normalizeDuffelOffer({ ...fixture, total_currency: "" }), null);
  assert.equal(normalizeDuffelOffer({ ...fixture, total_amount: "0" }), null);
});


test("Duffel passenger mapper binds passenger ids, enforces E.164 and requires passport when offer says so", () => {
  const { mapDuffelPassengers } = require("../../src/services/duffelMapping");
  const passengerOffer = normalizeDuffelOffer({ ...fixture, passengers: [{ id: "pas_1", type: "adult" }] }, { now: new Date("2026-11-26T00:00:00Z") });
  const [mapped] = mapDuffelPassengers(passengerOffer, [{ firstName: "Ada", lastName: "Lovelace", dateOfBirth: "1990-01-01", gender: "f", email: "ada@example.com", phoneNumber: "+2348012345678" }]);
  assert.equal(mapped.id, "pas_1");
  assert.equal(mapped.phone_number, "+2348012345678");
  const minorAgeOffer = normalizeDuffelOffer({ ...fixture, passengers: [{ id: "pas_1", type: "adult" }] }, { now: new Date("2026-11-26T00:00:00Z") });
  assert.throws(() => mapDuffelPassengers(minorAgeOffer, [{ firstName: "Young", lastName: "Traveller", dateOfBirth: "2010-12-01", gender: "f", email: "young@example.com", phoneNumber: "+2348012345678" }]), /under 18 but was searched as an adult/);
  assert.throws(() => mapDuffelPassengers(passengerOffer, [{ firstName: "Ada", lastName: "Lovelace", dateOfBirth: "1990-01-01", gender: "f", email: "ada@example.com", phoneNumber: "08012345678" }]), /E.164/);
  const passportOffer = normalizeDuffelOffer({ ...fixture, passenger_identity_documents_required: true, supported_passenger_identity_document_types: ["passport"], passengers: [{ id: "pas_1", type: "adult" }] }, { now: new Date("2026-11-26T00:00:00Z") });
  assert.throws(() => mapDuffelPassengers(passportOffer, [{ firstName: "Ada", lastName: "Lovelace", dateOfBirth: "1990-01-01", gender: "f", email: "ada@example.com", phoneNumber: "+2348012345678" }]), /passport number/);
  const [withPassport] = mapDuffelPassengers(passportOffer, [{ firstName: "Ada", lastName: "Lovelace", dateOfBirth: "1990-01-01", gender: "f", email: "ada@example.com", phoneNumber: "+2348012345678", passportNumber: "A1234567", passportCountry: "NG", passportExpiry: "2030-01-01" }]);
  assert.equal(withPassport.identity_documents[0].unique_identifier, "A1234567");
});
