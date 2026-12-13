const { convertUp } = require("./fx");

// Build the supplier-currency subtotal before conversion. Markup is stored as
// integer basis points and rounded UP to a minor unit; this prevents a quote
// from collecting less than the configured percentage on a fractional result.
function priceForCustomer({ quote, supplierAmountMinor, markupBps = 0, serviceFeeMinor = 0 }) {
  if (!Number.isSafeInteger(supplierAmountMinor) || supplierAmountMinor <= 0) throw new Error("supplierAmountMinor must be a positive safe integer");
  if (!Number.isInteger(markupBps) || markupBps < 0 || markupBps > 10000) throw new Error("markupBps must be an integer between 0 and 10000");
  if (!Number.isSafeInteger(serviceFeeMinor) || serviceFeeMinor < 0) throw new Error("serviceFeeMinor must be a non-negative safe integer");
  const markupMinor = Number((BigInt(supplierAmountMinor) * BigInt(markupBps) + 9999n) / 10000n);
  const pricedBaseMinor = supplierAmountMinor + markupMinor + serviceFeeMinor;
  if (!Number.isSafeInteger(pricedBaseMinor)) throw new Error("priced supplier amount is too large");
  return { supplierAmountMinor, markupBps, markupMinor, serviceFeeMinor, pricedBaseMinor, customerTotalMinor: convertUp(quote, pricedBaseMinor) };
}

module.exports = { priceForCustomer };
