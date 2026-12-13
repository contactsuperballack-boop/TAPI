const DEFAULT_PAYMENT_WINDOW_MINUTES = 20;

function configuredPrepaymentSuppliers(env = process.env) {
  return new Set(String(env.PAY_FIRST_SUPPLIERS || "")
    .split(",").map((v) => v.trim().toLowerCase()).filter(Boolean));
}

function requiresPrepayment(supplierCode, env = process.env) {
  return configuredPrepaymentSuppliers(env).has(String(supplierCode || "").toLowerCase());
}

function paymentWindowMinutes(env = process.env) {
  const n = Number(env.PAY_FIRST_WINDOW_MINUTES || DEFAULT_PAYMENT_WINDOW_MINUTES);
  if (!Number.isInteger(n) || n < 5 || n > 60) return DEFAULT_PAYMENT_WINDOW_MINUTES;
  return n;
}

function classifyPrepaymentOutcome({ paymentStatus, bookingStatus }) {
  if (paymentStatus === "refunded") return "refunded";
  if (paymentStatus === "refund_pending") return "refund_pending";
  if (["failed", "cancelled"].includes(bookingStatus)) return paymentStatus === "captured" ? "refund_pending" : "failed";
  if (bookingStatus === "confirmed") return "confirmed";
  if (bookingStatus === "ticketing_pending") return "ticketing_pending";
  if (bookingStatus === "reconciliation_required") return "reconciliation_required";
  if (paymentStatus === "captured") return "captured";
  return "pending";
}

function isPaymentWindowExpired(dueAt, now = new Date()) {
  const due = dueAt instanceof Date ? dueAt : new Date(dueAt);
  return Number.isFinite(due.getTime()) && due.getTime() <= now.getTime();
}

function assertCapturedAmount({ capturedMinor, approvedMinor, currency = "NGN" }) {
  if (currency !== "NGN" || !Number.isSafeInteger(Number(capturedMinor)) ||
      !Number.isSafeInteger(Number(approvedMinor)) || Number(capturedMinor) <= 0 ||
      Number(capturedMinor) !== Number(approvedMinor)) {
    const err = new Error("Captured payment does not exactly match the approved NGN amount.");
    err.code = "PREPAYMENT_AMOUNT_MISMATCH";
    throw err;
  }
  return true;
}

module.exports = {
  DEFAULT_PAYMENT_WINDOW_MINUTES, configuredPrepaymentSuppliers, requiresPrepayment,
  paymentWindowMinutes, classifyPrepaymentOutcome, isPaymentWindowExpired, assertCapturedAmount,
};
