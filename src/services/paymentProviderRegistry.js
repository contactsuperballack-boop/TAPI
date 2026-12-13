// Select the payment adapter explicitly. Mock remains the safe default; Paystack
// is activated only with PAYMENT_PROVIDER=paystack and a server-side secret.
const { MockPaymentProvider } = require("./adapters/mockPaymentProvider");
const { PaystackPaymentProvider } = require("./adapters/paystackPaymentProvider");

let paymentProvider;
function getPaymentProvider() {
  if (paymentProvider) return paymentProvider;
  const selected = String(process.env.PAYMENT_PROVIDER || "mock").toLowerCase();
  if (process.env.NODE_ENV === "production" && selected !== "paystack") {
    throw new Error("Production must use an explicitly configured real payment provider; MockPaymentProvider is disabled.");
  }
  if (selected === "paystack") {
    if (process.env.PAYSTACK_ENABLED !== "true") throw new Error("Paystack is selected but PAYSTACK_ENABLED is not true.");
    const secretKey = process.env.PAYSTACK_SECRET_KEY || "";
    if (!/^sk_(test|live)_/.test(secretKey)) throw new Error("PAYSTACK_SECRET_KEY must be a Paystack test or live secret key.");
    if (secretKey.startsWith("sk_live_") && process.env.PAYSTACK_LIVE_PAYMENTS_ENABLED !== "true") {
      throw new Error("Live Paystack collection is blocked until PAYSTACK_LIVE_PAYMENTS_ENABLED=true is explicitly approved.");
    }
    if (process.env.NODE_ENV === "production" && !process.env.PAYSTACK_WEBHOOK_SECRET) {
      throw new Error("Production Paystack requires the current webhook signing secret (whsec_...).");
    }
    paymentProvider = new PaystackPaymentProvider({
      secretKey,
      webhookSecret: process.env.PAYSTACK_WEBHOOK_SECRET,
      timeoutMs: Number(process.env.PAYSTACK_TIMEOUT_MS) || 15000,
    });
    return paymentProvider;
  }
  if (selected !== "mock") throw new Error(`Unsupported PAYMENT_PROVIDER '${selected}'.`);
  paymentProvider = new MockPaymentProvider({ webhookSecret: process.env.MOCK_PAYMENT_WEBHOOK_SECRET });
  paymentProvider.code = "mock";
  return paymentProvider;
}

function resetPaymentProviderForTests() { paymentProvider = null; }
module.exports = { getPaymentProvider, resetPaymentProviderForTests };
