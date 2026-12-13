const express = require("express");
const { rejectUnknown } = require("../middleware/bodyGuard");
const { SupplierTreasury } = require("../services/supplierTreasury");
const { SupplierLedger } = require("../repositories");
const { toMinor, fromMinor } = require("../domain/money");
const { Errors } = require("../domain/errors");

const router = express.Router();

router.post("/float/movements", rejectUnknown(["supplierCode", "kind", "amount", "currency", "idempotencyKey", "bookingId", "externalReference", "detail", "direction"]), async (req, res, next) => {
  try {
    const { supplierCode = "duffel", kind, amount, currency, idempotencyKey, bookingId, externalReference, detail, direction } = req.body || {};
    if (!/^[a-z][a-z0-9_-]{1,30}$/.test(supplierCode)) throw Errors.ValidationFailed("supplierCode is invalid.");
    if (!idempotencyKey || typeof idempotencyKey !== "string" || idempotencyKey.length > 200) throw Errors.ValidationFailed("idempotencyKey is required (max 200 characters).");
    if (!/^[A-Z]{3}$/.test(String(currency || ""))) throw Errors.ValidationFailed("currency must be an ISO 4217 code.");
    const amountMinor = toMinor(amount, currency);
    const row = await SupplierTreasury.recordMovement({ agencyId: req.tenant.agencyId, supplierCode, kind, amountMinor, currency, idempotencyKey, bookingId, externalReference, detail, recordedBy: req.principal.actor, direction: direction == null ? 1 : Number(direction) });
    const balance = await SupplierTreasury.balance({ agencyId: req.tenant.agencyId, supplierCode, currency });
    res.status(row._created ? 201 : 200).json({ movementId: row.id, supplierCode, kind: row.kind, amount: fromMinor(Number(row.amount_minor), currency), currency, balance: fromMinor(balance.availableMinor, currency), balanceMinor: balance.availableMinor });
  } catch (err) { next(err); }
});

router.get("/float/:supplierCode/:currency", async (req, res, next) => {
  try {
    const { supplierCode, currency } = req.params;
    if (!/^[a-z][a-z0-9_-]{1,30}$/.test(supplierCode) || !/^[A-Z]{3}$/.test(currency)) throw Errors.ValidationFailed("Invalid supplier or currency.");
    const balance = await SupplierTreasury.balance({ agencyId: req.tenant.agencyId, supplierCode, currency });
    res.set("Cache-Control", "private, no-store");
    res.json({ supplierCode, currency, availableMinor: balance.availableMinor, available: fromMinor(balance.availableMinor, currency), source: "tapi_recorded_movements", liveSupplierBalance: false });
  } catch (err) { next(err); }
});

router.post("/supplier-ledger", rejectUnknown(["supplierCode", "kind", "amount", "currency", "idempotencyKey", "bookingId", "orderId", "supplierReference", "detail"]), async (req, res, next) => {
  try {
    const { supplierCode = "duffel", kind, amount, currency, idempotencyKey, bookingId, orderId, supplierReference, detail } = req.body || {};
    if (!/^[a-z][a-z0-9_-]{1,30}$/.test(supplierCode)) throw Errors.ValidationFailed("supplierCode is invalid.");
    if (!/^[A-Z]{3}$/.test(String(currency || ""))) throw Errors.ValidationFailed("currency must be an ISO 4217 code.");
    if (!idempotencyKey || typeof idempotencyKey !== "string" || idempotencyKey.length > 200) throw Errors.ValidationFailed("idempotencyKey is required.");
    const amountMinor = toMinor(amount, currency);
    if (amountMinor <= 0) throw Errors.ValidationFailed("amount must be positive.");
    if (!["supplier_charge", "supplier_refund", "supplier_fee", "fx_adjustment"].includes(kind)) throw Errors.ValidationFailed("Unsupported supplier ledger kind.");
    const row = await SupplierLedger.append({ agencyId: req.tenant.agencyId, supplierCode, kind, amountMinor, currency, idempotencyKey, bookingId, orderId, supplierReference, detail });
    res.status(row ? 201 : 200).json({ recorded: !!row, entryId: row && row.id, supplierCode, kind, amount: fromMinor(amountMinor, currency), currency });
  } catch (err) { next(err); }
});

module.exports = router;
