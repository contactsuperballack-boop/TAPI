// User-facing money path for TAPI Agent trips. These routes, not model tools, are the only way to create an
// approval or start a booking. Mounted behind authenticate + tenant limiter + audit like every /v1 route.
//
// Who may do what (domain/access.js): a traveller sees and acts on only their own trips; agents and admins act
// for any client in their agency (and attest the client's consent when approving); API keys act as admin.
// Internal calls back into TAPI's own API use a server-only service credential, never the caller's token, so
// a traveller's session can never reach the raw booking endpoints.
const express = require("express");
const { rejectUnknown } = require("../middleware/bodyGuard");
const { Errors, ApiError } = require("../domain/errors");
const { Trips } = require("../repositories/trips");
const { TripApprovals } = require("../repositories/tripApprovals");
const { buildApproval } = require("../domain/approval");
const { mapBookingStatusToItemStatus, deriveTripState, assertValidTripTransition, pathForward } = require("../domain/tripStateMachine");
const { canAccessTrip, checkApprover, isTraveller } = require("../domain/access");
const { missingForBooking } = require("../domain/profile");
const { Offers, FxQuotes, PrepaymentCheckouts } = require("../repositories");
const { assertQuoteUsable } = require("../domain/fx");
const { toMinor, fromMinor } = require("../domain/money");
const { labelPrice } = require("../domain/priceProvenance");
const { runAgentTurn, SYSTEM_PROMPT } = require("../agent/agentLoop");
const { redactFreeText } = require("../agent/piiBoundary");
const { getToolSpecs, createToolHandlers, offersFromToolMessages, describePriorOffers } = require("../agent/tools");
const { getModel } = require("../agent/modelFactory");
const F = require("../domain/fulfilment");
const { Fulfilment } = require("../repositories/fulfilment");
const { executeApprovedBooking } = require("../agent/bookingExecutor");
const { createTapiClient } = require("../agent/tapiClient");
const { getServiceToken } = require("../services/internalAuth");
const { syncTripStatus } = require("../services/tripSync");
const { classifyBookingFailure, failureMessage } = require("../domain/bookingFailure");
const { createNotifier } = require("../services/notify");
const { getMailer } = require("../services/mailer");
const { requireIdempotencyKey } = require("../middleware/idempotency");
const { requireRole } = require("../middleware/auth");
const { requiresPrepayment, paymentWindowMinutes } = require("../domain/prepayment");
const { getPaymentProvider } = require("../services/paymentProviderRegistry");
const { TripDocuments } = require("../repositories/tripDocuments");
const { validateUpload, publicDocument } = require("../domain/tripDocuments");
const { isUuid } = require("../domain/ids");
const { syncTripItemForBooking } = require("../services/tripBookingSync");

const router = express.Router();
router.use("/:tripId/fund-plan", require("./fundPlan.routes")); // saved Travel Fund plan; same auth, limits and audit as every trip route
const bad = (detail) => new ApiError("VALIDATION_ERROR", 400, "Invalid request", detail);

// Move the trip forward through planning -> approval -> booking as the user acts; never backwards, never out of a terminal state.
async function advanceTrip(trip, target) {
  for (const next of pathForward(trip.status, target)) { await Trips.setStatus(trip.id, trip.agency_id, next); trip.status = next; }
}

// 404 (not 403) for trips the caller may not see, so ids cannot be probed.
async function loadTrip(req) {
  const trip = await Trips.get(req.params.tripId, req.tenant.agencyId);
  if (!trip || !canAccessTrip(req.principal, trip)) throw Errors.NotFound("Trip");
  return trip;
}

function internalTapi(req) {
  return createTapiClient({
    baseUrl: process.env.TAPI_INTERNAL_BASE_URL || `http://127.0.0.1:${process.env.PORT || 3000}`,
    apiKey: getServiceToken(),
    headers: { "X-Agency-Id": req.tenant.agencyId, "X-Actor": (req.principal && req.principal.actor) || "agent" },
  });
}

const APPROVER_ERRORS = {
  EMAIL_NOT_VERIFIED: () => new ApiError("EMAIL_NOT_VERIFIED", 403, "Verify your email", "Confirm your email address before approving or booking. Use the link we sent you, or ask for a new one."),
  SELF_BOOKING_DISABLED: () => new ApiError("SELF_BOOKING_DISABLED", 403, "Your agent books for you", "This agency completes bookings for its clients. Your agent will take it from here."),
  CONSENT_REQUIRED: () => bad("Confirm that your client has agreed to this price and booking (clientConsent: true)."),
  NOT_FOUND: () => Errors.NotFound("Trip"),
};
function requireApprover(req, trip, extra) {
  const v = checkApprover(req.principal, trip, { agencySelfBooking: req.principal.travellerSelfBooking !== false, ...extra });
  if (!v.ok) throw (APPROVER_ERRORS[v.reason] || (() => Errors.Forbidden("Not allowed")))();
  return v;
}

router.post("/", rejectUnknown(["title", "origin", "destination", "startDate", "endDate", "budget", "currency", "travelerId", "brief"]), async (req, res, next) => {
  try {
    const agencyId = req.tenant.agencyId;
    const { title, origin, destination, startDate, endDate, budget, currency, travelerId, brief } = req.body || {};
    if (!title || typeof title !== "string") throw bad("title is required");
    let owner = travelerId || null;
    if (isTraveller(req.principal)) owner = req.principal.travelerId; // a traveller's trips are always their own
    else if (owner && !(await Trips.travelerBelongsToAgency(owner, agencyId))) throw Errors.NotFound("Traveller");
    const trip = await Trips.create({ agencyId, travelerId: owner, createdByUserId: req.principal.userId, title, origin, destination, startDate, endDate, budget, currency, brief });
    res.status(201).json(trip);
  } catch (err) { next(err); }
});

router.get("/", async (req, res, next) => {
  try {
    const travelerId = isTraveller(req.principal) ? req.principal.travelerId : undefined;
    if (isTraveller(req.principal) && !travelerId) return res.json({ trips: [] });
    res.json({ trips: await Trips.list(req.tenant.agencyId, { travelerId }) });
  } catch (err) { next(err); }
});

router.get("/:tripId", async (req, res, next) => {
  try {
    res.set("Cache-Control", "private, no-store");
    const trip = await loadTrip(req);
    const items = await Trips.listItems(trip.id, req.tenant.agencyId);
    res.json({ ...trip, items: items.map((item) => ({ ...item, requires_prepayment: requiresPrepayment(item.supplier_code) })) });
  } catch (err) { next(err); }
});

router.patch("/:tripId", rejectUnknown(["title", "travelerId"]), async (req, res, next) => {
  try {
    const agencyId = req.tenant.agencyId;
    const trip = await loadTrip(req);
    const { title, travelerId } = req.body || {};
    // Only staff may reassign a trip to another traveller.
    let newTraveler = null;
    if (travelerId && !isTraveller(req.principal)) {
      if (!(await Trips.travelerBelongsToAgency(travelerId, agencyId))) throw Errors.NotFound("Traveller");
      newTraveler = travelerId;
    }
    const updated = await Trips.update(trip.id, agencyId, { title, travelerId: newTraveler });
    await Trips.event(agencyId, trip.id, "trip_updated", { title: !!title, travelerId: !!newTraveler, by: req.principal.actor });
    res.json(updated);
  } catch (err) { next(err); }
});

router.get("/:tripId/events", async (req, res, next) => {
  try {
    const trip = await loadTrip(req);
    res.json({ events: await Trips.events(trip.id, req.tenant.agencyId) });
  } catch (err) { next(err); }
});

// Private traveller documents. Staff upload the PDF they received from the supplier portal;
// TAPI does not claim direct supplier document retrieval until a supplier capability is verified.
router.get("/:tripId/documents", async (req, res, next) => {
  try {
    const trip = await loadTrip(req);
    res.set("Cache-Control", "private, no-store");
    res.json({ documents: (await TripDocuments.list(trip.id, req.tenant.agencyId)).map(publicDocument) });
  } catch (err) { next(err); }
});

router.post("/:tripId/items/:itemId/documents", requireRole("admin", "agent"), express.raw({ type: "application/pdf", limit: "5mb" }), async (req, res, next) => {
  try {
    const trip = await loadTrip(req);
    if (!isUuid(req.params.itemId)) throw Errors.NotFound("Trip item");
    const item = await Trips.getItem(req.params.itemId, trip.id, req.tenant.agencyId);
    if (!item) throw Errors.NotFound("Trip item");
    let originalName = req.header("X-File-Name") || "document.pdf";
    try { originalName = decodeURIComponent(originalName); } catch (_) { throw bad("File name encoding is invalid."); }
    const checked = validateUpload({ item, fileName: originalName, contentType: req.header("Content-Type"), buffer: req.body, kind: req.header("X-Document-Kind") });
    if (checked.error) throw bad(checked.error);
    const row = await TripDocuments.create({ agencyId: req.tenant.agencyId, tripId: trip.id, itemId: item.id, uploadedBy: req.principal.userId, document: checked.value });
    if (!row) return res.status(409).json({ code: "DOCUMENT_ALREADY_EXISTS", title: "Document already uploaded", detail: "This exact PDF is already attached to this trip item." });
    await Trips.event(trip.agency_id, trip.id, "trip_document_added", { itemId: item.id, documentId: row.id, kind: row.kind, fileName: row.file_name });
    const party = await Trips.bookingParties(trip, { withPassport: false });
    if (party && party.email) createNotifier({ getMailer: () => getMailer(), baseUrl: process.env.PUBLIC_APP_URL || `http://localhost:${process.env.PORT || 3000}` })
      .documentAvailable({ to: party.email, tripTitle: trip.title, tripId: trip.id, itemKind: item.kind, documentKind: row.kind, fileName: row.file_name });
    res.status(201).json({ document: publicDocument(row) });
  } catch (err) { next(err); }
});

router.get("/:tripId/documents/:documentId/download", async (req, res, next) => {
  try {
    const trip = await loadTrip(req);
    if (!isUuid(req.params.documentId)) throw Errors.NotFound("Document");
    const document = await TripDocuments.get(req.params.documentId, trip.id, req.tenant.agencyId);
    if (!document) throw Errors.NotFound("Document");
    res.set({
      "Content-Type": "application/pdf",
      "Content-Length": String(document.byte_size),
      "Content-Disposition": `attachment; filename="${document.file_name.replace(/[\"\r\n]/g, "_")}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.send(document.content);
  } catch (err) { next(err); }
});

// Add an offer the user picked from a search. Price and currency come from the offer row TAPI stored for THIS
// agency, never from the request body.
router.post("/:tripId/items", rejectUnknown(["kind", "offerId"]), async (req, res, next) => {
  try {
    const agencyId = req.tenant.agencyId;
    const { kind, offerId } = req.body || {};
    if (!["flight", "hotel"].includes(kind)) throw bad("kind must be flight or hotel");
    if (!offerId) throw bad("offerId is required");
    const trip = await loadTrip(req);
    const offer = await Offers.get(offerId, agencyId);
    if (!offer || offer.type !== kind) throw Errors.NotFound("Offer");
    if (offer.expires_at && new Date(offer.expires_at) <= new Date()) throw Errors.OfferExpired(offerId);
    const retrievedAt = new Date();
    const item = await Trips.addProposedItem({ agencyId, tripId: trip.id, kind, offerId: offer.id,
      quotedPrice: Number(offer.price), currency: offer.currency, priceLabel: labelPrice({ source: "tapi", retrievedAt, now: retrievedAt }),
      details: offer.payload });
    await Trips.event(agencyId, trip.id, "item_proposed", { itemId: item.id, kind, source: "user", by: req.principal.actor });
    await advanceTrip(trip, "researching");
    res.status(201).json(item);
  } catch (err) { next(err); }
});

// Approve ONE item at the price the user was shown. acknowledgedPrice/currency must equal the item's quoted
// price, so a UI cannot approve a different number than the one on screen. Agents approving for a client must
// attest the client's consent; the approver and that attestation are stored with the approval.
router.post("/:tripId/items/:itemId/approve", async (req, res, next) => {
  try {
    const agencyId = req.tenant.agencyId;
    const { confirm, acknowledgedPrice, currency, toleranceBps, clientConsent, fulfilment, travellerNote, fxQuoteId, acknowledgedCustomerTotal, customerCurrency } = req.body || {};
    if (confirm !== true) throw bad("confirm must be true");
    const trip = await loadTrip(req);
    const resolved = F.resolveMode({ requested: fulfilment, principal: req.principal, agencySelfBooking: req.principal.travellerSelfBooking !== false });
    if (resolved.error === "INVALID_MODE") throw bad("fulfilment must be automated or agent_assisted");
    if (resolved.error) throw APPROVER_ERRORS[resolved.error]();
    const mode = resolved.mode;
    const note = F.validateTravellerNote(travellerNote); if (note.error) throw bad(note.error);
    // Self-booking being off only blocks the AUTOMATED route; asking an agent to book is always allowed.
    const who = requireApprover(req, trip, { clientConsent: clientConsent === true, agencySelfBooking: true });
    const item = await Trips.getItem(req.params.itemId, trip.id, agencyId);
    if (!item) throw Errors.NotFound("Trip item");
    // "approved" is allowed so an item whose approval EXPIRED can be re-approved; an item with a live approval hits the unique index (409).
    if (!["proposed", "selected", "approved"].includes(item.status)) throw bad(`item is '${item.status}' and cannot be approved`);
    if (Number(acknowledgedPrice) !== Number(item.quoted_price) || currency !== item.currency) {
      throw new ApiError("PRICE_MISMATCH", 409, "Price mismatch", "acknowledgedPrice/currency do not match the quoted price. Re-fetch the trip and show the current price.");
    }
    await TripApprovals.expireStale(item.id, agencyId);
    if (await TripApprovals.getActiveForItem(item.id, agencyId)) {
      throw new ApiError("ALREADY_APPROVED", 409, "Already approved", "This item already has an active approval.");
    }
    let fxBinding = null;
    if (item.currency !== "NGN") {
      if (!fxQuoteId) throw new ApiError("FX_QUOTE_REQUIRED", 400, "NGN price quote required", "Generate a current NGN FX quote for this exact supplier offer before asking the traveller to approve it.");
      const q = await FxQuotes.get(fxQuoteId, agencyId);
      if (!q) throw Errors.NotFound("FX quote");
      try { assertQuoteUsable(q, { baseCurrency: item.currency, quoteCurrency: "NGN" }); }
      catch (e) { throw new ApiError(e.code || "FX_QUOTE_INVALID", 409, "FX quote unavailable", e.detail || e.message); }
      const supplierMinor = toMinor(item.quoted_price, item.currency);
      if (q.supplier_offer_id !== item.offer_id || Number(q.base_amount_minor) !== supplierMinor || !Number.isSafeInteger(Number(q.quote_amount_minor))) {
        throw new ApiError("FX_QUOTE_MISMATCH", 409, "FX quote mismatch", "The FX quote is not bound to this exact supplier offer and amount. Generate a fresh quote.");
      }
      let customerAcknowledgement;
      try { customerAcknowledgement = toMinor(acknowledgedCustomerTotal, "NGN"); }
      catch (_) { throw new ApiError("CUSTOMER_PRICE_ACK_REQUIRED", 400, "Confirm the NGN total", "acknowledgedCustomerTotal must be the exact NGN total shown to the traveller."); }
      if (customerCurrency !== "NGN" || customerAcknowledgement !== Number(q.quote_amount_minor)) {
        throw new ApiError("CUSTOMER_PRICE_MISMATCH", 409, "Customer price mismatch", "The acknowledged NGN total does not match the locked FX quote, markup and service fee.");
      }
      // The repository atomically consumes this quote with approval creation;
      // the approval then carries the immutable converted total after expiry.
      fxBinding = { fxQuoteId: q.id, approvedCustomerTotalMinor: Number(q.quote_amount_minor), approvedCustomerCurrency: "NGN", approvedMarkupBps: Number(q.markup_bps || 0), approvedServiceFeeMinor: Number(q.service_fee_minor || 0) };
    } else if (fxQuoteId) {
      throw new ApiError("UNNECESSARY_FX_QUOTE", 400, "FX quote not needed", "This offer is already priced in NGN. Approve its NGN price directly.");
    } else {
      // Bind the exact NGN amount shown to the traveller to the approval as well.
      // Pay-first checkout must never reconstruct a customer amount from a later price/markup config.
      fxBinding = {
        approvedCustomerTotalMinor: toMinor(item.quoted_price, "NGN"),
        approvedCustomerCurrency: "NGN",
        approvedMarkupBps: 0,
        approvedServiceFeeMinor: 0,
      };
    }
    const a = buildApproval({ agencyId, tripId: item.trip_id, tripItemId: item.id, offerId: item.offer_id, price: item.quoted_price, currency: item.currency, toleranceBps: toleranceBps || 0, ttlMinutes: F.approvalTtlMinutes(mode) });
    Object.assign(a, fxBinding || {});
    a.approvedByUserId = req.principal.userId || null; a.approvedByRole = who.role; a.consentAttested = who.consentAttested;
    let row;
    try { row = await TripApprovals.create(a); }
    catch (e) {
      if (e.code === "FX_QUOTE_UNAVAILABLE") throw new ApiError("FX_QUOTE_CONSUMED", 409, "FX quote unavailable", "This FX quote expired or was already used. Generate a new quote.");
      throw e;
    }
    let requestId = null;
    if (mode === "agent_assisted") {
      requestId = (await Fulfilment.createWithItem({ agencyId, tripId: trip.id, itemId: item.id, approvalId: row.id, requestedByUserId: req.principal.userId, requestedByRole: who.role,
        travellerNote: note.value, approvedPrice: item.quoted_price, currency: item.currency })).id;
      await advanceTrip(trip, "booking");
    } else {
      await Trips.setItemMode(item.id, agencyId, "automated");
      await Trips.setItemStatus(item.id, agencyId, "approved");
      await advanceTrip(trip, "awaiting_approval");
    }
    await Trips.event(agencyId, trip.id, mode === "agent_assisted" ? "agent_requested" : "item_approved", { itemId: item.id, approvalId: row.id, requestId, price: item.quoted_price, currency: item.currency, ...(fxBinding ? { fxQuoteId: fxBinding.fxQuoteId, approvedCustomerTotalMinor: fxBinding.approvedCustomerTotalMinor, approvedCustomerCurrency: "NGN", approvedMarkupBps: fxBinding.approvedMarkupBps, approvedServiceFeeMinor: fxBinding.approvedServiceFeeMinor } : {}), by: req.principal.actor, role: who.role, consentAttested: who.consentAttested, forced: resolved.forced });
    res.status(201).json({ approvalId: row.id, expiresAt: row.expires_at, fulfilment: mode, requestId, ...(fxBinding ? { fxQuoteId: fxBinding.fxQuoteId, customerTotal: fromMinor(fxBinding.approvedCustomerTotalMinor, "NGN"), customerCurrency: "NGN", markupBps: fxBinding.approvedMarkupBps, serviceFeeMinor: fxBinding.approvedServiceFeeMinor } : { customerTotal: item.quoted_price, customerCurrency: item.currency }) });
  } catch (err) {
    if (err && err.code === "23505") return next(new ApiError("ALREADY_APPROVED", 409, "Already approved", "This item already has an active approval."));
    next(err);
  }
});

// Prepayment checkout for suppliers that debit TAPI at booking time. Reservation + order + payment
// are committed together; Paystack initialization is deliberately outside the DB transaction.
router.post("/:tripId/items/:itemId/checkout", requireIdempotencyKey, async (req, res, next) => {
  try {
    res.set("Cache-Control", "private, no-store");
    const agencyId = req.tenant.agencyId;
    const trip = await loadTrip(req);
    requireApprover(req, trip, { clientConsent: true });
    const item = await Trips.getItem(req.params.itemId, trip.id, agencyId);
    if (!item) throw Errors.NotFound("Trip item");
    const approvalId = req.body && req.body.approvalId;
    if (!approvalId) throw bad("approvalId is required");
    const offer = await Offers.get(item.offer_id, agencyId);
    if (!offer) throw Errors.NotFound("Offer");
    if (item.kind !== "flight") throw new ApiError("PREPAYMENT_KIND_UNSUPPORTED", 409, "Pay-first booking unavailable", "The pay-first workflow currently supports flights only.");
    if (!requiresPrepayment(offer.supplier_code)) {
      throw new ApiError("PREPAYMENT_NOT_REQUIRED", 409, "Prepayment checkout is not enabled", "This supplier is not configured for the pay-first workflow.");
    }
    const party = await Trips.bookingParties(trip);
    if (!trip.traveler_id || !party) throw bad("Choose a traveller for this trip before checkout.");
    const missing = missingForBooking(item.kind, party);
    if (missing.length) return res.status(400).json({ code: "PROFILE_INCOMPLETE", title: "Traveller details needed", detail: `Add ${missing.join(", ")} to the traveller's profile before checkout.`, missing });
    if (!party.email) throw bad("A valid traveller email is required for Paystack checkout.");
    let provider;
    try { provider = getPaymentProvider(); }
    catch (_) { throw new ApiError("PAYMENT_PROVIDER_UNAVAILABLE", 503, "Paystack unavailable", "Configure and enable Paystack before enabling pay-first suppliers."); }
    if (provider.code !== "paystack") throw new ApiError("PAYMENT_PROVIDER_UNSUPPORTED", 503, "Paystack unavailable", "The pay-first checkout currently requires the Paystack payment provider.");

    const checkout = await PrepaymentCheckouts.create({
      agencyId, tripId: trip.id, tripItemId: item.id, approvalId, idempotencyKey: req.idempotencyKey,
      paymentWindowMinutes: paymentWindowMinutes(),
    });
    if (checkout.payment_status === "captured" || ["captured", "booking_submitted", "ticketing_pending", "confirmed", "refund_pending", "refunded", "reconciliation_required"].includes(checkout.status)) {
      return res.status(200).json({ checkoutId: checkout.id, bookingId: checkout.booking_id, orderId: checkout.order_id, paymentId: checkout.payment_id, status: checkout.status, paymentStatus: checkout.payment_status, bookingStatus: checkout.booking_status, paymentDueAt: checkout.payment_due_at, alreadyCreated: true });
    }
    if (checkout.payment_status === "failed" || ["failed", "expired"].includes(checkout.status)) {
      return res.status(409).json({ code: "CHECKOUT_EXPIRED", title: "Payment checkout expired", detail: "This payment attempt is closed. Review the current offer and obtain a new approval before trying again." });
    }
    if (checkout.provider_ref && checkout.checkout_url) {
      return res.status(200).json({ checkoutId: checkout.id, bookingId: checkout.booking_id, orderId: checkout.order_id, paymentId: checkout.payment_id, status: checkout.payment_status, checkoutUrl: checkout.checkout_url, paymentDueAt: checkout.payment_due_at, alreadyCreated: true });
    }
    if (checkout.provider_ref && !checkout.checkout_url) {
      return res.status(202).json({ checkoutId: checkout.id, bookingId: checkout.booking_id, orderId: checkout.order_id, paymentId: checkout.payment_id, status: "initialization_reconciliation_required", providerRef: checkout.provider_ref, paymentDueAt: checkout.payment_due_at });
    }
    let providerCheckout;
    try {
      providerCheckout = await provider.createCheckout({
        orderId: checkout.order_id, amount: Number(checkout.payment_amount), currency: "NGN",
        idempotencyKey: `prepayment:${approvalId}`, customerEmail: party.email,
        callbackUrl: process.env.PAYSTACK_CALLBACK_URL || `${String(process.env.PUBLIC_APP_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, "")}/#/trips/${trip.id}`,
      });
    } catch (providerError) {
      if (providerError.providerRef) {
        await PrepaymentCheckouts.updateProviderCheckout(checkout.payment_id, { providerRef: providerError.providerRef, checkoutUrl: null });
        return res.status(202).json({ checkoutId: checkout.id, bookingId: checkout.booking_id, orderId: checkout.order_id, paymentId: checkout.payment_id, status: "initialization_reconciliation_required", providerRef: providerError.providerRef, paymentDueAt: checkout.payment_due_at });
      }
      throw new ApiError("PAYMENT_INITIALIZATION_FAILED", 503, "Payment checkout unavailable", "Your booking has been reserved temporarily. Retry this same checkout request; do not create a second payment.");
    }
    const updatedPayment = await PrepaymentCheckouts.updateProviderCheckout(checkout.payment_id, providerCheckout);
    if (!updatedPayment) throw new ApiError("PAYMENT_STATE_CHANGED", 409, "Payment state changed", "Refresh the trip before continuing.");
    await Trips.event(agencyId, trip.id, "prepayment_checkout_created", { itemId: item.id, approvalId, checkoutId: checkout.id, bookingId: checkout.booking_id, paymentId: checkout.payment_id, amountMinor: checkout.amount_minor, currency: "NGN" });
    return res.status(201).json({ checkoutId: checkout.id, bookingId: checkout.booking_id, orderId: checkout.order_id, paymentId: checkout.payment_id, status: "pending", amount: updatedPayment.amount, currency: "NGN", checkoutUrl: updatedPayment.checkout_url, paymentDueAt: checkout.payment_due_at });
  } catch (err) {
    if (err && err.code === "23505") return next(new ApiError("OFFER_ALREADY_RESERVED", 409, "Offer already reserved", "Another booking has reserved this offer. Search again for current availability."));
    if (err && ["APPROVAL_NOT_FOUND", "APPROVAL_EXPIRED", "TRAVELLER_REQUIRED", "PREPAYMENT_KIND_UNSUPPORTED", "OFFER_REVALIDATION_REQUIRED", "OFFER_EXPIRED", "NGN_CUSTOMER_APPROVAL_REQUIRED", "ITEM_NOT_APPROVED", "IDEMPOTENCY_KEY_REUSED"].includes(err.code)) {
      const status = err.code === "APPROVAL_NOT_FOUND" ? 404 : err.code === "IDEMPOTENCY_KEY_REUSED" ? 422 : 409;
      return next(new ApiError(err.code, status, "Checkout could not be started", err.message));
    }
    next(err);
  }
});

router.post("/:tripId/items/:itemId/book", requireIdempotencyKey, async (req, res, next) => {
  try {
    const agencyId = req.tenant.agencyId;
    const approvalId = req.body && req.body.approvalId;
    if (!approvalId) throw bad("approvalId is required");
    const trip = await loadTrip(req);
    requireApprover(req, trip, { clientConsent: true }); // consent was attested when the approval was created
    const item = await Trips.getItem(req.params.itemId, trip.id, agencyId);
    if (!item) throw Errors.NotFound("Trip item");
    if (item.fulfilment_mode === "agent_assisted" && ["agent_requested", "agent_working"].includes(item.status)) {
      throw new ApiError("HANDLED_BY_AGENT", 409, "An agent is handling this", "This booking was sent to an agent, so it cannot be booked automatically.");
    }
    const approval = await TripApprovals.get(approvalId, agencyId);
    if (!approval || approval.trip_item_id !== item.id) throw Errors.NotFound("Approval");
    const selectedOffer = await Offers.get(item.offer_id, agencyId);
    if (selectedOffer && requiresPrepayment(selectedOffer.supplier_code)) {
      throw new ApiError("PAYMENT_REQUIRED", 409, "Payment required before booking", "Complete the prepayment checkout for this approval. The supplier booking will be submitted only after verified payment capture.");
    }
    const party = await Trips.bookingParties(trip);
    if (!trip.traveler_id || !party) throw bad("Choose a traveller for this trip before booking.");
    // Check completeness BEFORE the executor, which consumes the (single-use) approval.
    const missing = missingForBooking(item.kind, party);
    if (missing.length) return res.status(400).json({ code: "PROFILE_INCOMPLETE", title: "Traveller details needed", detail: `Add ${missing.join(", ")} to the traveller's profile before booking.`, missing });

    const bookingBody = item.kind === "flight"
      ? { passengers: [{ firstName: party.first_name, lastName: party.last_name, dateOfBirth: party.date_of_birth, passportNumber: party.passport_number, nationality: party.nationality }], contact: { email: party.email, phone: party.phone || undefined } }
      : { guests: [{ firstName: party.first_name, lastName: party.last_name }], contact: { email: party.email, phone: party.phone || undefined } };

    let result;
    try {
      result = await executeApprovedBooking({ agencyId, approvalId, kind: item.kind, bookingBody }, { approvals: TripApprovals, tapi: internalTapi(req) });
    } catch (err) {
      // Nothing was spent (e.g. the supplier was down while validating): tell the caller to try again; item and approval are untouched.
      if (!err.afterConsume) throw new ApiError("SUPPLIER_UNAVAILABLE", 503, "Try again shortly", "We could not reach the supplier. Nothing was booked and your approval is still valid.");
      // The approval is spent. Either the supplier definitively refused (back to the traveller / failed) or we cannot tell (hold for review).
      const c = classifyBookingFailure(err);
      await Trips.event(agencyId, trip.id, c.kind === "definitive" ? "booking_failed" : "booking_unconfirmed", { itemId: item.id, code: c.code, httpStatus: c.status, by: req.principal.actor });
      if (c.kind === "definitive") await Trips.reopenItem(item.id, agencyId, { status: c.itemStatus, priceLabel: "unverified" });
      else await Trips.setItemStatus(item.id, agencyId, "reconciliation_required");
      await advanceTrip(trip, "booking"); // a trip must pass through booking before it can need attention
      await syncTripStatus(agencyId, trip.id);
      if (c.kind === "definitive" && party.email) createNotifier({ getMailer: () => getMailer(), baseUrl: process.env.PUBLIC_APP_URL || `http://localhost:${process.env.PORT || 3000}` })
        .bookingDeclined({ to: party.email, tripTitle: trip.title, tripId: trip.id, itemKind: item.kind, reason: failureMessage(c) });
      return res.status(c.kind === "definitive" ? 409 : 502).json({ code: c.kind === "definitive" ? "BOOKING_FAILED" : "BOOKING_UNCONFIRMED", title: c.kind === "definitive" ? "Booking failed" : "Booking not confirmed", detail: failureMessage(c) });
    }
    if (!result.ok && result.reason === "APPROVAL_RETRY_WINDOW_EXPIRED") {
      // The first attempt may have reached the supplier. Do NOT invite a fresh approval (new idempotency key = possible double booking).
      await Trips.event(agencyId, trip.id, "booking_unconfirmed", { itemId: item.id, code: result.reason, by: req.principal.actor });
      await Trips.setItemStatus(item.id, agencyId, "reconciliation_required");
      await advanceTrip(trip, "booking");
      await syncTripStatus(agencyId, trip.id);
      return res.status(409).json({ code: "BOOKING_UNCONFIRMED", title: "Booking not confirmed", detail: "We could not confirm this booking and it is now with our team. Please do not approve it again." });
    }
    if (!result.ok) {
      await Trips.event(agencyId, trip.id, "booking_blocked", { itemId: item.id, reason: result.reason, by: req.principal.actor });
      if (trip.status === "awaiting_approval") { await Trips.setStatus(trip.id, agencyId, "itinerary_ready"); trip.status = "itinerary_ready"; }
      // Give the user a way forward instead of a dead end:
      if (result.reason === "PRICE_INCREASED" && result.livePrice) {
        await Trips.reopenItem(item.id, agencyId, { status: "selected", quotedPrice: result.livePrice, priceLabel: "confirmed" });
      } else if (["PRICE_CHANGED", "OFFER_EXPIRED", "SOLD_OUT", "OFFER_NO_LONGER_VALID"].includes(result.reason)) {
        await Trips.reopenItem(item.id, agencyId, { status: result.reason === "PRICE_CHANGED" ? "selected" : "failed", priceLabel: "unverified" });
      } else if (result.reason === "APPROVAL_EXPIRED") {
        await Trips.reopenItem(item.id, agencyId, { status: "selected" });
      }
      return res.status(409).json({ code: result.reason, title: "Booking not started", detail: "No booking was made and nothing was charged.", ...(result.livePrice ? { livePrice: result.livePrice, approvedPrice: result.approvedPrice } : {}) });
    }
    const bookingId = result.booking.bookingId || result.booking.id;
    const itemStatus = mapBookingStatusToItemStatus(result.booking.status);
    const confirmationRef = result.booking.supplierReference || result.booking.supplier_reference || result.booking.confirmationNumber || null;
    if (result.livePrice != null) await Trips.confirmPrice(item.id, agencyId, result.livePrice);
    await advanceTrip(trip, "booking");
    await Trips.event(agencyId, trip.id, "booking_started", { itemId: item.id, bookingId, status: result.booking.status, by: req.principal.actor });
    await syncTripItemForBooking({ id: bookingId, agency_id: agencyId, status: result.booking.status, supplier_reference: confirmationRef, supplierReference: confirmationRef }, { trip, item });
    res.status(202).json({ bookingId, status: result.booking.status });
  } catch (err) { next(err); }
});

// Staff close an item that is "under review" after checking with the supplier. This is the only way out of
// reconciliation_required once the safe retry window has passed, and it never creates a booking by itself.
router.post("/:tripId/items/:itemId/resolve", requireRole("admin", "agent"), async (req, res, next) => {
  try {
    const agencyId = req.tenant.agencyId;
    const { outcome, reference, note } = req.body || {};
    if (!["confirmed", "not_booked"].includes(outcome)) throw bad("outcome must be confirmed or not_booked");
    const ref = typeof reference === "string" ? reference.trim() : "";
    if (outcome === "confirmed" && (!ref || ref.length > 80 || /[\r\n]/.test(ref))) throw bad("A supplier confirmation reference is required to mark this as booked (max 80 characters).");
    const why = typeof note === "string" ? note.trim() : "";
    if (why.length > 500) throw bad("note is too long (max 500 characters)");
    const trip = await loadTrip(req);
    const item = await Trips.getItem(req.params.itemId, trip.id, agencyId);
    if (!item) throw Errors.NotFound("Trip item");
    if (!(await Trips.resolveItem(item.id, agencyId, { outcome, reference: ref }))) throw new ApiError("NOT_UNDER_REVIEW", 409, "Not under review", "Only an item that is under review can be resolved.");
    await Trips.event(agencyId, trip.id, "booking_resolved", { itemId: item.id, outcome, by: req.principal.actor, note: why || undefined });
    await syncTripStatus(agencyId, trip.id);
    const party = await Trips.bookingParties(trip);
    if (party && party.email) {
      const n = createNotifier({ getMailer: () => getMailer(), baseUrl: process.env.PUBLIC_APP_URL || `http://localhost:${process.env.PORT || 3000}` });
      const base = { to: party.email, tripTitle: trip.title, tripId: trip.id, itemKind: item.kind };
      if (outcome === "confirmed") n.bookingConfirmed({ ...base, ref, finalPrice: item.quoted_price, currency: item.currency });
      else n.bookingDeclined({ ...base, reason: why || "The supplier had no record of this booking." });
    }
    res.json({ itemId: item.id, status: outcome === "confirmed" ? "confirmed" : "selected" });
  } catch (err) { next(err); }
});

// Withdraw a request that no agent has started on yet. The item returns to "selected".
router.post("/:tripId/items/:itemId/cancel-request", async (req, res, next) => {
  try {
    const agencyId = req.tenant.agencyId;
    const trip = await loadTrip(req);
    const item = await Trips.getItem(req.params.itemId, trip.id, agencyId);
    if (!item) throw Errors.NotFound("Trip item");
    const out = await Fulfilment.cancelOpen(item.id, agencyId);
    if (!out) throw new ApiError("ALREADY_STARTED", 409, "Already started", "An agent has already started on this. Ask them to stop, or wait for their update.");
    await Trips.event(agencyId, trip.id, "agent_request_withdrawn", { itemId: item.id, by: req.principal.actor });
    await syncTripStatus(agencyId, trip.id);
    res.json({ itemId: item.id, status: "selected" });
  } catch (err) { next(err); }
});

// Pull the booking's current status from TAPI into the trip item, then re-derive the trip state.
router.post("/:tripId/items/:itemId/refresh", async (req, res, next) => {
  try {
    const agencyId = req.tenant.agencyId;
    const trip = await loadTrip(req);
    const item = await Trips.getItem(req.params.itemId, trip.id, agencyId);
    if (!item) throw Errors.NotFound("Trip item");
    if (!item.booking_id) throw bad("item has no booking yet");
    const booking = await internalTapi(req).getBooking(item.kind, item.booking_id);
    const status = mapBookingStatusToItemStatus(booking.status);
    const confirmationRef = booking.supplierReference || booking.supplier_reference || booking.confirmationNumber || null;
    await syncTripItemForBooking({ id: item.booking_id, agency_id: agencyId, status: booking.status, supplier_reference: confirmationRef, supplierReference: confirmationRef, confirmationNumber: confirmationRef }, { trip, item });
    const items = await Trips.listItems(trip.id, agencyId);
    const next_ = deriveTripState(items);
    if (next_ && next_ !== trip.status) { try { assertValidTripTransition(trip.status, next_); await Trips.setStatus(trip.id, agencyId, next_); } catch (_) { /* illegal jump: leave as is */ } }
    res.json({ itemId: item.id, bookingStatus: booking.status, itemStatus: status });
  } catch (err) { next(err); }
});

router.get("/:tripId/messages", async (req, res, next) => {
  try {
    const trip = await loadTrip(req);
    const all = await Trips.messages(trip.id, req.tenant.agencyId);
    // Stored tool results (offer data used to remember what was shown) are internal: never returned to the client.
    res.json({ messages: all.filter((m) => m.role !== "tool"), agentAvailable: !!getModel() });
  } catch (err) { next(err); }
});

// One assistant turn per trip at a time in this process (a second message while one is running would interleave the
// conversation). Multi-instance deployments need a shared lock; see GO_LIVE_CHECKLIST.md.
const inFlightTrips = new Set();
const AGENT_LIMITS = () => ({
  perTrip: Number(process.env.AGENT_MAX_MESSAGES_PER_TRIP_PER_DAY) || 60,
  perAgency: Number(process.env.AGENT_MAX_MESSAGES_PER_AGENCY_PER_DAY) || 600,
  modelTimeoutMs: Number(process.env.AGENT_MODEL_TIMEOUT_MS) || 45_000,
});

router.post("/:tripId/messages", async (req, res, next) => {
  let lockedTrip = null;
  try {
    const agencyId = req.tenant.agencyId;
    const raw = req.body && typeof req.body.message === "string" ? req.body.message.trim() : "";
    if (!raw || raw.length > 4000) throw bad("message is required (max 4000 characters)");
    const trip = await loadTrip(req);
    const model = getModel();
    if (!model) throw new ApiError("AGENT_MODEL_NOT_CONFIGURED", 503, "Assistant unavailable", "No AI model is configured for this deployment. You can still search and add offers manually.");

    const limits = AGENT_LIMITS();
    const since = new Date(Date.now() - 24 * 3600_000);
    if ((await Trips.countUserMessagesSince({ agencyId, tripId: trip.id, since })) >= limits.perTrip || (await Trips.countUserMessagesSince({ agencyId, since })) >= limits.perAgency) {
      throw new ApiError("AGENT_LIMIT_REACHED", 429, "Assistant limit reached", "The assistant has reached its daily message limit. You can keep searching and adding offers manually, or try again tomorrow.");
    }
    if (inFlightTrips.has(trip.id)) throw new ApiError("AGENT_BUSY", 409, "Assistant is busy", "The assistant is still working on your previous message. Wait for it to finish.");
    inFlightTrips.add(trip.id); lockedTrip = trip.id;

    // Data minimisation: obvious identifiers in free text are removed before the message is stored or sent anywhere.
    const text = redactFreeText(raw);
    const party = await Trips.bookingParties(trip, { withPassport: false });
    const traveller = party ? { id: trip.traveler_id, firstName: party.first_name, nationality: party.nationality, preferences: (trip.brief || {}).preferences } : {};
    const prior = offersFromToolMessages(await Trips.recentToolMessages(trip.id, agencyId, 6));
    const handlers = createToolHandlers({ agencyId, tripId: trip.id, traveller }, { tapi: internalTapi(req), trips: Trips, priorOffers: prior });
    const past = (await Trips.messages(trip.id, agencyId)).filter((m) => m.role !== "tool").slice(-20).map((m) => ({ role: m.role, content: m.content }));
    await Trips.addMessage({ agencyId, tripId: trip.id, role: "user", content: text });
    const toolSpecs = getToolSpecs(process.env);
    const out = await runAgentTurn({ model, toolSpecs, handlers, history: past, userMessage: text, system: SYSTEM_PROMPT + describePriorOffers(prior), modelTimeoutMs: limits.modelTimeoutMs });
    // Keep this turn's tool results so the next message can refer to the offers that were shown.
    for (const m of out.messages.filter((x) => x.role === "tool")) {
      await Trips.addMessage({ agencyId, tripId: trip.id, role: "tool", content: m.content, toolTrace: { tool: m.name, toolCallId: m.toolCallId } });
    }
    await Trips.addMessage({ agencyId, tripId: trip.id, role: "assistant", content: out.text, toolTrace: out.traces });
    // Usage log: counts only, never message content.
    console.log(JSON.stringify({ event: "agent_turn", agencyId, tripId: trip.id, model: model.model || null, rounds: out.usage && out.usage.rounds, inputTokens: out.usage && out.usage.inputTokens, outputTokens: out.usage && out.usage.outputTokens, degraded: !!out.degraded, reason: out.reason || null, tools: out.traces.length }));
    res.json({ reply: out.text, degraded: !!out.degraded, tools: out.traces.map((t) => ({ tool: t.tool, status: t.status })) });
  } catch (err) { next(err); }
  finally { if (lockedTrip) inFlightTrips.delete(lockedTrip); }
});

module.exports = router;
