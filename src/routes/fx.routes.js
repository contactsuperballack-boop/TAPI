const express = require("express");
const { FxQuotes } = require("../repositories");
const { StaticFxProvider } = require("../services/fxProvider.interface");
const { buildQuote } = require("../domain/fx");
const { priceForCustomer } = require("../domain/fxPricing");
const { toMinor, fromMinor } = require("../domain/money");
const { Errors } = require("../domain/errors");

const router = express.Router();

// Exact-amount, short-lived quote. Static rates are strictly non-production;
// production remains disabled until a real, approved FX source is integrated.
router.post("/quotes", async (req, res, next) => {
  try {
    const { baseCurrency, quoteCurrency = "NGN", baseAmount, supplierOfferId, bufferBps } = req.body || {};
    if (!/^[A-Z]{3}$/.test(String(baseCurrency || "")) || !/^[A-Z]{3}$/.test(String(quoteCurrency || ""))) {
      throw Errors.ValidationFailed("baseCurrency and quoteCurrency must be ISO 4217 codes.");
    }
    if (typeof baseAmount !== "string" && typeof baseAmount !== "number") throw Errors.ValidationFailed("baseAmount is required.");
    const baseAmountMinor = toMinor(baseAmount, baseCurrency);
    if (baseAmountMinor <= 0) throw Errors.ValidationFailed("baseAmount must be positive.");
    if (supplierOfferId != null && (typeof supplierOfferId !== "string" || supplierOfferId.length > 200)) throw Errors.ValidationFailed("supplierOfferId is invalid.");

    if (process.env.NODE_ENV === "production") throw Errors.SupplierUnavailable("No production FX rate provider has been approved. Static development rates are disabled in production.");
    const provider = new StaticFxProvider();
    const { rate, asOf, source } = await provider.getRate(baseCurrency, quoteCurrency);
    const quote = buildQuote({ baseCurrency, quoteCurrency, midRate: rate, bufferBps: bufferBps == null ? undefined : Number(bufferBps), asOf, source });
    const markupPercent = Number(process.env.ORDER_MARKUP_PERCENT || 0);
    if (!Number.isFinite(markupPercent) || markupPercent < 0 || markupPercent > 100 || !Number.isInteger(markupPercent * 100)) throw Errors.ValidationFailed("ORDER_MARKUP_PERCENT must be between 0 and 100 with at most two decimal places.");
    const markupBps = Math.round(markupPercent * 100);
    const serviceFeeMinor = toMinor(process.env.ORDER_SERVICE_FEE_FLAT || "0", baseCurrency);
    if (serviceFeeMinor < 0) throw Errors.ValidationFailed("ORDER_SERVICE_FEE_FLAT cannot be negative.");
    const pricing = priceForCustomer({ quote, supplierAmountMinor: baseAmountMinor, markupBps, serviceFeeMinor });
    const { markupMinor, pricedBaseMinor, customerTotalMinor: quoteAmountMinor } = pricing;
    const row = await FxQuotes.create(req.tenant.agencyId, {
      ...quote, baseAmountMinor, quoteAmountMinor, supplierOfferId: supplierOfferId || null, markupBps, serviceFeeMinor,
    });
    res.status(201).json({
      quoteId: row.id, baseCurrency, quoteCurrency, baseAmount: fromMinor(baseAmountMinor, baseCurrency),
      customerTotal: fromMinor(quoteAmountMinor, quoteCurrency), customerTotalMinor: quoteAmountMinor,
      midRate: String(rate), bufferBps: quote.buffer_bps, source, asOf, expiresAt: row.expires_at,
      supplierOfferId: row.supplier_offer_id,
    });
  } catch (err) {
    if (err.message && /No static FX rate configured/.test(err.message)) return next(Errors.ValidationFailed("No development FX rate is configured for this currency pair."));
    next(err);
  }
});

router.get("/quotes/:quoteId", async (req, res, next) => {
  try {
    const q = await FxQuotes.get(req.params.quoteId, req.tenant.agencyId);
    if (!q) throw Errors.NotFound("FX quote");
    res.set("Cache-Control", "private, no-store");
    res.json({ quoteId: q.id, baseCurrency: q.base_currency, quoteCurrency: q.quote_currency,
      baseAmountMinor: q.base_amount_minor == null ? null : Number(q.base_amount_minor),
      quoteAmountMinor: q.quote_amount_minor == null ? null : Number(q.quote_amount_minor),
      bufferBps: q.buffer_bps, markupBps: q.markup_bps, serviceFeeMinor: Number(q.service_fee_minor || 0), source: q.source, asOf: q.as_of, expiresAt: q.expires_at,
      consumedAt: q.consumed_at, supplierOfferId: q.supplier_offer_id });
  } catch (err) { next(err); }
});

module.exports = router;
