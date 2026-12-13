import { useEffect, useState } from "react";
import { Banner, Chip, Icon, Loading } from "./ui.jsx";
import { useSession } from "./session.jsx";
import { dateRange, tripStatusMeta } from "./format.js";

// A staff "start of day" board built only from endpoints the app already uses.
// Each tile fails independently so one slow or unavailable source never blanks the page.
const ACTIVE_TRIP = new Set(["researching", "itinerary_ready", "awaiting_approval", "booking", "partially_booked", "needs_attention"]);
const greet = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening"; };

export function OverviewView({ go }) {
  const { api, principal } = useSession();
  const [s, setS] = useState({ loading: true });
  useEffect(() => {
    let alive = true;
    const settle = (p) => p.then((v) => ({ ok: true, v }), () => ({ ok: false }));
    (async () => {
      const [trips, cases, reqs, tickets] = await Promise.all([
        settle(api.listTrips()), settle(api.listCases("open")), settle(api.listRequests("open")),
        principal.type === "session" ? settle(api.listSupportTickets("active")) : Promise.resolve({ ok: false }),
      ]);
      if (alive) setS({ loading: false, trips, cases, reqs, tickets });
    })();
    return () => { alive = false; };
  }, [api, principal.type]);

  if (s.loading) return <div className="stack"><section className="hero"><div className="eyebrow">&nbsp;</div><h1>{greet()}</h1></section><Loading n={2} /></div>;

  const trips = s.trips.ok ? s.trips.v : [];
  const counts = s.cases.ok ? s.cases.v.counts || {} : null;
  const open = counts ? Number(counts.open || 0) : null;
  const overdue = counts ? Number(counts.overdue || 0) : 0;
  const reqOpen = s.reqs.ok ? (s.reqs.v || []).length : null;
  const tkOpen = s.tickets.ok ? (s.tickets.v || []).length : null;
  const active = trips.filter((t) => ACTIVE_TRIP.has(t.status));
  const waiting = trips.filter((t) => t.status === "awaiting_approval").length;
  const upcoming = [...active].sort((a, b) => String(a.start_date || "9").localeCompare(String(b.start_date || "9"))).slice(0, 5);
  const first = (principal.fullName || "").split(" ")[0];
  const failed = [!s.trips.ok && "trips", !s.cases.ok && "attention cases", !s.reqs.ok && "requests"].filter(Boolean);

  const Tile = ({ icon, label, value, note, to, hot }) => (
    <button className={`stat${hot ? " hot" : ""}`} onClick={() => go(to)}>
      <span className="label"><span className="ico"><Icon name={icon} size={18} /></span>{label}</span>
      <span className="value num">{value == null ? "–" : value}</span>
      <span className="note">{note}</span>
    </button>
  );

  return (
    <div className="stack">
      <section className="hero"><div className="eyebrow">{new Date().toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" })}</div><h1>{greet()}{first ? `, ${first}` : ""}</h1><div className="sub">{overdue > 0 ? <><strong>{overdue} case{overdue === 1 ? " is" : "s are"} overdue.</strong> Start there.</> : open ? "A few things need a person today." : "Nothing is waiting on you right now."}</div></section>
      {failed.length > 0 && <Banner tone="warn">Some figures could not load ({failed.join(", ")}). The rest is up to date.</Banner>}
      <div className="stats">
        <Tile icon="alert" label="Needs attention" value={open} note={overdue > 0 ? `${overdue} overdue` : open === 0 ? "All clear" : "Unclaimed cases"} to="#/attention" hot={overdue > 0} />
        <Tile icon="chat" label="Booking requests" value={reqOpen} note={reqOpen ? "Waiting for an agent" : "None waiting"} to="#/requests" />
        {tkOpen != null && <Tile icon="chat" label="Support desk" value={tkOpen} note={tkOpen ? "Active conversations" : "No open chats"} to="#/support" />}
        <Tile icon="trips" label="Trips in motion" value={s.trips.ok ? active.length : null} note={waiting ? `${waiting} awaiting approval` : "Planning and booking"} to="#/trips" />
      </div>
      <div className="quick">
        <button className="btn primary" onClick={() => go("#/discover")}><Icon name="search" size={18} />Search flights and hotels</button>
        <button className="btn" onClick={() => go("#/trips")}><Icon name="plus" size={18} />New trip</button>
      </div>
      <div className="section-head"><h2>Trips to watch</h2><button className="linklike" onClick={() => go("#/trips")}>View all</button></div>
      {upcoming.length === 0 ? <div className="sub">No trips in progress. Start one from Trips or Discover.</div> : (
        <div className="stack">
          {upcoming.map((t) => { const st = tripStatusMeta(t.status); return (
            <button key={t.id} className="card click" onClick={() => go(`#/trips/${t.id}`)}>
              <div className="row between" style={{ alignItems: "start" }}>
                <div><strong>{t.title}</strong><div className="sub">{[t.origin, t.destination].filter(Boolean).join(" → ") || "Route not set"} · {dateRange(t.start_date, t.end_date)}</div></div>
                <Chip tone={st.tone}>{st.text}</Chip>
              </div>
            </button>); })}
        </div>
      )}
    </div>
  );
}
