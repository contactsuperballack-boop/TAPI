import { useEffect, useState } from "react";
import { Banner, Chip, Field, Icon, Loading, errText } from "./ui.jsx";
import { FamilyFields, QuickPicks, familyValid, readRecent, saveRecent } from "./searchParts.jsx";
import { describeOffer, formatDate, formatMoney, priceLabelMeta } from "./format.js";

const iata = (v) => /^[A-Za-z]{3}$/.test(v || "") ? v.toUpperCase() : "";
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

export function DiscoverView({ api, go, onAuthError }) {
  const [kind, setKind] = useState("flight");
  const [form, setForm] = useState({ origin: "", destination: "", departDate: "", returnDate: "", adults: "1", childrenAges: [], infantAges: [], hotelDest: "", checkIn: "", checkOut: "", rooms: "1" });
  const [search, setSearch] = useState({ phase: "idle", offers: [], error: null, tick: 0 });
  const [trips, setTrips] = useState(null);
  const [tripsError, setTripsError] = useState(null);
  const [targetTrip, setTargetTrip] = useState({});
  const [adding, setAdding] = useState({});
  const [added, setAdded] = useState({});
  const [addError, setAddError] = useState(null);
  const [sort, setSort] = useState("price");
  const [recent, setRecent] = useState(readRecent);

  async function loadTrips() {
    try { setTrips(await api.listTrips()); setTripsError(null); }
    catch (e) { if (e.status === 401 || e.status === 403) onAuthError?.(); else setTripsError(errText(e)); }
  }
  useEffect(() => { loadTrips(); }, [api]);
  const set = (key) => (e) => setForm((v) => ({ ...v, [key]: e.target.value }));
  const valid = kind === "flight"
    ? iata(form.origin) && iata(form.destination) && form.origin.toUpperCase() !== form.destination.toUpperCase() && form.departDate >= today() && (!form.returnDate || form.returnDate >= form.departDate) && familyValid(form)
    : form.hotelDest.trim() && form.checkIn >= today() && form.checkOut > form.checkIn && Number(form.rooms) >= 1 && Number(form.adults) >= 1;

  async function run(e) {
    e.preventDefault(); setSearch({ phase: "searching", offers: [], error: null, tick: 0 }); setAddError(null); setAdded({});
    const tick = (n) => setSearch((s) => ({ ...s, tick: n }));
    try {
      const result = kind === "flight"
        ? await api.searchFlights({ ...form, origin: iata(form.origin), destination: iata(form.destination) }, tick)
        : await api.searchHotels({ destination: form.hotelDest.trim(), checkIn: form.checkIn, checkOut: form.checkOut, adults: form.adults, rooms: form.rooms }, tick);
      if (kind === "flight") { saveRecent(iata(form.origin), iata(form.destination)); setRecent(readRecent()); }
      setSearch({ phase: "done", offers: result.offers || [], error: null, tick: 0 });
    } catch (error) {
      if (error.status === 401 || error.status === 403) onAuthError?.();
      setSearch({ phase: "error", offers: [], error, tick: 0 });
    }
  }
  async function add(offer) {
    const offerId = offer.offerId;
    const tripId = targetTrip[offerId];
    if (!offerId || !tripId) return;
    setAdding((v) => ({ ...v, [offerId]: true })); setAddError(null);
    try {
      await api.addItem(tripId, kind, offerId);
      setAdded((v) => ({ ...v, [offerId]: true }));
    } catch (error) {
      if (error.status === 401 || error.status === 403) onAuthError?.();
      setAddError(errText(error));
    } finally { setAdding((v) => ({ ...v, [offerId]: false })); }
  }
  const offers = [...search.offers].sort((a, b) => {
    if (sort === "price") return (Number(a.price) || Infinity) - (Number(b.price) || Infinity);
    if (sort === "price-desc") return (Number(b.price) || -Infinity) - (Number(a.price) || -Infinity);
    return String(a.supplier || "").localeCompare(String(b.supplier || ""));
  });

  return <div className="stack discover-view">
    <div className="row between wrap">
      <div><h1>Discover travel</h1><p className="sub" style={{ margin: "4px 0 0" }}>Compare available flight and hotel offers from connected suppliers.</p></div>
      <button className="btn ghost" onClick={() => go("#/trips")}>My trips <Icon name="trips" size={17} /></button>
    </div>
    <div className="tabs" role="tablist" aria-label="Travel search type">
      <button role="tab" aria-selected={kind === "flight"} onClick={() => { setKind("flight"); setSearch({ phase: "idle", offers: [], error: null, tick: 0 }); }}><Icon name="plane" size={17} /> Flights</button>
      <button role="tab" aria-selected={kind === "hotel"} onClick={() => { setKind("hotel"); setSearch({ phase: "idle", offers: [], error: null, tick: 0 }); }}><Icon name="bed" size={17} /> Hotels</button>
    </div>
    <form className="card stack" onSubmit={run}>
      {kind === "flight" ? <>
        <QuickPicks recent={recent} origin={form.origin} destination={form.destination} onOrigin={(c) => setForm((v) => ({ ...v, origin: c }))} onDestination={(c) => setForm((v) => ({ ...v, destination: c }))} onRoute={(o, d) => setForm((v) => ({ ...v, origin: o, destination: d }))} />
        <div className="grid2 tight">
          <Field label="From · airport code" id="discover-origin"><input id="discover-origin" className="input" autoComplete="off" maxLength={3} value={form.origin} onChange={(e) => setForm((v) => ({ ...v, origin: e.target.value.toUpperCase() }))} placeholder="ABV" required /></Field>
          <Field label="To · airport code" id="discover-destination"><input id="discover-destination" className="input" autoComplete="off" maxLength={3} value={form.destination} onChange={(e) => setForm((v) => ({ ...v, destination: e.target.value.toUpperCase() }))} placeholder="LOS" required /></Field>
          <Field label="Departure" id="discover-depart"><input id="discover-depart" className="input" type="date" min={today()} value={form.departDate} onChange={set("departDate")} required /></Field>
          <Field label="Return · optional" id="discover-return"><input id="discover-return" className="input" type="date" min={form.departDate || today()} value={form.returnDate} onChange={set("returnDate")} /></Field>
          <Field label="Adults" id="discover-adults"><input id="discover-adults" className="input num" type="number" min="1" max="9" value={form.adults} onChange={set("adults")} /></Field>
          <FamilyFields idp="discover" adults={form.adults} childrenAges={form.childrenAges} infantAges={form.infantAges} onChange={(patch) => setForm((v) => ({ ...v, ...patch }))} />
        </div>
      </> : <div className="grid2 tight">
        <Field label="Destination · city or area" id="discover-hotel-destination"><input id="discover-hotel-destination" className="input" value={form.hotelDest} onChange={set("hotelDest")} placeholder="Lagos, Nigeria" required /></Field>
        <Field label="Rooms" id="discover-rooms"><input id="discover-rooms" className="input num" type="number" min="1" max="5" value={form.rooms} onChange={set("rooms")} /></Field>
        <Field label="Check-in" id="discover-checkin"><input id="discover-checkin" className="input" type="date" min={today()} value={form.checkIn} onChange={set("checkIn")} required /></Field>
        <Field label="Check-out" id="discover-checkout"><input id="discover-checkout" className="input" type="date" min={form.checkIn || today()} value={form.checkOut} onChange={set("checkOut")} required /></Field>
        <Field label="Adults" id="discover-hotel-adults"><input id="discover-hotel-adults" className="input num" type="number" min="1" max="9" value={form.adults} onChange={set("adults")} /></Field>
      </div>}
      <div className="row between wrap"><span className="sub">Searches use connected supplier inventory. Availability and prices can change.</span><button className="btn primary" disabled={!valid || search.phase === "searching"}><Icon name="search" size={18} />{search.phase === "searching" ? "Searching…" : `Search ${kind === "flight" ? "flights" : "hotels"}`}</button></div>
    </form>
    <div aria-live="polite">{search.phase === "searching" && <Banner tone="info">Searching connected suppliers{search.tick > 1 ? ` · check ${search.tick}` : ""}…</Banner>}{search.error && <Banner onClose={() => setSearch((s) => ({ ...s, error: null }))}>{errText(search.error)}</Banner>}{addError && <Banner onClose={() => setAddError(null)}>{addError}</Banner>}</div>
    {search.phase === "done" && <div className="stack">
      <div className="row between wrap"><div><h2 style={{ margin: 0 }}>{offers.length} {kind === "flight" ? "flight" : "hotel"} {offers.length === 1 ? "offer" : "offers"}</h2><p className="sub" style={{ margin: "3px 0 0" }}>Prices are indicative until refreshed and approved.</p></div><Field label="Sort by" id="discover-sort"><select id="discover-sort" className="select" value={sort} onChange={(e) => setSort(e.target.value)}><option value="price">Lowest price</option><option value="price-desc">Highest price</option><option value="supplier">Supplier name</option></select></Field></div>
      {offers.length === 0 ? <div className="empty"><h2>No offers found</h2><p>Try a different date, airport or destination.</p></div> : offers.map((offer, index) => {
        const id = offer.offerId || `missing-${index}`; const d = describeOffer(kind, offer); const price = priceLabelMeta(offer.price_label || "estimated");
        return <article className="card item" key={id}>
          <div className="top"><div className="row" style={{ alignItems: "start" }}><span className="ico"><Icon name={kind === "flight" ? "plane" : "bed"} /></span><div><strong>{d.title}</strong><div className="lines">{d.lines.map((line, i) => <span key={i}>{line}</span>)}</div>{offer.supplier && <span className="sub">Supplier: {offer.supplier}</span>}</div></div><div style={{ textAlign: "right" }}><div className="price num">{formatMoney(offer.price, offer.currency)}</div><Chip tone={price.tone} title={price.hint}>{price.text}</Chip></div></div>
          {tripsError && <p className="sub">Trip list unavailable: {tripsError}</p>}
          {added[id] ? <Chip tone="ok">Added to trip</Chip> : <div className="row wrap offer-actions"><div style={{ flex: "1 1 190px" }}><label className="sr" htmlFor={`target-${id}`}>Choose a trip</label><select id={`target-${id}`} className="select" value={targetTrip[id] || ""} onChange={(e) => setTargetTrip((v) => ({ ...v, [id]: e.target.value }))}><option value="">Add to an existing trip…</option>{(trips || []).map((trip) => <option key={trip.id} value={trip.id}>{trip.title}</option>)}</select></div><button className="btn primary" disabled={!offer.offerId || !targetTrip[id] || adding[id] || !trips?.length} onClick={() => add(offer)}>{adding[id] ? "Adding…" : "Add to trip"}</button></div>}
        </article>;
      })}
      <p className="sub">Adding an offer saves it to your trip; it does not book or charge you. You will review the price and explicitly approve any booking later.</p>
    </div>}
    {search.phase === "idle" && <div className="discover-note"><strong>Plan first. Approve when ready.</strong><span>Search results are proposals only. TAPI rechecks supplier availability and requires your approval before any booking action.</span></div>}
    {!trips?.length && !tripsError && <p className="sub">You have no trips yet. <button className="linklike" onClick={() => go("#/trips")}>Create a trip</button> before adding offers.</p>}
  </div>;
}
