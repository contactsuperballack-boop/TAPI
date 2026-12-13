import { useCallback, useEffect, useMemo, useState } from "react";
import { Banner, Chip, Loading, errText } from "./ui.jsx";

const FILTERS = ["active", "waiting", "assigned", "escalated", "resolved", "all"];
const label = (s) => String(s || "").replaceAll("_", " ");
const time = (v) => v ? new Date(v).toLocaleString() : "—";

export function SupportDeskView({ api, onAuthError }) {
  const [filter, setFilter] = useState("active");
  const [tickets, setTickets] = useState([]);
  const [selected, setSelected] = useState("");
  const [detail, setDetail] = useState(null);
  const [staff, setStaff] = useState([]);
  const [reply, setReply] = useState("");
  const [note, setNote] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [templateComponents, setTemplateComponents] = useState("[]");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refreshQueue = useCallback(async () => {
    try {
      const [rows, people] = await Promise.all([api.listSupportTickets(filter), api.listSupportAgents()]);
      setTickets(rows); setStaff(people);
      setSelected((current) => current && rows.some((r) => r.id === current) ? current : (rows[0] && rows[0].id) || "");
      setError("");
    } catch (e) { if (e.status === 401) onAuthError(); else setError(errText(e)); }
    finally { setLoading(false); }
  }, [api, filter, onAuthError]);

  const refreshDetail = useCallback(async (id = selected) => {
    if (!id) { setDetail(null); return; }
    try { setDetail(await api.getSupportTicket(id)); setError(""); }
    catch (e) { if (e.status === 401) onAuthError(); else setError(errText(e)); }
  }, [api, selected, onAuthError]);

  useEffect(() => { refreshQueue(); }, [refreshQueue]);
  useEffect(() => { refreshDetail(selected); }, [selected, refreshDetail]);

  const ticket = detail && detail.ticket;
  const inWindow = ticket && ticket.customer_window_expires_at && new Date(ticket.customer_window_expires_at).getTime() > Date.now();
  const act = async (fn, message) => {
    setBusy(true); setError(""); setNotice("");
    try { await fn(); await refreshQueue(); await refreshDetail(selected); setNotice(message); }
    catch (e) { if (e.status === 401) onAuthError(); else setError(errText(e)); }
    finally { setBusy(false); }
  };

  async function submitReply(e) {
    e.preventDefault(); const value = reply.trim(); if (!value || !ticket) return;
    await act(async () => { await api.sendSupportReply(ticket.id, value); setReply(""); }, "Reply sent.");
  }
  async function submitTemplate(e) {
    e.preventDefault(); if (!ticket || !templateName.trim()) return;
    let components;
    try { components = JSON.parse(templateComponents || "[]"); if (!Array.isArray(components)) throw new Error("Template components must be a JSON array."); }
    catch (e) { setError(e.message); return; }
    await act(() => api.sendSupportTemplate(ticket.id, templateName.trim(), components), "Approved template submitted to WhatsApp.");
    setTemplateName(""); setTemplateComponents("[]");
  }

  async function submitNote(e) {
    e.preventDefault(); const value = note.trim(); if (!value || !ticket) return;
    await act(async () => { await api.addSupportNote(ticket.id, value); setNote(""); }, "Internal note added.");
  }

  const messages = useMemo(() => detail && detail.messages ? detail.messages : [], [detail]);

  return <div className="support-page">
    <div className="row between wrap"><div><p className="eyebrow">OPERATIONS</p><h1>Human Support Desk</h1><p className="sub">Manage WhatsApp handovers, traveller conversations and booking issues.</p></div><button className="btn" onClick={() => { refreshQueue(); refreshDetail(); }} disabled={busy}>Refresh</button></div>
    {error && <div className="support-alert"><Banner tone="bad">{error}</Banner></div>}
    {notice && <div className="support-alert"><Banner tone="ok">{notice}</Banner></div>}
    <div className="tabs support-filters" role="tablist" aria-label="Ticket queue">
      {FILTERS.map((v) => <button key={v} role="tab" aria-selected={filter === v} onClick={() => { setLoading(true); setFilter(v); }}>{label(v)}</button>)}
    </div>
    <div className="support-layout">
      <section className="support-queue card">
        <div className="row between"><strong>Queue</strong><span className="sub">{tickets.length} tickets</span></div>
        {loading ? <Loading n={3} /> : tickets.length === 0 ? <div className="empty"><h2>No tickets here</h2><p>New handovers will appear in this queue.</p></div> : <div className="support-ticket-list">
          {tickets.map((t) => <button key={t.id} className={`support-ticket ${selected === t.id ? "selected" : ""}`} onClick={() => setSelected(t.id)}>
            <div className="row between"><strong>{t.phone_e164 || t.wa_id || "WhatsApp traveller"}</strong><Chip tone={t.priority === "urgent" || t.priority === "high" ? "warn" : "muted"}>{label(t.priority)}</Chip></div>
            <div className="support-ticket-preview">{t.last_message || t.ai_summary || label(t.reason_code)}</div>
            <div className="row between"><Chip tone={t.queue_status === "waiting" ? "warn" : t.queue_status === "resolved" ? "ok" : "info"}>{label(t.queue_status)}</Chip><span className="sub">{time(t.last_message_at || t.created_at)}</span></div>
          </button>)}
        </div>}
      </section>
      <section className="support-detail card">
        {!ticket ? <div className="empty"><h2>Select a conversation</h2><p>Choose a ticket from the queue to inspect its transcript and take action.</p></div> : <>
          <div className="support-detail-head"><div><div className="row wrap"><h2>{ticket.phone_e164 || ticket.wa_id || "WhatsApp traveller"}</h2><Chip tone={ticket.owner_type === "human" ? "info" : "muted"}>{ticket.owner_type} owned</Chip><Chip tone={ticket.queue_status === "resolved" ? "ok" : "warn"}>{label(ticket.queue_status)}</Chip></div><p className="sub">{label(ticket.reason_code)} · Opened {time(ticket.created_at)}</p></div>
            <div className="row wrap"><button className="btn sm" disabled={busy || ticket.owner_type === "human"} onClick={() => act(() => api.takeoverSupportTicket(ticket.id), "You took over this conversation.")}>Take over</button><button className="btn sm" disabled={busy || ticket.owner_type !== "human"} onClick={() => act(() => api.releaseSupportTicket(ticket.id), "Conversation released to AI.")}>Release to AI</button><button className="btn sm" disabled={busy || ticket.queue_status === "resolved"} onClick={() => act(() => api.resolveSupportTicket(ticket.id), "Ticket resolved.")}>Resolve</button></div>
          </div>
          <div className="support-context-grid">
            <div><span className="sub">Trip</span><strong>{ticket.trip_title || "Not linked"}</strong><small>{ticket.trip_status ? label(ticket.trip_status) : "No active trip"}</small></div>
            <div><span className="sub">Booking</span><strong>{ticket.booking_reference || ticket.booking_id || "Not linked"}</strong><small>{ticket.booking_status ? label(ticket.booking_status) : "No booking status"}</small></div>
            <div><span className="sub">Order</span><strong>{ticket.order_id || "Not linked"}</strong><small>{ticket.order_status ? label(ticket.order_status) : "No order status"}</small></div>
            <div><span className="sub">Customer window</span><strong>{inWindow ? "Open" : "Closed"}</strong><small>Expires {time(ticket.customer_window_expires_at)}</small></div>
          </div>
          {ticket.ai_summary && <div className="support-summary"><strong>Handover context</strong><p>{ticket.ai_summary}</p></div>}
          <div className="support-transcript" aria-label="Conversation transcript">
            {messages.map((m) => <div key={m.id} className={`support-bubble ${m.direction === "inbound" ? "inbound" : "outbound"}`}><div className="row between"><strong>{m.sender_type}</strong><span>{time(m.created_at)}</span></div><p>{m.body_text || (m.message_type === "document" ? "Document message" : "Interactive or media message")}</p><small>{m.delivery_status ? `Delivery: ${m.delivery_status}` : m.payload_json && m.payload_json.deliveryState ? `Delivery: ${m.payload_json.deliveryState}` : m.wa_message_id ? "Sent to WhatsApp" : ""}</small></div>)}
          </div>
          {detail.notes && detail.notes.length > 0 && <div className="support-notes"><strong>Internal notes</strong>{detail.notes.map((n) => <div key={n.id}><p>{n.note_text}</p><small>{n.author_name || "Consultant"} · {time(n.created_at)}</small></div>)}</div>}
          <form className="support-compose" onSubmit={submitReply}><label htmlFor="support-reply">Reply to traveller</label><textarea id="support-reply" className="textarea" value={reply} onChange={(e) => setReply(e.target.value)} maxLength={4096} placeholder={inWindow ? "Write a WhatsApp reply…" : "The 24-hour session is closed. Use an approved template instead."} disabled={busy || ticket.owner_type !== "human" || !inWindow} /><div className="row between"><span className="sub">{ticket.owner_type !== "human" ? "Take over before replying." : !inWindow ? "Use an approved template below." : "Replies are sent through the WhatsApp Cloud API."}</span><button className="btn primary" disabled={busy || !inWindow || ticket.owner_type !== "human" || !reply.trim()}>Send reply</button></div></form>
          {!inWindow && ticket.owner_type === "human" && <form className="support-compose" onSubmit={submitTemplate}><label htmlFor="support-template">Approved transactional template</label><input id="support-template" className="input" value={templateName} onChange={(e) => setTemplateName(e.target.value)} placeholder="e.g. booking_confirmed" /><textarea className="textarea" value={templateComponents} onChange={(e) => setTemplateComponents(e.target.value)} placeholder="Template components as a JSON array (default [])" /><div className="row between"><span className="sub">Only configured, approved templates can be sent. Transactional WhatsApp consent is required.</span><button className="btn primary" disabled={busy || !templateName.trim()}>Send template</button></div></form>}
          <form className="support-note-form" onSubmit={submitNote}><label htmlFor="support-note">Internal note (not sent to traveller)</label><textarea id="support-note" className="textarea" value={note} onChange={(e) => setNote(e.target.value)} maxLength={5000} placeholder="Add a private handover note…" disabled={busy} /><button className="btn sm" disabled={busy || !note.trim()}>Add note</button></form>
          <div className="support-assignment"><label htmlFor="support-assignee">Assign consultant</label><select id="support-assignee" className="select" value={ticket.assigned_agent_id || ""} onChange={(e) => e.target.value && act(() => api.assignSupportTicket(ticket.id, e.target.value), "Ticket assigned.")} disabled={busy}><option value="">Unassigned</option>{staff.map((s) => <option key={s.userId} value={s.userId}>{s.fullName} · {s.role}</option>)}</select></div>
        </>}
      </section>
    </div>
  </div>;
}
