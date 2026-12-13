import { useEffect, useState } from "react";
import { useLoad } from "./useLoad.js";
import { useSession, isTraveller, needsConsent } from "./session.jsx";
import { Banner, Chip, Field, Icon, Loading, Sheet, errText } from "./ui.jsx";
import { Empty } from "./TripsView.jsx";
import { SearchPanel } from "./SearchPanel.jsx";
import { ChatPanel } from "./ChatPanel.jsx";
import { FundPlanner } from "./FundPlanner.jsx";
import { CheckoutCard } from "./CheckoutCard.jsx";
import { budgetState, dateRange, describeItem, formatDate, formatMoney, itemStatusMeta, minutesLeft, priceLabelMeta, totalsByCurrency, tripStatusMeta, bookingDetailRows, journeyGuidance, journeyProgress } from "./format.js";

// What a blocked booking means, in plain words. Nothing was booked or charged in any of these.
export function blockedMessage(b) {
  const code = b && b.code;
  const live = b && b.livePrice != null ? formatMoney(b.livePrice, b.currency) : null;
  switch (code) {
    case "PRICE_INCREASED": return `The price went up${live ? ` to ${live}` : ""}. Nothing was booked. Review the new price and approve again if you still want it.`;
    case "PRICE_CHANGED": return "The supplier changed the price. Nothing was booked. Search again to see the current price.";
    case "OFFER_EXPIRED": case "OFFER_NO_LONGER_VALID": return "This offer has expired. Nothing was booked. Search again for current options.";
    case "SOLD_OUT": return "This is no longer available. Nothing was booked.";
    case "APPROVAL_EXPIRED": return "Your approval timed out. Nothing was booked. Approve again to continue.";
    case "APPROVAL_ALREADY_USED_OR_EXPIRED": case "APPROVAL_CONSUMED": return "This approval was already used or has expired. Check the booking status before trying again.";
    case "PROFILE_INCOMPLETE": return `${(b && b.detail) || "Traveller details are missing."} Nothing was booked.`;
    case "EMAIL_NOT_VERIFIED": return "Confirm your email address first. Use the link we sent you. Nothing was booked.";
    case "SELF_BOOKING_DISABLED": return "This agency completes bookings for its clients. Choose \"Have an agent book it\".";
    case "BOOKING_UNCONFIRMED": return (b && b.detail) || "We could not confirm this booking yet. Please do not approve it again.";
    case "BOOKING_FAILED": return (b && b.detail) || "The supplier did not accept this booking. Nothing was booked.";
    case "SUPPLIER_UNAVAILABLE": return "We could not reach the supplier just now. Nothing was booked and your approval is still valid. Try again in a moment.";
    case "NOT_UNDER_REVIEW": return "This booking is no longer under review.";
    case "HANDLED_BY_AGENT": return "This booking was sent to an agent, so it cannot be booked automatically.";
    case "ALREADY_STARTED": return "An agent has already started on this, so it cannot be withdrawn. Wait for their update.";
    default: return (b && (b.detail || b.title)) || "The booking could not be started. Nothing was charged.";
  }
}

function ApproveSheet({ item, api, onClose, onConfirm, busy, consentNeeded, forceAgent }) {
  const d = describeItem(item); const pl = priceLabelMeta(item.price_label);
  const [consent, setConsent] = useState(false);
  const [fx, setFx] = useState({ loading: item.currency !== "NGN", quote: null, error: null });
  async function refreshFx() {
    if (item.currency === "NGN") return;
    setFx({ loading: true, quote: null, error: null });
    try {
      const quote = await api.createFxQuote({ baseCurrency: item.currency, quoteCurrency: "NGN", baseAmount: String(item.quoted_price), supplierOfferId: item.offer_id });
      setFx({ loading: false, quote, error: null });
    } catch (e) { setFx({ loading: false, quote: null, error: e.message || "Could not obtain a current NGN quote." }); }
  }
  useEffect(() => { if (item.currency !== "NGN") refreshFx(); }, [item.id]);
  const [mode, setMode] = useState(forceAgent ? "agent_assisted" : "automated");
  const [note, setNote] = useState("");
  const agent = mode === "agent_assisted";
  return (
    <Sheet title="Approve this booking" onClose={onClose}>
      <div className="stack">
        <div><strong>{d.title}</strong><div className="lines">{d.lines.map((l, i) => <span key={i}>{l}</span>)}</div></div>
        <div className="card" style={{ background: "var(--surface-2)", boxShadow: "none" }}>
          <div className="sub">You are approving</div>
          <div className="price num" style={{ fontSize: 30 }}>{formatMoney(item.quoted_price, item.currency)}</div>
          <Chip tone={pl.tone} title={pl.hint}>{pl.text}</Chip>
        </div>
        {forceAgent ? <Banner tone="info">This agency books for its clients, so an agent will complete this booking for you.</Banner> : (
          <fieldset className="choice" aria-label="How should this be booked?">
            <label className={`opt${!agent ? " on" : ""}`}><input type="radio" name="mode" checked={!agent} onChange={() => setMode("automated")} /><span><strong>{item.requires_prepayment ? "Pay first, then book automatically" : "Book it automatically"}</strong><span className="sub">{item.requires_prepayment ? "TAPI verifies your Paystack payment before submitting the supplier order." : "TAPI sends it to the supplier after you press Book now."}</span></span></label>
            <label className={`opt${agent ? " on" : ""}`}><input type="radio" name="mode" checked={agent} onChange={() => setMode("agent_assisted")} /><span><strong>Have an agent book it</strong><span className="sub">A human agent completes it and sends you the confirmation.</span></span></label>
          </fieldset>
        )}
        {item.currency !== "NGN" && <div className="card" style={{ background: "var(--surface-2)", boxShadow: "none" }}>
          <div className="row between"><strong>Locked customer price</strong><span className="sub">NGN</span></div>
          {fx.loading ? <p className="sub">Getting a current NGN rate…</p> : fx.quote ? <>
            <div className="price num" style={{ fontSize: 26 }}>{formatMoney(fx.quote.customerTotal, "NGN")}</div>
            <div className="sub">Includes {fx.quote.markupBps / 100}% markup, service fee {formatMoney(fx.quote.serviceFee, item.currency)}, and {fx.quote.bufferBps} bps FX buffer.</div>
            <div className="sub">Rate: 1 {item.currency} = {Number(fx.quote.midRate).toLocaleString()} NGN. Expires {new Date(fx.quote.expiresAt).toLocaleTimeString()}.</div>
          </> : <>
            <Banner tone="warn">{fx.error || "A current NGN quote is required before approval."}</Banner>
            <button type="button" className="btn secondary" onClick={refreshFx}>Refresh NGN quote</button>
          </>}
        </div>}
        {agent && <Field label="Anything the agent should know? (optional)" id="ap-note"><textarea id="ap-note" className="textarea" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Seat preference, baggage, special requests" /></Field>}
        <ul className="sub" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 4 }}>
          {agent ? (<>
            <li>The agent can book it only at this price or lower. If the price is higher, they send it back to you to approve again.</li>
            <li>Your approval stays valid long enough for an agent to act, then expires.</li>
            <li>Payment is arranged with your agent. This app does not collect it yet.</li>
          </>) : (<>
            <li>The price is rechecked with the supplier before the booking is submitted. If it exceeds the approved limit, the payment is refunded.</li>
            <li>This approval is for this one offer and expires in 30 minutes.</li>
            {item.requires_prepayment ? <li>You pay through Paystack first. TAPI submits the supplier booking only after payment verification.</li> : <li>Approving does not book or pay anything by itself. Booking is a separate step.</li>}
          </>)}
        </ul>
        {consentNeeded && <label className="check"><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />My client has agreed to this price and booking. This is recorded with the approval.</label>}
        <button className="btn primary block sticky-cta" onClick={() => onConfirm({ consent, fulfilment: agent ? "agent_assisted" : undefined, travellerNote: agent ? note.trim() : "", fxQuote: fx.quote })} disabled={busy || (consentNeeded && !consent) || (item.currency !== "NGN" && !fx.quote)}>
          {busy ? "Approving…" : item.currency !== "NGN" && fx.quote ? `Approve ${formatMoney(fx.quote.customerTotal, "NGN")}` : agent ? `Approve and send to an agent: ${formatMoney(item.quoted_price, item.currency)}` : `Approve ${formatMoney(item.quoted_price, item.currency)}`}
        </button>
      </div>
    </Sheet>
  );
}

function BookingReviewSheet({ item, traveller, onClose, onContinue, canApprove, approveHint }) {
  const d = describeItem(item); const pl = priceLabelMeta(item.price_label);
  const missing = !traveller ? ["traveller"] : item.kind === "flight"
    ? (traveller.missingForFlights || []).filter((x) => ["firstName", "lastName", "email", "dateOfBirth", "passportNumber", "nationality"].includes(x))
    : [!traveller.firstName && "firstName", !traveller.lastName && "lastName", !traveller.email && "email"].filter(Boolean);
  const labels = { traveller: "Choose a traveller", firstName: "First name", lastName: "Last name", email: "Contact email", dateOfBirth: "Date of birth", passportNumber: "Passport details", nationality: "Nationality" };
  const rows = bookingDetailRows(item);
  return <Sheet title="Review booking details" onClose={onClose}>
    <div className="stack">
      <div><strong>{d.title}</strong><div className="lines">{d.lines.map((line, i) => <span key={i}>{line}</span>)}</div></div>
      {rows.length > 0 && <section className="review-section"><h3>Offer details</h3><dl className="kv">{rows.map(([label, value]) => <div className="review-kv" key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></section>}
      <section className="review-price"><div className="sub">Current trip quote</div><div className="price num" style={{ fontSize: 30 }}>{formatMoney(item.quoted_price, item.currency)}</div><Chip tone={pl.tone} title={pl.hint}>{pl.text}</Chip><p className="sub">This is the exact price TAPI will ask you to approve. It is not a final supplier confirmation. TAPI rechecks the offer before booking.</p></section>
      <section className="review-section"><h3>Traveller readiness</h3>
        {traveller ? <><strong>{traveller.firstName} {traveller.lastName}</strong><p className="sub">{missing.length ? `Still needed: ${missing.map((x) => labels[x] || x).join(", ")}.` : "The profile has the required fields for this booking type."}</p></> : <p className="sub">No traveller is assigned to this trip yet. Assign one before booking.</p>}
        {missing.length > 0 && traveller && <Chip tone="warn">Profile needs attention</Chip>}
        {!traveller && <Chip tone="warn">Traveller not selected</Chip>}
      </section>
      <div className="review-disclaimer">Reviewing does not reserve inventory, create a booking or collect payment. Approval is a separate step, and booking requires another explicit action.</div>
      {!canApprove && <p className="sub">{approveHint}</p>}
      <button className="btn primary block sticky-cta" disabled={!canApprove} onClick={onContinue}>Continue to approval <Icon name="check" size={17} /></button>
    </div>
  </Sheet>;
}

function ResolveSheet({ item, onClose, onDone, api, tripId }) {
  const [outcome, setOutcome] = useState("confirmed"); const [ref, setRef] = useState(""); const [note, setNote] = useState("");
  const [st, setSt] = useState({ busy: false, error: null });
  async function submit(e) {
    e.preventDefault(); setSt({ busy: true, error: null });
    try { await api.resolveItem(tripId, item.id, { outcome, reference: outcome === "confirmed" ? ref : undefined, note: note || undefined }); onDone(outcome); }
    catch (ex) { setSt({ busy: false, error: errText(ex) }); }
  }
  return (
    <Sheet title="Resolve this booking" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        {st.error && <Banner>{st.error}</Banner>}
        <p className="sub" style={{ margin: 0 }}>We could not confirm this booking automatically. Check with the supplier, then record what you found. This does not book anything.</p>
        <fieldset className="choice" aria-label="Outcome">
          <label className={`opt${outcome === "confirmed" ? " on" : ""}`}><input type="radio" name="oc" checked={outcome === "confirmed"} onChange={() => setOutcome("confirmed")} /><span><strong>It was booked at the supplier</strong><span className="sub">Needs the supplier's confirmation reference.</span></span></label>
          <label className={`opt${outcome === "not_booked" ? " on" : ""}`}><input type="radio" name="oc" checked={outcome === "not_booked"} onChange={() => setOutcome("not_booked")} /><span><strong>It was not booked</strong><span className="sub">The traveller is told and can approve again.</span></span></label>
        </fieldset>
        {outcome === "confirmed" && <Field label="Supplier confirmation reference" id="rv-r"><input id="rv-r" className="input" value={ref} onChange={(e) => setRef(e.target.value)} maxLength={80} required /></Field>}
        <Field label="Note (optional)" id="rv-n"><textarea id="rv-n" className="textarea" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} /></Field>
        <button className="btn primary block" disabled={st.busy || (outcome === "confirmed" && !ref.trim())}>{st.busy ? "Saving…" : "Save outcome"}</button>
      </form>
    </Sheet>
  );
}

function ItemCard({ item, canBook, onReview, onApprove, onBook, onContinuePayment, onRefresh, onWithdraw, onRetry, onResolve, isStaff, busy, canApprove, approveHint }) {
  const d = describeItem(item); const st = itemStatusMeta(item.status); const pl = priceLabelMeta(item.price_label);
  const left = minutesLeft(item.approval_expires_at);
  const approvedLive = item.status === "approved" && item.approval_id;
  return (
    <article className="card item" aria-label={d.title}>
      <div className="top">
        <div className="row" style={{ alignItems: "start" }}><span className="ico"><Icon name={item.kind === "flight" ? "plane" : "bed"} /></span>
          <div><strong>{d.title}</strong><div className="lines">{d.lines.map((l, i) => <span key={i}>{l}</span>)}</div></div></div>
        <div style={{ textAlign: "right" }}><div className="price num">{formatMoney(item.quoted_price, item.currency)}</div></div>
      </div>
      <div className="row wrap"><Chip tone={st.tone}>{st.text}</Chip><Chip tone={pl.tone} title={pl.hint}>{pl.text}</Chip>
        {approvedLive && <Chip tone="info"><Icon name="clock" size={13} />{left} min left</Chip>}</div>
      {item.status === "selected" && <div className="sub">The price changed or needs a fresh decision. Review it and approve again.</div>}
      {item.status === "approved" && !item.approval_id && <div className="sub">The approval timed out. Approve again to continue.</div>}
      {item.booking_id && <div className="sub num">Booking reference: {item.booking_id}</div>}
      {item.confirmation_ref && <div className="sub num">Confirmation: <strong>{item.confirmation_ref}</strong></div>}
      {item.status === "awaiting_payment" && <div className="prepayment-state">
        <strong>{item.prepayment_status === "captured" ? "Payment received" : item.prepayment_status === "reconciliation_required" ? "Payment needs review" : "Payment required"}</strong>
        <p className="sub">{item.prepayment_status === "captured" ? "Your payment is verified. TAPI is preparing the supplier booking." : item.prepayment_status === "reconciliation_required" ? "We are checking the payment outcome. Please do not start another payment." : item.prepayment_status === "initializing" || (item.prepayment_status === "pending" && !item.prepayment_checkout_url) ? "Payment setup is being checked. Do not start another payment while we verify the checkout." : "Complete Paystack checkout before TAPI submits the supplier booking."}</p>
        {item.payment_due_at && item.prepayment_status === "pending" && <small className="sub">Payment deadline: {new Date(item.payment_due_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small>}
        {item.prepayment_status === "pending" && item.prepayment_checkout_url && <button className="btn primary" disabled={busy} onClick={() => onContinuePayment(item)}>Continue payment</button>}
        {(["initializing", "pending"].includes(item.prepayment_status) && !item.prepayment_checkout_url) && <button className="btn" disabled={busy} onClick={() => onContinuePayment(item)}>Check payment setup</button>}
      </div>}
      {item.status === "booking" && item.prepayment_status === "booking_submitted" && <div className="sub">Payment verified. The supplier has accepted the booking request; ticket confirmation is still pending.</div>}
      {item.prepayment_status === "refund_pending" && <div className="sub">The booking could not be completed. Your refund is being processed; Paystack confirmation is still pending.</div>}
      {item.prepayment_status === "refunded" && <div className="sub">Your refund has been confirmed by Paystack.</div>}
      {item.status === "reconciliation_required" && <div className="sub">We could not confirm this booking yet. Please do not approve it again: we are checking so you are not booked twice.</div>}
      {item.status === "agent_requested" && <div className="sub">Waiting for an agent to pick this up. You will get an email when it is done.</div>}
      {item.status === "agent_working" && <div className="sub">{item.request_agent_name ? `${item.request_agent_name} is` : "An agent is"} booking this now.</div>}
      {item.status === "failed" && item.request_decline_reason && <div className="sub">Your agent could not book this: {item.request_decline_reason}. Nothing was booked.</div>}
      {item.status === "selected" && item.request_status === "cancelled" && item.request_agent_note && !/^Withdrawn/.test(item.request_agent_note) && <div className="sub">Your agent says: {item.request_agent_note}</div>}
      <div className="row wrap">
        {["proposed", "selected"].includes(item.status) && <button className="btn primary" disabled={busy} onClick={() => onReview(item)}><Icon name="list" size={18} />Review booking</button>}
        {item.status === "approved" && !item.approval_id && <button className="btn primary" disabled={busy} onClick={() => onReview(item)}>Review and approve again</button>}
        {!canApprove && ["proposed", "selected"].includes(item.status) && approveHint && <span className="sub">{approveHint}</span>}
        {approvedLive && <button className="btn primary" disabled={busy || !canBook} onClick={() => onBook(item)}>{busy ? (item.requires_prepayment ? "Preparing payment…" : "Booking…") : item.requires_prepayment ? "Continue to payment" : "Book now"}</button>}
        {approvedLive && !canBook && <span className="sub">Choose a traveller above to book.</span>}
        {item.status === "agent_requested" && <button className="btn" disabled={busy} onClick={() => onWithdraw(item)}>Withdraw request</button>}
        {item.status === "reconciliation_required" && item.retry_approval_id && <button className="btn primary" disabled={busy} onClick={() => onRetry(item)}>{busy ? "Checking…" : "Try confirming again"}</button>}
        {item.status === "reconciliation_required" && isStaff && <button className="btn" disabled={busy} onClick={() => onResolve(item)}>Resolve this booking</button>}
        {item.booking_id && ["booking", "ticketing_pending", "action_required", "reconciliation_required", "confirmed"].includes(item.status) && <button className="btn" disabled={busy} onClick={() => onRefresh(item)}><Icon name="refresh" size={17} />Check status</button>}
      </div>
    </article>
  );
}

function JourneyDocuments({ api, tripId, item, documents, isStaff, onUploaded }) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState(null);
  const docs = documents.filter((d) => d.itemId === item.id);
  async function upload(e) {
    const file = e.target.files && e.target.files[0]; e.target.value = "";
    if (!file) return;
    setBusy(true); setError(null);
    try {
      await api.uploadTripDocument(tripId, item.id, file, item.kind === "flight" ? "ticket" : item.kind === "hotel" ? "hotel_voucher" : "other");
      await onUploaded();
    } catch (ex) { setError(errText(ex)); }
    finally { setBusy(false); }
  }
  async function download(doc) {
    setBusy(true); setError(null);
    try {
      const blob = await api.downloadTripDocument(tripId, doc.id); const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = doc.fileName; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (ex) { setError(errText(ex)); }
    finally { setBusy(false); }
  }
  return <div className="journey-docs">
    <strong>Documents</strong>
    {docs.length > 0 ? <div className="journey-document-list">{docs.map((doc) => <div className="row between wrap" key={doc.id}><span><Icon name="file" size={15}/> {doc.fileName} <small className="sub">{doc.kind.replace(/_/g, " ")} · {(doc.byteSize / 1024).toFixed(0)} KB</small></span><button className="btn sm" disabled={busy} onClick={() => download(doc)}>Download</button></div>)}</div> : <p className="sub">No ticket or voucher has been uploaded for this item yet.</p>}
    {isStaff && item.status === "confirmed" && item.confirmation_ref && <label className="btn sm upload-document">{busy ? "Working…" : "Upload supplier PDF"}<input type="file" accept="application/pdf,.pdf" disabled={busy} onChange={upload} /></label>}
    {isStaff && item.status === "confirmed" && !item.confirmation_ref && <p className="sub">A supplier confirmation reference is required before attaching documents.</p>}
    {error && <p className="sub doc-error" role="alert">{error}</p>}
    <small className="sub">PDFs uploaded by authorised staff. Stored privately in TAPI; downloads require trip access.</small>
  </div>;
}

export function TripView({ api, tripId, go, onAuthError }) {
  const { principal } = useSession(); const trav = isTraveller(principal);
  const { data: trip, error, loading, reload } = useLoad(() => api.getTrip(tripId), [api, tripId], onAuthError);
  const { data: travellers } = useLoad(() => api.listTravelers(), [api], onAuthError);
  const [tab, setTab] = useState("plan");
  const [notice, setNotice] = useState(null);
  const [approving, setApproving] = useState(null);
  const [reviewing, setReviewing] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [events, setEvents] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [resolving, setResolving] = useState(null);

  useEffect(() => {
    if (tab === "activity" || tab === "journey") api.events(tripId).then(setEvents).catch(() => setEvents([]));
    if (tab === "journey") api.listTripDocuments(tripId).then(setDocuments).catch(() => setDocuments([]));
  }, [tab, tripId, api, trip]);

  if (loading && !trip) return <Loading />;
  if (error && !trip) return <div className="stack"><button className="back" onClick={() => go("#/trips")}><Icon name="back" size={18} />Trips</button><Banner onClose={reload}>{error.status === 404 ? "That trip could not be found." : errText(error)}</Banner></div>;
  if (!trip) return null;

  const items = trip.items || []; const totals = totalsByCurrency(items); const b = budgetState(trip, totals); const st = tripStatusMeta(trip.status);
  const traveller = (travellers || []).find((t) => t.id === trip.traveler_id);
  const flash = (tone, text) => setNotice({ tone, text });
  const unverified = principal.type === "session" && !principal.emailVerified;
  const selfBookingOff = trav && principal.travellerSelfBooking === false;
  const canApprove = !unverified;
  const approveHint = unverified ? "Confirm your email to approve." : "";

  async function confirmApprove({ consent, fulfilment, travellerNote, fxQuote }) {
    setBusyId(approving.id);
    try { const r = await api.approve(trip.id, approving, { clientConsent: consent, fulfilment, travellerNote, fxQuote }); setApproving(null); flash("ok", r.fulfilment === "agent_assisted" ? "Sent to an agent. You will get an email when it is done." : approving.requires_prepayment ? "Approved. Continue to secure Paystack payment; TAPI will submit the supplier booking only after payment is verified." : "Approved. You can now book. This approval lasts 30 minutes."); await reload(); }
    catch (ex) { setApproving(null); flash("bad", ex.code === "PRICE_MISMATCH" ? "The price changed while you were reviewing. Review the new price and try again." : blockedMessage({ ...ex.body, code: ex.code })); await reload(); }
    finally { setBusyId(null); }
  }
  async function book(item, approvalId = item.approval_id) {
    setBusyId(item.id); setNotice(null);
    try {
      if (item.requires_prepayment) {
        const checkout = await api.startPrepaymentCheckout(trip.id, item.id, approvalId);
        if (checkout.checkoutUrl) { window.location.assign(checkout.checkoutUrl); return; }
        const needsReview = checkout.status === "reconciliation_required" || checkout.status === "initialization_reconciliation_required";
        const isPaid = checkout.status === "captured" || checkout.paymentStatus === "captured";
        flash(needsReview ? "warn" : "info", needsReview ? "Payment or booking needs manual review. Do not start another payment; contact support." : isPaid ? "Payment is verified. TAPI is preparing the supplier booking." : "Payment setup is being checked. Do not start another payment; refresh this trip for updates.");
      } else {
        const r = await api.book(trip.id, item.id, approvalId);
        flash("ok", `Booking started (${r.status}). Check the status for updates.`);
      }
    } catch (ex) { flash([400, 403, 409, 502, 503].includes(ex.status) ? "warn" : "bad", blockedMessage({ ...ex.body, code: ex.code, currency: item.currency })); }
    finally { setBusyId(null); await reload(); }
  }
  async function continuePayment(item) {
    setBusyId(item.id); setNotice(null);
    try {
      const checkout = await api.startPrepaymentCheckout(trip.id, item.id, item.prepayment_approval_id || item.approval_id);
      if (checkout.checkoutUrl) { window.location.assign(checkout.checkoutUrl); return; }
      flash(checkout.status === "reconciliation_required" || checkout.status === "initialization_reconciliation_required" ? "warn" : "info",
        checkout.status === "reconciliation_required" || checkout.status === "initialization_reconciliation_required" ? "Payment setup is under review. Do not make another payment; contact support if this persists." : "Payment is already captured or is being reconciled. Refresh this trip for the latest status.");
    } catch (ex) { flash("warn", blockedMessage({ ...ex.body, code: ex.code, currency: item.currency })); }
    finally { setBusyId(null); await reload(); }
  }
  async function refresh(item) {
    setBusyId(item.id);
    try { const r = await api.refresh(trip.id, item.id); flash("info", `Status: ${itemStatusMeta(r.itemStatus).text}.`); } catch (ex) { flash("bad", errText(ex)); }
    finally { setBusyId(null); await reload(); }
  }
  async function withdraw(item) {
    setBusyId(item.id);
    try { await api.cancelRequest(trip.id, item.id); flash("info", "Request withdrawn. You can approve it again whenever you like."); } catch (ex) { flash("warn", blockedMessage({ ...ex.body, code: ex.code })); }
    finally { setBusyId(null); await reload(); }
  }
  async function pickTraveller(e) { try { await api.patchTrip(trip.id, { travelerId: e.target.value }); await reload(); } catch (ex) { flash("bad", errText(ex)); } }

  const EV = { item_proposed: "Added an offer to the trip", item_approved: "Approved an item", agent_requested: "Sent to an agent", agent_claimed: "An agent picked this up", agent_released: "An agent handed this back to the queue", agent_completed: "An agent completed the booking", agent_declined: "An agent could not book this", agent_repriced: "An agent asked for a new price approval", agent_request_withdrawn: "Request withdrawn", booking_started: "Booking started", booking_blocked: "Booking stopped before any charge", booking_failed: "The supplier did not accept the booking", booking_resolved: "A person closed out a booking that was under review", booking_confirmed: "Supplier confirmed the booking", booking_ticketing_pending: "Ticket issuance is pending", booking_action_required: "Supplier action required", booking_unconfirmed: "Booking is under review", booking_cancelled: "Booking cancelled", trip_document_added: "Booking document uploaded", trip_updated: "Trip updated" };

  const journeyEvents = (events || []).map((e) => ({ ...e, label: ({ booking_started: "Booking submitted to supplier", booking_unconfirmed: "Supplier confirmation pending", booking_failed: "Supplier declined booking", booking_resolved: "Booking review resolved", trip_document_added: "Booking document uploaded", agent_completed: "Agent recorded booking confirmation", agent_repriced: "New price requires approval", item_approved: "Booking approved", agent_requested: "Agent fulfilment requested", agent_claimed: "Agent started fulfilment", item_proposed: "Offer added to trip" }[e.type] || EV[e.type] || String(e.type || "Update").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())) }));

  return (
    <div className="stack">
      <button className="back" onClick={() => go("#/trips")}><Icon name="back" size={18} />Trips</button>
      <div className="stack" style={{ gap: 8 }}>
        <div className="row between" style={{ alignItems: "start" }}><h1>{trip.title}</h1><Chip tone={st.tone}>{st.text}</Chip></div>
        <div className="sub">{[trip.origin, trip.destination].filter(Boolean).join(" → ") || "Route not set"} · {dateRange(trip.start_date, trip.end_date)}</div>
      </div>
      {trip.status === "booked" && <div className="success-pop" role="status"><span className="tick"><Icon name="check" size={22} /></span><div><strong>You're booked</strong><span>Everything on this trip is confirmed. Documents appear on each booking below.</span></div></div>}

      <div className="card stack" style={{ gap: 12 }}>
        <div className="grid2">
          {trav ? <div><div className="sub" style={{ fontWeight: 650 }}>Travelling</div><div>{principal.fullName}</div></div> : (
          <div className="field"><label htmlFor="tv">Traveller</label>
            <select id="tv" className="select" value={trip.traveler_id || ""} onChange={pickTraveller}>
              <option value="" disabled>{(travellers || []).length ? "Choose a client" : "No clients yet"}</option>
              {(travellers || []).map((t) => <option key={t.id} value={t.id}>{t.firstName} {t.lastName}</option>)}
            </select>
            {!trip.traveler_id && <span className="sub">Needed to book.{(travellers || []).length === 0 && <> <a href="#/clients">Add a client</a></>}</span>}
          </div>)}
          <div>
            <div className="sub" style={{ fontWeight: 650 }}>Estimated total</div>
            {Object.keys(totals).length === 0 ? <div className="sub">Nothing added yet</div> : Object.entries(totals).map(([c, v]) => <div key={c} className="price num">{formatMoney(v, c)}</div>)}
            {b && <div className="sub num">{b.over ? `Over budget by ${formatMoney(-b.left, trip.currency)}` : `${formatMoney(b.left, trip.currency)} left of ${formatMoney(b.budget, trip.currency)}`}{b.mixedCurrency ? " (other currencies not included)" : ""}</div>}
          </div>
        </div>
        {b && <div className={`meter${b.over ? " over" : ""}`} role="img" aria-label="Budget used"><i style={{ width: `${Math.min(100, (b.spent / b.budget) * 100)}%` }} /></div>}
      </div>

      <div aria-live="polite">{notice && <Banner tone={notice.tone} onClose={() => setNotice(null)}>{notice.text}</Banner>}</div>

      <div className="tabs" role="tablist" aria-label="Trip sections">
        {[["plan", "Plan"], ["find", "Find"], ["journey", "Journey"], ["savings", "Savings"], ["assistant", "Assistant"], ["activity", "Activity"]].map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}
      </div>

      {tab === "plan" && (items.length === 0
        ? <Empty title="Nothing in this trip yet" action={<button className="btn primary" onClick={() => setTab("find")}>Find flights and hotels</button>}>Search, add what you like, then approve each booking yourself.</Empty>
        : <div className="stack">{items.map((i) => <ItemCard key={i.id} item={i} onReview={setReviewing} busy={busyId === i.id} canBook={!!trip.traveler_id} canApprove={canApprove} approveHint={approveHint} onApprove={setApproving} onBook={book} onContinuePayment={continuePayment} onRefresh={refresh} onWithdraw={withdraw} onRetry={(it) => book(it, it.retry_approval_id)} onResolve={setResolving} isStaff={!trav} />)}</div>)}
      {tab === "find" && <SearchPanel api={api} trip={trip} items={items} onAdded={reload} />}
      {tab === "journey" && <div className="stack journey-view">
        <div className="journey-intro"><div><h2>Your journey</h2><p className="sub">Booking progress and itinerary details recorded by TAPI.</p></div><button className="btn sm" onClick={async () => { await reload(); try { setEvents(await api.events(tripId)); setDocuments(await api.listTripDocuments(tripId)); } catch (_) { setEvents([]); setDocuments([]); } }}><Icon name="refresh" size={15} />Refresh</button></div>
        {items.length === 0 ? <Empty title="Your journey is not booked yet">Add flights or hotels to your trip, then review and approve each booking.</Empty> : <div className="stack">{items.map((item) => {
          const d = describeItem(item); const state = journeyGuidance(item); const status = itemStatusMeta(item.status); const progress = journeyProgress(item);
          return <article className="card journey-card" key={item.id}>
            <div className="row between" style={{alignItems:"start"}}><div className="row" style={{alignItems:"start"}}><span className="ico"><Icon name={item.kind === "flight" ? "plane" : "bed"}/></span><div><strong>{d.title}</strong><div className="lines">{d.lines.map((line, i) => <span key={i}>{line}</span>)}</div></div></div><Chip tone={status.tone}>{status.text}</Chip></div>
            {progress && <ol className="journey-progress" aria-label="Booking progress">{progress.map((step) => <li key={step.label} className={`${step.done ? "done" : ""} ${step.current ? "current" : ""}`}><span>{step.done ? "✓" : ""}</span><small>{step.label}</small></li>)}</ol>}
            <div className="journey-state"><strong>{state.title}</strong><p className="sub">{state.detail}</p></div>
            <div className="row between wrap"><strong className="num">{formatMoney(item.quoted_price, item.currency)}</strong>{item.confirmation_ref && <span className="sub num">Supplier ref: {item.confirmation_ref}</span>}</div>
            {item.booking_id && <div className="sub num">TAPI booking ID: {item.booking_id}</div>}
            {item.prepayment_status && <div className="journey-state"><strong>{({ initializing: "Payment setup", pending: "Awaiting payment", captured: "Payment received", booking_submitted: "Booking submitted", ticketing_pending: "Ticket pending", confirmed: "Booking confirmed", refund_pending: "Refund processing", refunded: "Refund completed", reconciliation_required: "Payment or booking under review", expired: "Checkout expired", failed: "Checkout failed" })[item.prepayment_status] || "Payment status"}</strong><p className="sub">{item.prepayment_status === "pending" ? "Paystack checkout must be completed before the supplier order is submitted." : item.prepayment_status === "captured" ? "The payment is verified. Supplier booking is the next step." : item.prepayment_status === "refund_pending" ? "The refund is not complete until Paystack confirms it." : "This status is tracked separately from ticket issuance."}</p>{item.prepayment_status === "pending" && item.prepayment_checkout_url && <button className="btn" onClick={() => continuePayment(item)}>Continue payment</button>}{["initializing", "pending"].includes(item.prepayment_status) && !item.prepayment_checkout_url && <button className="btn" onClick={() => continuePayment(item)}>Check payment setup</button>}</div>}
            {item.status === "confirmed" && item.booking_id && <CheckoutCard api={api} tripId={tripId} item={item} traveller={traveller} />}
            <JourneyDocuments api={api} tripId={tripId} item={item} documents={documents} isStaff={!trav} onUploaded={async () => { setDocuments(await api.listTripDocuments(tripId)); setEvents(await api.events(tripId)); }} />
            {item.status === "ticketing_pending" && <Banner tone="warn">Do not treat this reservation as a ticketed flight. Wait for ticket issuance and confirmation.</Banner>}
            {item.status === "reconciliation_required" && <Banner tone="warn">Do not submit this booking again while its supplier outcome is being checked.</Banner>}
            {item.booking_id && ["booking", "ticketing_pending", "action_required", "reconciliation_required", "confirmed"].includes(item.status) && <button className="btn" disabled={busyId === item.id} onClick={() => refresh(item)}><Icon name="refresh" size={16}/>Check booking status</button>}
          </article>;
        })}</div>}
        <section className="review-section"><div className="row between"><h3>Recent journey updates</h3><button className="linklike" onClick={() => setTab("activity")}>Full activity</button></div>
          {events === null ? <Loading n={1}/> : journeyEvents.length === 0 ? <p className="sub">No booking updates have been recorded yet.</p> : <div className="timeline">{journeyEvents.slice(0,5).map((e) => <div key={e.id}><strong>{e.label}</strong><div className="sub">{formatDate(e.created_at, {day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"})}</div></div>)}</div>}
        </section>
        <p className="sub">Supplier document retrieval is not yet automated. Agency staff can upload a PDF received through a supplier portal after the booking is confirmed; travellers can securely download documents attached to their own trips.</p>
      </div>}
      {tab === "savings" && <FundPlanner api={api} trip={trip} />}
      {tab === "assistant" && <ChatPanel api={api} trip={trip} onChanged={reload} />}
      {tab === "activity" && (events === null ? <Loading n={2} /> : events.length === 0 ? <Empty title="No activity yet">Approvals, bookings and changes will appear here.</Empty>
        : <div className="timeline">{events.map((e) => <div key={e.id}><strong>{EV[e.type] || e.type}</strong><div className="sub">{formatDate(e.created_at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}{e.payload && e.payload.reason ? ` · ${e.payload.reason}` : ""}</div></div>)}</div>)}

      {reviewing && <BookingReviewSheet item={reviewing} traveller={traveller} canApprove={canApprove} approveHint={approveHint} onClose={() => setReviewing(null)} onContinue={() => { setApproving(reviewing); setReviewing(null); }} />}
      {resolving && <ResolveSheet item={resolving} api={api} tripId={trip.id} onClose={() => setResolving(null)} onDone={(o) => { setResolving(null); flash("ok", o === "confirmed" ? "Marked as booked. The traveller has been emailed." : "Marked as not booked. The traveller can approve it again."); reload(); }} />}
      {approving && <ApproveSheet item={approving} api={api} busy={busyId === approving.id} consentNeeded={needsConsent(principal)} forceAgent={selfBookingOff} onClose={() => setApproving(null)} onConfirm={confirmApprove} />}
    </div>
  );
}
