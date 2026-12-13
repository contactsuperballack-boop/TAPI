import { useEffect, useState } from "react";
import { useLoad } from "./useLoad.js";
import { Banner, Chip, Field, Loading, Sheet, errText } from "./ui.jsx";
import { Empty } from "./TripsView.jsx";
import { useSession } from "./session.jsx";
import { timeAgo } from "./format.js";

const KIND = { booking_unresolved: "Booking", payment_attention: "Payment", authorization_expiring: "Card hold" };
const PRIORITY_TONE = { urgent: "bad", high: "warn", normal: "muted" };

function due(c) {
  const mins = Math.round((new Date(c.dueAt) - new Date()) / 60000);
  if (c.status === "resolved") return null;
  if (mins < 0) return { text: `Overdue by ${mins <= -120 ? `${Math.floor(-mins / 60)}h` : `${-mins} min`}`, tone: "bad" };
  return { text: `Due in ${mins >= 120 ? `${Math.floor(mins / 60)}h` : `${mins} min`}`, tone: mins < 60 ? "warn" : "muted" };
}

function ResolveSheet({ c, api, onClose, onDone }) {
  const [resolution, setResolution] = useState(c.resolutions[0].id);
  const [note, setNote] = useState(""); const [reference, setReference] = useState("");
  const [st, setSt] = useState({ busy: false, error: null });
  const spec = c.resolutions.find((r) => r.id === resolution);
  async function submit(e) {
    e.preventDefault(); setSt({ busy: true, error: null });
    try { await api.resolveCase(c.id, { resolution, note, ...(spec.needsReference ? { reference } : {}) }); onDone("Case resolved and recorded."); }
    catch (ex) { setSt({ busy: false, error: errText(ex) }); }
  }
  return (
    <Sheet title="Resolve this case" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        {st.error && <Banner>{st.error}</Banner>}
        <Field label="What did you find?" id="rc-r">
          <select id="rc-r" className="input" value={resolution} onChange={(e) => setResolution(e.target.value)}>{c.resolutions.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}</select>
        </Field>
        {spec.needsReference && <Field label="Supplier confirmation reference (PNR or booking number)" id="rc-ref"><input id="rc-ref" className="input" value={reference} onChange={(e) => setReference(e.target.value)} required maxLength={64} autoComplete="off" /></Field>}
        <Field label="Note: what you checked and what you found" id="rc-n"><textarea id="rc-n" className="textarea" value={note} onChange={(e) => setNote(e.target.value)} minLength={5} maxLength={1000} required placeholder="e.g. Searched the supplier portal for the reference; no booking exists." /></Field>
        {c.kind === "booking_unresolved" && resolution === "not_booked_at_supplier" && <Banner tone="warn">This marks the booking as failed and lets the traveller try again. Only choose it if you are sure nothing was booked.</Banner>}
        {c.kind !== "booking_unresolved" && <Banner tone="info">This records your decision only. Money is not moved from here: record any refund or capture in the payment provider and with finance.</Banner>}
        <button className="btn primary block" disabled={st.busy || note.trim().length < 5 || (spec.needsReference && reference.trim().length < 3)}>{st.busy ? "Saving…" : "Resolve"}</button>
      </form>
    </Sheet>
  );
}

function CaseCard({ c, scope, userId, api, onChanged, setNotice }) {
  const [open, setOpen] = useState(false); const [resolving, setResolving] = useState(false); const [busy, setBusy] = useState(false);
  const d = due(c); const mine = c.ownerKey && c.ownerKey === userId;
  async function act(fn, okText) {
    setBusy(true);
    try { await fn(); setNotice({ tone: "ok", text: okText }); onChanged(); }
    catch (ex) { setNotice({ tone: "bad", text: errText(ex) }); onChanged(); }
    finally { setBusy(false); }
  }
  return (
    <div className={`card stack case case-${c.priority}`}>
      <div className="row wrap" style={{ gap: 8 }}>
        <Chip tone={PRIORITY_TONE[c.priority]}>{String(c.priority || "").replace(/^./, (x) => x.toUpperCase())}</Chip><Chip tone="info">{KIND[c.kind] || c.kind}</Chip>
        {d && <Chip tone={d.tone}>{d.text}</Chip>}
        {c.status === "claimed" && <Chip tone="ok">{mine ? "Yours" : `With ${c.owner}`}</Chip>}
      </div>
      <div><strong>{c.title}</strong><div className="sub">Opened {timeAgo(c.createdAt)}{c.booking ? ` · ${c.booking.type} · ${String(c.booking.supplier || "supplier").replace(/^./, (x) => x.toUpperCase())} · now ${String(c.booking.status || "").replace(/_/g, " ")}` : ""}{c.payment ? ` · payment ${String(c.payment.status || "").replace(/_/g, " ")}` : ""}</div></div>
      {c.detail.reason && <div className="sub">Reason: {c.detail.reason}</div>}
      <button className="btn ghost case-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? "Hide steps" : "What to do"}</button>
      {open && <ol className="stack" style={{ margin: 0, paddingLeft: 18 }}>{c.guidance.map((g, i) => <li key={i}>{g.replace(/^\d+\.\s*/, "")}</li>)}</ol>}
      {c.resolution && <div className="sub">Resolved ({c.resolution.id.replace(/_/g, " ")}) by {c.resolution.by}: {c.resolution.note}{c.resolution.reference ? ` · reference ${c.resolution.reference}` : ""}</div>}
      <div className="row wrap" style={{ gap: 8 }}>
        {c.status === "open" && <button className="btn primary" disabled={busy} onClick={() => act(() => api.claimCase(c.id), "Claimed. It is yours now.")}>Claim</button>}
        {c.status === "claimed" && mine && <><button className="btn primary" disabled={busy} onClick={() => setResolving(true)}>Resolve</button><button className="btn" disabled={busy} onClick={() => act(() => api.releaseCase(c.id), "Released back to the queue.")}>Release</button></>}
      </div>
      {resolving && <ResolveSheet c={c} api={api} onClose={() => setResolving(false)} onDone={(t) => { setResolving(false); setNotice({ tone: "ok", text: t }); onChanged(); }} />}
    </div>
  );
}

export function AttentionView({ onAuthError }) {
  const { api, principal } = useSession();
  const [scope, setScope] = useState("open"); const [notice, setNotice] = useState(null);
  const { data, error, loading, reload } = useLoad(() => api.listCases(scope), [api, scope], onAuthError);
  useEffect(() => { const t = setInterval(() => reload(), 20000); return () => clearInterval(t); }, [reload]);
  const tabs = [["open", "Unclaimed"], ["mine", "Mine"], ["team", "Team"], ["done", "Done"]];
  const counts = data && data.counts;
  return (
    <div className="stack">
      <div><h1>Needs attention</h1><div className="sub">Bookings and payments the system could not settle by itself. Each one needs a person to check and decide.{counts && counts.overdue > 0 ? ` ${counts.overdue} overdue.` : ""}</div></div>
      <div className="tabs" role="tablist" aria-label="Case lists">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={scope === k} onClick={() => { setScope(k); setNotice(null); }}>{l}{counts && k === "open" && counts.open ? ` (${counts.open})` : ""}</button>)}</div>
      <div aria-live="polite">{notice && <Banner tone={notice.tone} onClose={() => setNotice(null)}>{notice.text}</Banner>}</div>
      {error && <Banner onClose={reload}>{errText(error)}</Banner>}
      {loading && !data ? <Loading n={2} /> : data && data.cases.length === 0
        ? <Empty title={scope === "open" ? "Nothing needs attention" : scope === "mine" ? "Nothing claimed" : scope === "team" ? "Nobody else has anything claimed" : "Nothing resolved yet"}>{scope === "open" ? "When a booking or payment is stuck, it appears here with what to check." : ""}</Empty>
        : <div className="stack">{(data ? data.cases : []).map((c) => <CaseCard key={c.id} c={c} scope={scope} userId={principal.userId} api={api} onChanged={reload} setNotice={setNotice} />)}</div>}
    </div>
  );
}
