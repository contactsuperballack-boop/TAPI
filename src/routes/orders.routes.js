const express = require("express");
const { Orders, Payments, Offers, Bookings, hashRequestBody } = require("../repositories");
const db = require("../db");
const { requireIdempotencyKey } = require("../middleware/idempotency");
const { Errors } = require("../domain/errors");
const { computeOrderPricing } = require("../domain/pricing");
const { getPaymentProvider } = require("../services/paymentProviderRegistry");
const { createOrderSchema, validateBody } = require("../validation/schemas");

const router = express.Router();

// POST /v1/orders — create an order around one or more existing bookings (T-070, T-071)
router.post("/", requireIdempotencyKey, validateBody(createOrderSchema), async (req, res, next) => {
  try {
    const { bookingIds, customerId } = req.body;

    // Idempotency is checked FIRST, before any booking validation. This is
    // the fix for a confirmed bug: checking "is this booking already
    // attached to an order" before checking "did this idempotency key
    // already create that exact order" meant a legitimate retry — which
    // sees its own already-attached booking — was rejected with a 400
    // instead of returning the original order. A retry must be
    // indistinguishable from success, not something that requires the
    // booking to still be unclaimed.
    const existingOrder = await Orders.findByIdempotencyKey(req.tenant.agencyId, req.idempotencyKey);
    if (existingOrder) {
      return res.status(200).json(toOrderResponse(existingOrder));
    }

    // Every booking must belong to this agency, exist, and actually be
    // confirmed — you can't invoice something that might still fail or
    // require further customer action. This mirrors the same "don't trust
    // a supplier's success signal" discipline as the booking-state mapper.
    const bookings = [];
    for (const id of bookingIds) {
      const booking = await Bookings.get(id, req.tenant.agencyId);
      if (!booking) throw Errors.NotFound(`Booking ${id}`);
      if (booking.status !== "confirmed") {
        throw Errors.ValidationFailed(`Booking ${id} is '${booking.status}', not 'confirmed' — cannot be added to an order yet.`);
      }
      if (booking.order_id) {
        throw Errors.ValidationFailed(`Booking ${id} already belongs to order ${booking.order_id}.`);
      }
      bookings.push(booking);
    }

    const offers = [];
    for (const b of bookings) {
      const offer = await Offers.get(b.offer_id, req.tenant.agencyId);
      if (!offer) throw Errors.Internal(`Offer for booking ${b.id} missing — data integrity issue.`);
      offers.push(offer);
    }

    const pricing = computeOrderPricing(offers); // throws on mixed currency

    const { order, isNew } = await Orders.createOrGetExisting({
      agencyId: req.tenant.agencyId,
      customerId,
      bookingIds,
      idempotencyKey: req.idempotencyKey,
      pricing,
    });

    res.status(isNew ? 201 : 200).json(toOrderResponse(order));
  } catch (err) {
    next(err);
  }
});

// GET /v1/orders/:orderId
router.get("/:orderId", async (req, res, next) => {
  try {
    const order = await Orders.get(req.params.orderId, req.tenant.agencyId);
    if (!order) throw Errors.NotFound("Order");
    const bookings = await Orders.listBookings(order.id, req.tenant.agencyId);
    const payment = await Payments.getByOrderId(order.id, req.tenant.agencyId);
    res.json({ ...toOrderResponse(order), bookingIds: bookings.map((b) => b.id), payment: payment ? toPaymentResponse(payment) : null });
  } catch (err) {
    next(err);
  }
});

// POST /v1/orders/:orderId/pay — initiate payment (T-072, idempotent, retryable on prior failure)
router.post("/:orderId/pay", requireIdempotencyKey, async (req, res, next) => {
  try {
    const order = await Orders.get(req.params.orderId, req.tenant.agencyId);
    if (!order) throw Errors.NotFound("Order");
    if (order.status !== "open") {
      throw Errors.ValidationFailed(`Order ${order.id} is '${order.status}', not 'open' — cannot initiate payment.`);
    }

    const provider = getPaymentProvider();
    let payableAmount = order.total_price;
    let payableCurrency = order.currency;
    let customerEmail = req.body && (req.body.customerEmail || req.body.email) || null;
    if (provider.code === "paystack") {
      let details;
      try { details = await Orders.getPaystackPaymentDetails(order.id, req.tenant.agencyId); }
      catch (detailError) {
        if (detailError.code === "NGN_CUSTOMER_APPROVAL_REQUIRED") throw Errors.ValidationFailed(detailError.message);
        throw detailError;
      }
      if (!details || !details.email && !customerEmail) throw Errors.ValidationFailed("A customer email is required for Paystack checkout.");
      customerEmail = details.email || customerEmail;
      if (details.currency !== "NGN") throw Errors.ValidationFailed("Paystack checkout accepts NGN only. Create and approve an exact NGN FX quote for every foreign-currency booking before payment.");
      payableAmount = details.amount;
      payableCurrency = "NGN";
    }
    const { payment, isNew } = await Payments.createOrGetExisting({
      agencyId: req.tenant.agencyId,
      orderId: order.id,
      provider: provider.code || "mock",
      amount: payableAmount,
      currency: payableCurrency,
      idempotencyKey: req.idempotencyKey,
    });

    if (!isNew && payment.provider_ref) {
      // A persisted checkout is safe to return. A reference without a URL
      // means the previous initialize response was ambiguous; do not create
      // a second charge attempt automatically.
      if (provider.code === "paystack" && !payment.checkout_url) {
        return res.status(202).json({ ...toPaymentResponse(payment), reconciliationRequired: true });
      }
      return res.status(200).json(toPaymentResponse(payment));
    }

    // Either a brand-new payment, OR a retry where the previous attempt
    // created a payment row but never got a provider_ref back (the
    // provider.createCheckout() call itself failed or the process died
    // before it completed). Fix for a confirmed bug: this used to return
    // the stale checkout-less payment forever, permanently stranding the
    // client with no way to actually pay. Now it retries the provider call
    // against the SAME payment record and idempotency key.
    let checkout;
    try {
      checkout = await provider.createCheckout({
        orderId: order.id,
        amount: payableAmount,
        currency: payableCurrency,
        idempotencyKey: req.idempotencyKey,
        customerEmail,
        callbackUrl: resolvePaystackCallbackUrl(req.body && req.body.callbackUrl),
      });
    } catch (err) {
      if (provider.code === "paystack" && err.definitive !== true && err.providerRef) {
        await Payments.setProviderRef(payment.id, err.providerRef, null);
        return res.status(202).json({ ...toPaymentResponse(payment), providerRef: err.providerRef, reconciliationRequired: true });
      }
      throw err;
    }
    const updated = await Payments.setProviderRef(payment.id, checkout.providerRef, checkout.checkoutUrl);

    res.status(201).json(toPaymentResponse(updated));
  } catch (err) {
    next(err);
  }
});

// POST /v1/orders/:orderId/refund — T-076. Requires a captured payment.
router.post("/:orderId/refund", requireIdempotencyKey, async (req, res, next) => {
  try {
    const order = await Orders.get(req.params.orderId, req.tenant.agencyId);
    if (!order) throw Errors.NotFound("Order");

    const payment = await Payments.getByOrderId(order.id, req.tenant.agencyId);
    const priorRefund = await Payments.getRefundRequestByIdempotencyKey(req.tenant.agencyId, req.idempotencyKey);
    if (priorRefund && priorRefund.order_id !== order.id) throw Errors.ValidationFailed("Refund idempotency key was already used for another order.");
    if (priorRefund && priorRefund.status !== "reconciliation_required") {
      if (priorRefund.status === "failed") return res.status(409).json({ orderId: order.id, status: "refund_failed", refund: { reference: priorRefund.provider_refund_reference, status: "failed", alreadyProcessed: true } });
      return res.status(priorRefund.status === "processed" ? 200 : 202).json({ orderId: order.id, status: priorRefund.status === "processed" ? "cancelled" : "refund_pending", refund: { reference: priorRefund.provider_refund_reference, status: priorRefund.status, alreadyProcessed: true } });
    }
    const activeRefund = payment && await Payments.findActiveRefundForPayment(payment.id);
    if (activeRefund && (!priorRefund || activeRefund.id !== priorRefund.id)) {
      return res.status(409).json({ orderId: order.id, status: "refund_pending", refund: { reference: activeRefund.provider_refund_reference, status: activeRefund.status, detail: "A refund is already in progress for this payment." } });
    }

    // Fix for a confirmed bug: idempotency was checked against order.status,
    // but a successful refund CHANGES order.status to 'cancelled' — so a
    // retry (network blip before the client saw the first response, etc.)
    // would hit "order is not 'paid'" and return an error instead of the
    // original success. Checking payment.status first makes a retry after
    // a successful refund a no-op that returns the same result, not a
    // different failure mode than the first call.
    if (payment && payment.status === "refunded") {
      return res.json({ orderId: order.id, status: "cancelled", refund: { status: "refunded", alreadyProcessed: true } });
    }

    if (order.status !== "paid") {
      throw Errors.ValidationFailed(`Order ${order.id} is '${order.status}', not 'paid' — nothing to refund.`);
    }
    if (!payment || payment.status !== "captured") {
      throw Errors.ValidationFailed(`Order ${order.id} has no captured payment to refund.`);
    }

    const bookings = await Orders.listBookings(order.id, req.tenant.agencyId);

    // Transition to refund_pending BEFORE calling the provider — this is
    // "we've initiated a refund attempt," recorded even if the provider
    // call itself fails, so the booking never silently stays 'confirmed'
    // while money is mid-refund.
    //
    // Tracks which booking IDs were actually transitioned in a local array
    // rather than re-checking `booking.status` later — that in-memory
    // value is a snapshot from the initial fetch above and never updates
    // after the DB transition, so checking it again in the catch block or
    // after the transaction would always see the stale pre-transition value.
    const refundPendingBookingIds = [];
    for (const booking of bookings) {
      if (["confirmed", "refund_failed"].includes(booking.status)) {
        await Bookings.transition(booking.id, "refund_pending", { actor: req.tenant.apiClientId, reason: "order refund initiated" });
        refundPendingBookingIds.push(booking.id);
      }
    }

    const provider = getPaymentProvider();
    // Persist the deterministic Paystack refund reference BEFORE calling the
    // provider. A very fast webhook can then be correlated even if it arrives
    // before POST /refund returns to this request.
    if (provider.code === "paystack") {
      await Payments.recordRefundRequest({ agencyId: req.tenant.agencyId, orderId: order.id, paymentId: payment.id,
        provider: provider.code, providerRefundReference: provider.getRefundReference(req.idempotencyKey),
        amountMinor: Number(payment.captured_minor || 0), currency: payment.currency,
        idempotencyKey: req.idempotencyKey, status: "reconciliation_required" });
    }
    // Paystack's unique refund reference lets retries retrieve the original
    // request rather than create a second refund. The mock uses its local memo.
    let result;
    try {
      result = await provider.refund({ providerRef: payment.provider_ref, amount: payment.amount, amountMinor: Number(payment.captured_minor || 0), idempotencyKey: req.idempotencyKey });
    } catch (err) {
      if (provider.code === "paystack" && err.definitive !== true && err.refundReference) {
        await Payments.recordRefundRequest({ agencyId: req.tenant.agencyId, orderId: order.id, paymentId: payment.id,
          provider: provider.code, providerRefundReference: err.refundReference, amountMinor: Number(payment.captured_minor || 0),
          currency: payment.currency, idempotencyKey: req.idempotencyKey, status: "reconciliation_required" });
        return res.status(202).json({ orderId: order.id, status: "refund_reconciliation_required", refund: { reference: err.refundReference, status: "reconciliation_required" } });
      }
      if (provider.code === "paystack" && err.definitive === true) {
        await Payments.updatePaystackRefundStatus(provider.getRefundReference(req.idempotencyKey), "refund_failed", null);
      } else {
        for (const bookingId of refundPendingBookingIds) {
          await Bookings.transition(bookingId, "refund_failed", { actor: "system", reason: `provider refund failed: ${err.message}` });
        }
      }
      throw err;
    }

    if (provider.code === "paystack") {
      const providerStatus = String(result.status || "").toLowerCase();
      const finalProcessed = ["processed", "success", "refunded"].includes(providerStatus);
      await Payments.recordRefundRequest({ agencyId: req.tenant.agencyId, orderId: order.id, paymentId: payment.id,
        provider: provider.code, providerRefundReference: result.refundReference || provider.getRefundReference(req.idempotencyKey),
        amountMinor: Number(result.refundedMinor || payment.captured_minor || 0),
        currency: result.currency || payment.currency, idempotencyKey: req.idempotencyKey,
        status: finalProcessed ? "processing" : (["pending", "processing"].includes(providerStatus) ? providerStatus : "reconciliation_required") });
      if (finalProcessed) await Payments.updatePaystackRefundStatus(result.refundReference || provider.getRefundReference(req.idempotencyKey), "refund_processed", null);
      const latestRefund = await Payments.getRefundRequestByIdempotencyKey(req.tenant.agencyId, req.idempotencyKey);
      if (latestRefund && latestRefund.status === "processed") return res.json({ orderId: order.id, status: "cancelled", refund: { ...result, status: "processed" } });
      if (latestRefund && latestRefund.status === "failed") return res.status(409).json({ orderId: order.id, status: "refund_failed", refund: { ...result, status: "failed" } });
      return res.status(202).json({ orderId: order.id, status: "refund_pending", refund: result });
    }

    // Local state updates wrapped in a transaction for providers whose refund
    // result is already final. Paystack normally settles asynchronously and
    // is finalised only by refund.processed webhook above.
    const { order: updatedOrder } = await db.withTransaction(async (tx) => {
      await tx.query(`UPDATE payments SET status='refunded' WHERE id=$1`, [payment.id]);
      const { rows } = await tx.query(`UPDATE orders SET status='cancelled' WHERE id=$1 RETURNING *`, [order.id]);
      return { order: rows[0] };
    });

    for (const bookingId of refundPendingBookingIds) {
      await Bookings.transition(bookingId, "refunded", { actor: "system", reason: "provider confirmed refund" });
    }

    res.json({ orderId: updatedOrder.id, status: updatedOrder.status, refund: result });
  } catch (err) {
    next(err);
  }
});


function resolvePaystackCallbackUrl(candidate) {
  const configured = process.env.PAYSTACK_CALLBACK_URL;
  if (!candidate) return configured || undefined;
  try {
    const requested = new URL(candidate);
    const publicApp = new URL(process.env.PUBLIC_APP_URL || `http://localhost:${process.env.PORT || 3000}`);
    // Only allow the configured application origin and its app route. This
    // prevents the checkout endpoint becoming an arbitrary redirector.
    const appPath = requested.pathname === "/app" || requested.pathname.startsWith("/app/");
    if (requested.origin !== publicApp.origin || !appPath || requested.username || requested.password) return configured || undefined;
    return requested.toString();
  } catch (_) { return configured || undefined; }
}

function toOrderResponse(order) {
  return {
    orderId: order.id,
    status: order.status, // open | paid | cancelled
    currency: order.currency,
    supplierCost: order.supplier_cost,
    markupAmount: order.markup_amount,
    serviceFee: order.service_fee,
    taxAmount: order.tax_amount,
    totalPrice: order.total_price,
    createdAt: order.created_at,
  };
}

function toPaymentResponse(payment) {
  return {
    paymentId: payment.id,
    orderId: payment.order_id,
    status: payment.status, // pending | authorized | captured | failed | refunded | disputed
    amount: payment.amount,
    currency: payment.currency,
    checkoutUrl: payment.checkout_url || null, // persisted (migration 007) — survives past the initial response
    createdAt: payment.created_at,
  };
}

module.exports = router;
