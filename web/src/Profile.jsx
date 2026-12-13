import { useEffect, useState } from "react";
import { useLoad } from "./useLoad.js";
import { Banner, Chip, Field, Loading, errText } from "./ui.jsx";
import { useSession } from "./session.jsx";

const LABELS = { firstName: "first name", lastName: "last name", email: "email", dateOfBirth: "date of birth", passportNumber: "passport number", nationality: "nationality", profile: "profile" };
export const missingText = (m) => (m || []).map((k) => LABELS[k] || k).join(", ");

// Shared by travellers (their own details) and staff (a client's details). Empty fields are not sent, so
// saving never wipes anything; the passport is write-only here (only the masked value comes back).
export function ProfileForm({ person, onSave, saveLabel = "Save details" }) {
  const [f, setF] = useState({ firstName: person.firstName || "", lastName: person.lastName || "", phone: person.phone || "", dateOfBirth: person.dateOfBirth || "", nationality: person.nationality || "", passportNumber: "" });
  const [st, setSt] = useState({ busy: false, error: null, saved: false });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  async function submit(e) {
    e.preventDefault(); setSt({ busy: true, error: null, saved: false });
    const body = {};
    for (const [k, v] of Object.entries(f)) { const t = String(v).trim(); if (t) body[k] = t; else if (k === "phone" && person.phone) body.phone = ""; }
    try { await onSave(body); setF((x) => ({ ...x, passportNumber: "" })); setSt({ busy: false, error: null, saved: true }); } catch (ex) { setSt({ busy: false, error: errText(ex), saved: false }); }
  }
  return (
    <form className="stack" onSubmit={submit}>
      {st.error && <Banner>{st.error}</Banner>}
      {st.saved && <Banner tone="ok">Saved.</Banner>}
      <div className="grid2 tight">
        <Field label="First name" id="pf-f"><input id="pf-f" className="input" value={f.firstName} onChange={set("firstName")} required /></Field>
        <Field label="Last name" id="pf-l"><input id="pf-l" className="input" value={f.lastName} onChange={set("lastName")} required /></Field>
        <Field label="Date of birth" id="pf-d"><input id="pf-d" className="input" type="date" value={f.dateOfBirth} onChange={set("dateOfBirth")} /></Field>
        <Field label="Nationality (2 letters)" id="pf-n"><input id="pf-n" className="input" maxLength={2} value={f.nationality} onChange={(e) => setF({ ...f, nationality: e.target.value.toUpperCase() })} placeholder="NG" /></Field>
      </div>
      <Field label={person.passportMasked ? `Passport number (on file: ${person.passportMasked}). Enter a new one to replace it` : "Passport number"} id="pf-p">
        <input id="pf-p" className="input" autoComplete="off" value={f.passportNumber} onChange={set("passportNumber")} />
      </Field>
      <Field label="Phone" id="pf-ph"><input id="pf-ph" className="input" type="tel" value={f.phone} onChange={set("phone")} /></Field>
      <p className="sub" style={{ margin: 0 }}>Passport details are used only to make bookings. They are never shown again in full and never sent to the AI assistant.</p>
      <button className="btn primary" disabled={st.busy}>{st.busy ? "Saving…" : saveLabel}</button>
    </form>
  );
}

function LetsFGConnectionCard({ api, onAuthError }) {
  const [status, setStatus] = useState(null);
  const [tools, setTools] = useState(null);
  const [sample, setSample] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function refresh() {
    try { setStatus(await api.letsfgStatus()); setError(""); }
    catch (e) { if (e.status === 401) onAuthError(); else setError(errText(e)); }
  }
  useEffect(() => {
    refresh();
    if (window.location.hash.includes("letsfg=connected")) setNotice("Your LetsFG account is connected.");
    if (window.location.hash.includes("letsfg=error")) setError("LetsFG connection was not completed. Please try again.");
  }, []);
  async function connect() {
    setBusy(true); setError("");
    try { const result = await api.startLetsFGConnect(); window.location.assign(result.authorizationUrl); }
    catch (e) { if (e.status === 401) onAuthError(); else setError(errText(e)); setBusy(false); }
  }
  async function captureSample() {
    setBusy(true); setError(""); setSample(null);
    try { setSample(await api.letsfgProbeSearch({ origin: "LOS", destination: "LHR", departDate: new Date(Date.now() + 45 * 86400000).toISOString().slice(0, 10) })); }
    catch (e) { if (e.status === 401) onAuthError(); else setError(errText(e)); }
    finally { setBusy(false); }
  }
  async function inspectTools() {
    setBusy(true); setError("");
    try { const result = await api.letsfgTools(); setTools(result.tools || []); }
    catch (e) { if (e.status === 401) onAuthError(); else setError(errText(e)); }
    finally { setBusy(false); }
  }
  async function disconnect() {
    setBusy(true); setError("");
    try { await api.disconnectLetsFG(); setStatus({ connected: false, status: "disconnected", scopes: [] }); setTools(null); setNotice("LetsFG has been disconnected from this TAPI account."); }
    catch (e) { if (e.status === 401) onAuthError(); else setError(errText(e)); }
    finally { setBusy(false); }
  }
  return <section className="card stack">
    <div className="row between"><div><h2>LetsFG connection</h2><p className="sub">Connect your own LetsFG account to enable supplier access through its hosted MCP service.</p></div><Chip tone={status?.connected ? "ok" : "muted"}>{status?.connected ? "Connected" : "Not connected"}</Chip></div>
    {error && <Banner>{error}</Banner>}{notice && <Banner tone="ok">{notice}</Banner>}
    <p className="sub" style={{ margin: 0 }}>Connecting uses OAuth approval and does not require a card. This TAPI integration defaults to flight-search scope only. Hotel search may require a payment method on your LetsFG account. Booking permissions remain disabled until TAPI's payment ownership and supplier-booking policy are approved.</p>
    {status?.connected ? <>
      <div className="kv"><dt>Granted scopes</dt><dd>{(status.scopes || []).join(", ") || "Not reported"}</dd><dt>Connected</dt><dd>{status.connectedAt ? new Date(status.connectedAt).toLocaleString() : "—"}</dd></div>
      <div className="row wrap"><button className="btn primary" onClick={inspectTools} disabled={busy}>{busy ? "Checking…" : "Inspect MCP tools"}</button><button className="btn" onClick={captureSample} disabled={busy}>{busy ? "Working…" : "Capture sample search"}</button><button className="btn danger" onClick={disconnect} disabled={busy}>Disconnect</button></div>
      {sample && <div className="stack"><strong>Sample search result (read-only, nothing booked)</strong><p className="sub">Copy everything below and send it to the TAPI developers so flight results can be matched exactly.</p><textarea className="textarea" readOnly rows={10} value={JSON.stringify(sample, null, 2)} onFocus={(e) => e.target.select()} /></div>}
      {tools && <div className="stack"><strong>LetsFG tools available to this connection</strong>{tools.length ? tools.map((tool) => <div className="tool-row" key={tool.name}><strong>{tool.name}</strong><span className="sub">{tool.description}</span></div>) : <p className="sub">No tools were returned by the connected MCP server.</p>}</div>}
    </> : <button className="btn primary" onClick={connect} disabled={busy}>{busy ? "Preparing connection…" : "Connect LetsFG"}</button>}
  </section>;
}

export function MyDetails({ onAuthError }) {
  const { api } = useSession();
  const { data, error, loading, reload } = useLoad(() => api.myProfile(), [api], onAuthError);
  if (loading && !data) return <Loading n={2} />;
  return (
    <div className="stack">
      <div><h1>My details</h1><div className="sub">What we send to airlines and hotels when you book.</div></div>
      {error && <Banner onClose={reload}>{errText(error)}</Banner>}
      {data && (
        <>
          <div className="card"><dl className="kv"><dt>Email</dt><dd>{data.email}</dd></dl></div>
          {data.missingForFlights.length > 0
            ? <Banner tone="warn">To book flights we still need your {missingText(data.missingForFlights)}.</Banner>
            : <Chip tone="ok">Ready to book flights</Chip>}
          <div className="card"><ProfileForm person={data} onSave={async (b) => { await api.updateMyProfile(b); await reload(); }} /></div>
          <LetsFGConnectionCard api={api} onAuthError={onAuthError} />
        </>
      )}
    </div>
  );
}
