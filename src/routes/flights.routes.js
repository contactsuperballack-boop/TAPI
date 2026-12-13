const express = require("express");
const { v4: uuid } = require("uuid");
const { getSupplier, defaultFlightSupplierCode } = require("../services/supplierRegistry");
const { syncBooking, supplierBookingId } = require("../services/bookingSync");
const { executeFlightBooking } = require("../services/flightBookingExecutor");
const { Searches, Offers, Bookings, hashRequestBody } = require("../repositories");
const { requireIdempotencyKey } = require("../middleware/idempotency");
const { Errors } = require("../domain/errors");
const { flightSearchSchema, flightBookingSchema, flightBookingAnswerSchema, validateBody } = require("../validation/schemas");
const { syncTripItemForBooking } = require("../services/tripBookingSync");
const db = require("../db");
const { configuredSearchSuppliers, rankAndGroupOffers, aggregateStatus } = require("../services/multiSupplierDiscovery");

const router = express.Router();
// Suppliers whose credentials are per traveller (LetsFG MCP) need to know WHO is asking; session users have a userId.
const supplierContext = (req) => ({ agencyId: req.tenant.agencyId, userId: req.principal && req.principal.userId });
// New searches run against defaultFlightSupplierCode() (env FLIGHT_SUPPLIER_CODE, default letsfg).
// Every later step (poll, offers, booking) uses the supplier recorded on the search/offer/booking,
// and supplier differences are read from supplier.capabilities, never from supplier names.

// POST /v1/flights/search — kick off an async search (T-042, T-043)
router.post("/search", validateBody(flightSearchSchema), async (req, res, next) => {
  try {
    const { origin, destination, departDate, returnDate, passengers, cabinClass } = req.body;

    const supplierCode = defaultFlightSupplierCode();
    const supplier = getSupplier(supplierCode);
    const { supplierSearchRef } = await supplier.search({
      origin,
      destination,
      departDate,
      returnDate,
      adults: passengers.adults,
      children: passengers.children,
      infants: passengers.infants,
      childrenAges: passengers.childrenAges,
      infantAges: passengers.infantAges,
      cabinClass,
      currency: req.body.currency,
    }, supplierContext(req));

    const search = await Searches.create({
      agencyId: req.tenant.agencyId,
      type: "flight",
      criteria: req.body,
      supplierSearchRef,
      supplierCode,
    });

    res.status(202).json({ searchId: search.id, status: "processing", pollUrl: `/v1/flights/search/${search.id}` });
  } catch (err) {
    next(err);
  }
});

// GET /v1/flights/search/:searchId — poll results (T-043)
router.get("/search/:searchId", async (req, res, next) => {
  try {
    const search = await Searches.get(req.params.searchId, req.tenant.agencyId);
    if (!search) throw Errors.NotFound("Search");

    // P1-4 fix: a search that already completed (or failed) must return its
    // persisted offers, not just a bare status — a client polling after the
    // status flip previously got {status:'completed', offers: undefined}.
    if (search.status === "completed") {
      const stored = await Offers.listBySearchId(search.id, req.tenant.agencyId);
      return res.json({
        searchId: search.id,
        status: "completed",
        offers: stored.map((o) => ({ offerId: o.id, ...o.payload })),
      });
    }
    if (search.status === "failed") {
      return res.json({ searchId: search.id, status: "failed" });
    }

    const supplier = getSupplier(search.supplier_code);
    const result = await supplier.pollSearch(search.supplier_search_ref, supplierContext(req));

    if (result.status === "completed") {
      const stored = await Offers.bulkInsert(search.id, req.tenant.agencyId, "flight", search.supplier_code, result.offers);
      await Searches.markCompleted(search.id);
      return res.json({
        searchId: search.id,
        status: "completed",
        offers: stored.map((o) => ({ offerId: o.id, ...o.payload })),
      });
    }
    if (result.status === "failed") {
      await Searches.markFailed(search.id);
      return res.json({ searchId: search.id, status: "failed" });
    }
    res.json({ searchId: search.id, status: "processing" });
  } catch (err) {
    next(err);
  }
});


// Multi-supplier discovery. The group is an orchestration envelope only:
// each supplier keeps its own search and offer identifiers, and selected offers
// continue through the existing supplier-specific booking route.
router.post("/search/multi", validateBody(flightSearchSchema), async (req, res, next) => {
  try {
    const supplierCodes = configuredSearchSuppliers();
    if (!supplierCodes.length) throw Errors.SupplierNotConfigured("No flight search suppliers are enabled. Configure LetsFG MCP and optionally Duffel test mode.");
    const groupResult = await db.query(
      `INSERT INTO flight_search_groups (agency_id,criteria,status) VALUES ($1,$2,'processing') RETURNING id`,
      [req.tenant.agencyId, req.body]
    );
    const groupId = groupResult.rows[0].id;
    const criteria = {
      origin: req.body.origin, destination: req.body.destination,
      departDate: req.body.departDate, returnDate: req.body.returnDate,
      adults: req.body.passengers.adults, children: req.body.passengers.children || 0,
      infants: req.body.passengers.infants || 0,
      childrenAges: req.body.passengers.childrenAges, infantAges: req.body.passengers.infantAges,
      cabinClass: req.body.cabinClass, currency: req.body.currency,
    };
    await Promise.all(supplierCodes.map(async (supplierCode) => {
      try {
        const supplier = getSupplier(supplierCode);
        const started = await supplier.search(criteria, supplierContext(req));
        if (!started || !started.supplierSearchRef) throw new Error("Supplier did not return a search reference.");
        const search = await Searches.create({ agencyId: req.tenant.agencyId, type: "flight", criteria: req.body, supplierSearchRef: started.supplierSearchRef, supplierCode });
        await db.query(
          `INSERT INTO flight_search_group_suppliers (group_id,supplier_code,search_id,status) VALUES ($1,$2,$3,'processing')`,
          [groupId, supplierCode, search.id]
        );
      } catch (error) {
        await db.query(
          `INSERT INTO flight_search_group_suppliers (group_id,supplier_code,status,error_code,error_message,completed_at) VALUES ($1,$2,'failed',$3,$4,now())`,
          [groupId, supplierCode, error.code || "SUPPLIER_UNAVAILABLE", "Supplier search could not be completed."]
        );
      }
    }));
    const states = await db.query(`SELECT status FROM flight_search_group_suppliers WHERE group_id=$1`, [groupId]);
    const status = aggregateStatus(states.rows);
    await db.query(`UPDATE flight_search_groups SET status=$2,updated_at=now() WHERE id=$1`, [groupId, status]);
    return res.status(202).json({ groupId, status, suppliers: states.rows.length, pollUrl: `/v1/flights/search/multi/${groupId}` });
  } catch (err) { next(err); }
});

router.get("/search/multi/:groupId", async (req, res, next) => {
  try {
    const groupResult = await db.query(`SELECT * FROM flight_search_groups WHERE id=$1 AND agency_id=$2`, [req.params.groupId, req.tenant.agencyId]);
    const group = groupResult.rows[0];
    if (!group) throw Errors.NotFound("Flight search group");
    const supplierResult = await db.query(
      `SELECT gs.*, s.supplier_search_ref, s.supplier_code AS search_supplier_code
       FROM flight_search_group_suppliers gs LEFT JOIN searches s ON s.id=gs.search_id
       WHERE gs.group_id=$1 ORDER BY gs.supplier_code`, [group.id]
    );
    const supplierRows = supplierResult.rows;
    await Promise.all(supplierRows.filter((row) => row.status === "processing" && row.search_id).map(async (row) => {
      try {
        const supplier = getSupplier(row.supplier_code);
        const result = await supplier.pollSearch(row.supplier_search_ref, supplierContext(req));
        if (result.status === "completed") {
          await Offers.bulkInsert(row.search_id, req.tenant.agencyId, "flight", row.supplier_code, result.offers || []);
          await Searches.markCompleted(row.search_id);
          await db.query(`UPDATE flight_search_group_suppliers SET status='completed',completed_at=now(),error_code=NULL,error_message=NULL WHERE id=$1`, [row.id]);
        } else if (result.status === "failed") {
          await Searches.markFailed(row.search_id);
          await db.query(`UPDATE flight_search_group_suppliers SET status='failed',completed_at=now(),error_code='SEARCH_FAILED',error_message='Supplier search failed' WHERE id=$1`, [row.id]);
        }
      } catch (error) {
        await Searches.markFailed(row.search_id).catch(() => {});
        await db.query(`UPDATE flight_search_group_suppliers SET status='failed',completed_at=now(),error_code=$2,error_message=$3 WHERE id=$1`, [row.id, error.code || "SUPPLIER_UNAVAILABLE", "Supplier search could not be completed."]);
      }
    }));
    const refreshed = await db.query(
      `SELECT gs.*, s.id AS child_search_id FROM flight_search_group_suppliers gs LEFT JOIN searches s ON s.id=gs.search_id WHERE gs.group_id=$1 ORDER BY gs.supplier_code`, [group.id]
    );
    const statuses = refreshed.rows.map((r) => ({ supplier: r.supplier_code, status: r.status, errorCode: r.error_code || null, error: r.error_message || null }));
    const status = aggregateStatus(statuses.map((s) => ({ status: s.status })));
    await db.query(`UPDATE flight_search_groups SET status=$2,updated_at=now() WHERE id=$1`, [group.id, status]);
    const offerRows = [];
    for (const row of refreshed.rows.filter((r) => r.child_search_id)) {
      const offers = await Offers.listBySearchId(row.child_search_id, req.tenant.agencyId);
      let bookable = false; let supplierSandbox = false;
      try { const supplier = getSupplier(row.supplier_code); bookable = Boolean(supplier.capabilities.bookable); supplierSandbox = Boolean(supplier.capabilities.sandbox); } catch (_) { /* previously stored offers remain readable if a supplier is later disabled */ }
      for (const offer of offers) offerRows.push({ offerId: offer.id, ...offer.payload, supplierCode: row.supplier_code, bookable, supplierSandbox });
    }
    return res.json({ groupId: group.id, status, suppliers: statuses, offers: rankAndGroupOffers(offerRows) });
  } catch (err) { next(err); }
});

// Consultant-driven Duffel cancellation: first request a supplier quote, then
// explicitly confirm the exact quote. Customer refunds are deliberately NOT
// initiated here; Duffel returns funds to its own payment source/balance.
router.post("/bookings/:bookingId/cancellation-preview", async (req, res, next) => {
  try {
    const booking = await Bookings.get(req.params.bookingId, req.tenant.agencyId);
    if (!booking) throw Errors.NotFound("Booking");
    if (booking.type !== "flight" || booking.supplier_code !== "duffel") throw Errors.NotSupported("Supplier cancellation preview is currently supported only for Duffel flights.");
    if (booking.status !== "confirmed") throw Errors.ValidationFailed(`Booking is '${booking.status}', not confirmed; cancellation preview is unavailable.`);
    const supplier = getSupplier("duffel");
    const quote = await supplier.createCancellationQuote(supplierBookingId(booking));
    if (!quote || !quote.id) throw Errors.SupplierUnavailable("Duffel did not return a cancellation quote ID.");
    const { rows } = await db.query(
      `INSERT INTO duffel_cancellation_quotes (booking_id,agency_id,supplier_cancellation_id,refund_amount,refund_currency,refund_to,expires_at,created_by,supplier_response)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [booking.id, req.tenant.agencyId, quote.id, quote.refund_amount == null ? null : quote.refund_amount, quote.refund_currency || null, quote.refund_to || null, quote.expires_at || null, req.tenant.apiClientId || "agent", quote]
    );
    await db.query(`UPDATE duffel_cancellation_quotes SET status='superseded' WHERE booking_id=$1 AND id<>$2 AND status='pending'`, [booking.id, rows[0].id]);
    return res.status(201).json({
      bookingId: booking.id, quoteId: rows[0].id, supplierQuoteId: quote.id,
      refundAmount: quote.refund_amount == null ? null : Number(quote.refund_amount),
      refundCurrency: quote.refund_currency || null, refundTo: quote.refund_to || null,
      expiresAt: quote.expires_at || null, requiresExplicitConfirmation: true,
      note: "This is a supplier cancellation quote only. No cancellation or customer refund has been executed.",
    });
  } catch (err) { next(err); }
});

router.post("/bookings/:bookingId/cancellation-preview/:quoteId/confirm", requireIdempotencyKey, async (req, res, next) => {
  try {
    const booking = await Bookings.get(req.params.bookingId, req.tenant.agencyId);
    if (!booking) throw Errors.NotFound("Booking");
    const { rows } = await db.query(
      `SELECT * FROM duffel_cancellation_quotes WHERE id=$1 AND booking_id=$2 AND agency_id=$3`,
      [req.params.quoteId, booking.id, req.tenant.agencyId]
    );
    const quote = rows[0];
    if (!quote) throw Errors.NotFound("Cancellation quote");
    if (quote.status === "confirmed") return res.json({ bookingId: booking.id, status: "cancelled", alreadyConfirmed: true, refundAmount: quote.refund_amount == null ? null : Number(quote.refund_amount), refundCurrency: quote.refund_currency, refundTo: quote.refund_to });
    if (quote.status !== "pending") throw Errors.ValidationFailed(`Cancellation quote is '${quote.status}' and cannot be confirmed.`);
    if (quote.expires_at && new Date(quote.expires_at).getTime() <= Date.now()) {
      await db.query(`UPDATE duffel_cancellation_quotes SET status='expired' WHERE id=$1 AND status='pending'`, [quote.id]);
      throw Errors.ValidationFailed("Cancellation quote has expired. Request a new preview before confirming.");
    }
    if (booking.status !== "confirmed") throw Errors.ValidationFailed(`Booking is '${booking.status}', not confirmed; cancellation cannot proceed.`);
    const claim = await db.query(`UPDATE duffel_cancellation_quotes SET status='confirming' WHERE id=$1 AND status='pending' AND (expires_at IS NULL OR expires_at>now()) RETURNING id`, [quote.id]);
    if (!claim.rows.length) throw Errors.ValidationFailed("This cancellation quote is already being confirmed or is no longer current. Check booking status before retrying.");
    try {
      await Bookings.transition(booking.id, "cancel_requested", { actor: req.tenant.apiClientId || "agent", reason: `consultant confirmed Duffel cancellation quote ${quote.supplier_cancellation_id}` });
    } catch (transitionError) {
      await db.query(`UPDATE duffel_cancellation_quotes SET status='pending' WHERE id=$1 AND status='confirming'`, [quote.id]);
      throw transitionError;
    }
    let confirmed;
    try {
      const supplier = getSupplier("duffel");
      confirmed = await supplier.confirmCancellation(quote.supplier_cancellation_id);
      if (!confirmed || !confirmed.confirmed_at) throw new Error("Duffel did not provide confirmed_at; cancellation outcome requires reconciliation.");
    } catch (supplierError) {
      await Bookings.transition(booking.id, "reconciliation_required", { actor: "system", reason: `Duffel cancellation confirmation outcome is ambiguous: ${supplierError.message}` });
      await db.query(`UPDATE duffel_cancellation_quotes SET status='reconciliation_required' WHERE id=$1`, [quote.id]);
      throw Errors.SupplierUnavailable("Duffel cancellation outcome is ambiguous. Booking is in reconciliation; do not retry or promise a refund until the supplier order is checked.");
    }
    // Keep local persistence failures outside the supplier-call catch: once
    // Duffel confirms cancellation, a DB failure must not be misclassified as
    // an ambiguous supplier outcome or trigger an illegal state transition.
    await Bookings.transition(booking.id, "cancelled", { actor: "duffel", reason: "Duffel confirmed order cancellation" });
    await db.query(`UPDATE duffel_cancellation_quotes SET status='confirmed',confirmed_by=$2,confirmed_at=now(),supplier_response=$3 WHERE id=$1`, [quote.id, req.tenant.apiClientId || "agent", confirmed]);
    return res.json({ bookingId: booking.id, status: "cancelled", supplierCancellationId: quote.supplier_cancellation_id, refundAmount: quote.refund_amount == null ? null : Number(quote.refund_amount), refundCurrency: quote.refund_currency, refundTo: quote.refund_to, customerRefundInitiated: false });
  } catch (err) { next(err); }
});

// GET /v1/flights/offers/:offerId — offer detail
router.get("/offers/:offerId", async (req, res, next) => {
  try {
    const offer = await Offers.get(req.params.offerId, req.tenant.agencyId);
    if (!offer) throw Errors.NotFound("Offer");
    if (new Date(offer.expires_at) < new Date()) throw Errors.OfferExpired(offer.id);
    res.json({ offerId: offer.id, ...offer.payload });
  } catch (err) {
    next(err);
  }
});

// POST /v1/flights/offers/:offerId/validate — reprice/unlock before booking (T-045)
router.post("/offers/:offerId/validate", async (req, res, next) => {
  try {
    const offer = await Offers.get(req.params.offerId, req.tenant.agencyId);
    if (!offer) throw Errors.NotFound("Offer");
    if (new Date(offer.expires_at) < new Date()) throw Errors.OfferExpired(offer.id);

    const supplier = getSupplier(offer.supplier_code);
    const result = await supplier.validateOffer(offer.supplier_offer_ref);
    const latest = result.offer || null;
    const samePrice = latest && Number(latest.price) === Number(offer.price) && String(latest.currency).toUpperCase() === String(offer.currency).toUpperCase();
    res.json({ offerId: offer.id, valid: Boolean(result.valid && samePrice), reason: samePrice ? null : "price_changed", offer: latest });
  } catch (err) {
    next(err);
  }
});

// POST /v1/flights/bookings — create booking (T-046, idempotent T-074, race-safe)
router.post("/bookings", requireIdempotencyKey, validateBody(flightBookingSchema), async (req, res, next) => {
  try {
    // The whole flow (ordering, idempotency, crash-safety, failure classification) lives in
    // services/flightBookingExecutor.js, where it is covered by the R01–R16 failure-scenario tests.
    const r = await executeFlightBooking(
      { agencyId: req.tenant.agencyId, idempotencyKey: req.idempotencyKey, body: req.body },
      { Offers, Bookings, getSupplier, hashRequestBody, newId: uuid }
    );
    if (r.replay) return res.status(200).json(toBookingResponse(r.booking));
    // 202 = accepted, outcome still to come (async supplier); 201 = the supplier answered synchronously.
    res.status(r.httpStatus).json({ ...toBookingResponse(r.booking), supplier: r.supplierRaw, async: r.async });
  } catch (err) {
    next(err);
  }
});

// GET /v1/flights/bookings/:bookingId — status, refreshed from the supplier while the booking is still open.
// Uses the same shared sync as the background poller, so the rules for what counts as
// confirmed/failed/needs-attention live in one place (domain/liveBookingState.js).
// A supplier outage during refresh never fails the read: the stored state is returned.
const OPEN_STATES = ["pending", "processing", "ticketing_pending", "reconciliation_required"];
router.get("/bookings/:bookingId", async (req, res, next) => {
  try {
    const booking = await Bookings.get(req.params.bookingId, req.tenant.agencyId);
    if (!booking) throw Errors.NotFound("Booking");
    if (OPEN_STATES.includes(booking.status) && supplierBookingId(booking)) {
      try {
        const { booking: updated, live } = await syncBooking(booking, { Bookings, getSupplier, actor: "system" });
        try { await syncTripItemForBooking(updated); }
        catch (syncErr) { console.error(JSON.stringify({ event: "trip_item_sync_failed", bookingId: updated.id, error: syncErr.message })); }
        return res.json({ ...toBookingResponse(updated), supplierState: live.status, normalizedState: live.state, terminal: live.terminal, manualBooking: live.manualBooking, question: live.question, heldAmount: live.heldAmount, chargedAmount: live.chargedAmount, currency: live.currency, failureReason: live.failureReason, declineReason: live.declineReason, sandbox: live.raw && live.raw.sandbox === true });
      } catch (syncErr) {
        console.error(JSON.stringify({ event: "booking_refresh_failed", bookingId: booking.id, error: syncErr.message }));
        return res.json({ ...toBookingResponse(booking), refreshFailed: true });
      }
    }
    try { await syncTripItemForBooking(booking); }
    catch (syncErr) { console.error(JSON.stringify({ event: "trip_item_sync_failed", bookingId: booking.id, error: syncErr.message })); }
    res.json(toBookingResponse(booking));
  } catch (err) { next(err); }
});

// POST /v1/flights/bookings/:bookingId/answer — answer the supplier's open question
// (suppliers with capabilities.supportsAnswer). The round value is echoed to prevent stale-answer races.
router.post("/bookings/:bookingId/answer", validateBody(flightBookingAnswerSchema), async (req, res, next) => {
  try {
    const booking = await Bookings.get(req.params.bookingId, req.tenant.agencyId);
    if (!booking) throw Errors.NotFound("Booking");
    const supplier = getSupplier(booking.supplier_code);
    if (!supplier.capabilities.supportsAnswer) throw Errors.NotSupported("This supplier does not ask booking questions.");
    if (!supplierBookingId(booking) || !["pending", "processing"].includes(booking.status)) {
      throw Errors.ValidationFailed("This booking has no answerable supplier question.");
    }
    const result = await supplier.answer(supplierBookingId(booking), req.body);
    await Bookings.recordSupplierAudit(booking.id, booking.supplier_code, req.body, result.raw, result.status);
    res.json({ bookingId: booking.id, answerStatus: result.status, message: "Answer submitted. Continue polling the booking for its updated state." });
  } catch (err) { next(err); }
});

// POST /v1/flights/bookings/:bookingId/stop — request supplier-side stop (capabilities.supportsStop).
router.post("/bookings/:bookingId/stop", async (req, res, next) => {
  try {
    const booking = await Bookings.get(req.params.bookingId, req.tenant.agencyId);
    if (!booking) throw Errors.NotFound("Booking");
    const supplier = getSupplier(booking.supplier_code);
    if (!supplier.capabilities.supportsStop) throw Errors.NotSupported("This supplier does not support stopping a booking in progress.");
    if (!supplierBookingId(booking) || !OPEN_STATES.includes(booking.status)) {
      throw Errors.ValidationFailed("This booking cannot be stopped in its current state.");
    }
    const result = await supplier.stop(supplierBookingId(booking));
    await Bookings.recordSupplierAudit(booking.id, booking.supplier_code, { action: "stop" }, result.raw, result.status);
    res.json({ bookingId: booking.id, stopStatus: result.status, message: "Stop request submitted. Poll the booking for its final state." });
  } catch (err) { next(err); }
});

function toBookingResponse(booking) {
  return {
    bookingId: booking.id,
    status: booking.status,
    supplierReference: booking.supplier_reference,
    bookingUrl: booking.checkout_url, // now persisted (migration 004) — survives past the initial response
    createdAt: booking.created_at,
  };
}

module.exports = router;
