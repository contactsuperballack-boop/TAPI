import { useEffect, useState } from "react";
import { Banner, Chip, Field, Icon } from "./ui.jsx";
import { formatMoney } from "./format.js";

const storageKey = (tripId) => `tapi.checkout.${tripId}`;

export function CheckoutCard({ api, tripId, item, traveller }) {
  const [email, setEmail] = useState(traveller?.email || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [order, setOrder] = useState(null);
  const [payment, setPayment] = useState(null);

  useEffect(() => {
    const saved = sessionStorage.getItem(storageKey(tripId));
    if (!saved) return;
    try {
      const parsed = JSON.parse(saved);
      if (parsed.bookingId !== item.booking_id) return;
      setOrder({ orderId: parsed.orderId, status: "open" });
      let active = true;
      let attempts = 0;
      const poll = async () => {
        while (active && attempts++ < 20) {
          try {
            const latest = await api.getOrder(parsed.orderId);
            if (!active) return;
            setOrder(latest);
            setPayment(latest.payment || null);
            if (latest.status === "paid" || latest.payment?.status === "captured") return;
          } catch (_) { /* temporary network / webhook delay */ }
          await new Promise((resolve) => setTimeout(resolve, 2500));
        }
      };
      poll();
      return () => { active = false; };
    } catch (_) { sessionStorage.removeItem(storageKey(tripId)); }
  }, [api, tripId, item.booking_id]);

  async function checkout() {
    if (!email.trim()) { setError("Enter the traveller's email address to continue."); return; }
    setBusy(true); setError("");
    try {
      const created = await api.createOrder([item.booking_id]);
      const callbackUrl = `${window.location.origin}${window.location.pathname}#/trips/${tripId}`;
      const started = await api.payOrder(created.orderId, email.trim(), callbackUrl);
      setOrder(created);
      setPayment(started);
      sessionStorage.setItem(storageKey(tripId), JSON.stringify({ orderId: created.orderId, bookingId: item.booking_id }));
      if (started.checkoutUrl) window.location.assign(started.checkoutUrl);
      else if (started.reconciliationRequired) setError("Payment initialization needs reconciliation. Do not start another payment. Contact support with this order reference.");
      else setError("Paystack did not return a checkout link. Please contact support before retrying.");
    } catch (e) { setError(e.message || "Could not start checkout."); }
    finally { setBusy(false); }
  }

  const status = payment?.status || "";
  return <section className="checkout-card">
    <div className="row between wrap">
      <div><strong>Customer payment</strong><p className="sub">Supplier booking is confirmed. Complete payment to settle your TAPI order.</p></div>
      {status && <Chip tone={status === "captured" ? "ok" : status === "failed" ? "bad" : "warn"}>{status.replace(/_/g, " ")}</Chip>}
    </div>
    {order?.orderId && <p className="sub num">Order {order.orderId}</p>}
    {order?.status === "paid" || status === "captured" ? <Banner tone="ok">Payment received. Your order is paid.</Banner> : <>
      <Field label="Receipt email" id={`checkout-email-${item.id}`}><input id={`checkout-email-${item.id}`} className="input" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="traveller@example.com" required /></Field>
      <div className="row between"><span className="sub">Payment currency</span><strong>NGN</strong></div>
      <button className="btn primary" disabled={busy || !item.booking_id} onClick={checkout}><Icon name="lock" size={16}/>{busy ? "Preparing secure checkout…" : "Continue to secure Paystack checkout"}</button>
      <p className="sub">You will be redirected to Paystack. TAPI confirms payment only after server-side verification; returning to this page does not itself prove payment.</p>
    </>}
    {error && <Banner tone="warn">{error}</Banner>}
  </section>;
}
