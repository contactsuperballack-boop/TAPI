// Provider webhook receiver. It is mounted with express.raw() before the JSON
// parser; signatures are checked over the exact bytes received from the PSP.
// A customer redirect/callback is never allowed to mark an order paid.
const express = require("express");
const { Payments } = require("../repositories");
const { getPaymentProvider } = require("../services/paymentProviderRegistry");
const { OpsCases } = require("../repositories/opsCases");
const { openForSettlementEscalation } = require("../services/opsCaseService");
const { writeAuditEvent } = require("../middleware/auditLog");

const router = express.Router();

router.post("/webhook", async (req, res, next) => {
  try {
    const provider = getPaymentProvider();
    const rawBody = req.body;
    if (!provider.verifyWebhookSignature(rawBody, req.headers)) {
      return res.status(401).json({ code: "INVALID_WEBHOOK_SIGNATURE", detail: "Webhook signature verification failed." });
    }
    const event = provider.parseWebhookEvent(rawBody);

    // Paystack refunds settle asynchronously. A 200 from POST /refund means
    // queued, not that the customer has received the money. Only the signed
    // refund.processed event can finalise the refund in TAPI.
    if (provider.code === "paystack" && ["refund_pending", "refund_processed", "refund_failed"].includes(event.status)) {
      const refund = await Payments.findRefundRequestByProviderReference(event.refundReference);
      if (!refund) return res.status(200).json({ received: true, unknownRefund: true });
      const result = await Payments.updatePaystackRefundStatus(event.refundReference, event.status, event.eventId);
      if (event.status === "refund_failed" && result.found) {
        const payment = await Payments.get(refund.payment_id, refund.agency_id);
        if (payment) {
          await writeAuditEvent({ agencyId: payment.agency_id, actor: "paystack-webhook", action: "PAYSTACK_REFUND_FAILED", resourceType: "payment", resourceId: payment.id, metadata: { orderId: refund.order_id, refundReference: event.refundReference } });
          await openForSettlementEscalation({ payment, orderId: refund.order_id, code: "REFUND_FAILED", detail: "Paystack reported that the customer refund failed; manual reconciliation is required.", OpsCases });
        }
      }
      return res.status(200).json({ received: true, refundStatus: result.status || "ignored", alreadyProcessed: !!result.alreadyProcessed });
    }

    if (!event.providerRef || !["captured", "failed", "authorized"].includes(event.status)) {
      return res.status(200).json({ received: true, ignored: true });
    }
    const payment = await Payments.findByProviderRef(provider.code || "mock", event.providerRef);
    if (!payment) return res.status(provider.code === "paystack" ? 200 : 404).json({ code: "UNKNOWN_PAYMENT_REFERENCE", received: provider.code === "paystack" });

    if (payment.status === "captured" || payment.status === "failed" || payment.status === "refunded" || payment.status === "voided" ||
        (event.status === "authorized" && payment.status !== "pending")) {
      return res.status(200).json({ received: true, alreadyProcessed: true });
    }

    if (event.status === "authorized") {
      if (Number(event.amount) !== Number(payment.amount) || event.currency !== payment.currency) {
        return res.status(409).json({ code: "WEBHOOK_AMOUNT_MISMATCH", detail: "Authorisation amount/currency does not match the stored payment." });
      }
      await Payments.markAuthorizedFromWebhook(payment.id, { amountMinor: require("../domain/money").toMinor(payment.amount, payment.currency), expiresAt: event.authorizationExpiresAt, eventId: event.eventId });
      return res.status(200).json({ received: true });
    }

    if (provider.code === "paystack") {
      // The signature proves origin, while the verify endpoint proves the
      // reference/status/amount/currency that Paystack currently records.
      const verified = await provider.verifyTransaction(event.providerRef);
      const expectedStatus = event.status === "captured" ? "success" : event.status;
      if (verified.providerRef !== event.providerRef || verified.status !== expectedStatus ||
          Number(verified.amountMinor) !== Number(event.amountMinor) || verified.currency !== event.currency) {
        return res.status(409).json({ code: "PAYSTACK_VERIFICATION_MISMATCH", detail: "Webhook and server-side transaction verification do not agree. Payment was not fulfilled." });
      }
    }

    if (event.status === "captured") {
      if (Number(event.amount) !== Number(payment.amount) || event.currency !== payment.currency) {
        return res.status(409).json({ code: "WEBHOOK_AMOUNT_MISMATCH", detail: "Verified amount/currency does not match the stored payment." });
      }
      try {
        await Payments.markCapturedAndOrderPaid(payment.id, payment.order_id, event.eventId);
      } catch (err) {
        if (err.code === "BOOKING_NOT_CAPTURABLE") return res.status(409).json({ code: err.code, detail: err.message });
        throw err;
      }
    } else if (event.status === "failed") {
      await Payments.markFailedFromWebhook(payment.id);
    }
    return res.status(200).json({ received: true });
  } catch (err) { next(err); }
});

module.exports = router;
