import { Field } from "./ui.jsx";

// Shared flight-search pieces used by Discover and the in-trip search:
// quick picks (selection over typing) and explicit child/infant ages.
export const POPULAR = [["ABV", "Abuja"], ["LOS", "Lagos"], ["PHC", "Port Harcourt"], ["KAN", "Kano"], ["ENU", "Enugu"], ["ACC", "Accra"], ["LHR", "London"], ["DXB", "Dubai"], ["JFK", "New York"]];
const RECENT_KEY = "tapi.recent.routes";
export const readRecent = () => { try { const v = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); return Array.isArray(v) ? v.filter((r) => r && r.o && r.d).slice(0, 4) : []; } catch (_) { return []; } };
export const saveRecent = (o, d) => { try { if (!o || !d) return; const next = [{ o, d }, ...readRecent().filter((r) => !(r.o === o && r.d === d))].slice(0, 4); localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch (_) { /* private mode */ } };

export const ageOk = (v, lo, hi) => v !== "" && v != null && Number.isInteger(Number(v)) && Number(v) >= lo && Number(v) <= hi;
const resize = (arr, n) => Array.from({ length: n }, (_, i) => (arr[i] === undefined ? "" : arr[i]));

// True when every child and infant has a chosen age and the party is bookable as a group.
export function familyValid(f) {
  const adults = Number(f.adults) || 1; const c = f.childrenAges || []; const i = f.infantAges || [];
  return c.every((a) => ageOk(a, 2, 17)) && i.every((a) => ageOk(a, 0, 1)) && i.length <= adults && adults + c.length + i.length <= 9;
}

export function QuickPicks({ recent, origin, destination, onOrigin, onDestination, onRoute }) {
  return (
    <div className="search-hint">
      {recent.length > 0 && <div className="pick-group"><span className="label">Recent</span><div className="picks">{recent.map((r) => <button type="button" key={r.o + r.d} className="pick" aria-pressed={origin === r.o && destination === r.d} onClick={() => onRoute(r.o, r.d)}>{r.o} → {r.d}</button>)}</div></div>}
      <div className="pick-group"><span className="label">From</span><div className="picks">{POPULAR.map(([c, n]) => <button type="button" key={c} className="pick" aria-pressed={origin === c} onClick={() => onOrigin(c)}>{c}<small>{n}</small></button>)}</div></div>
      <div className="pick-group"><span className="label">To</span><div className="picks">{POPULAR.map(([c, n]) => <button type="button" key={c} className="pick" aria-pressed={destination === c} onClick={() => onDestination(c)}>{c}<small>{n}</small></button>)}</div></div>
    </div>
  );
}

// Count inputs plus one required age selector per child and infant. Ages are never defaulted.
export function FamilyFields({ idp, adults, childrenAges, infantAges, onChange }) {
  const set = (patch) => onChange(patch);
  return (
    <>
      <Field label="Children (2–17)" id={`${idp}-c`}><input id={`${idp}-c`} className="input num" type="number" min="0" max="8" value={childrenAges.length} onChange={(e) => set({ childrenAges: resize(childrenAges, Math.max(0, Math.min(8, Number(e.target.value) || 0))) })} /></Field>
      <Field label="Infants (under 2)" id={`${idp}-i`}><input id={`${idp}-i`} className="input num" type="number" min="0" max="9" value={infantAges.length} onChange={(e) => set({ infantAges: resize(infantAges, Math.max(0, Math.min(9, Number(e.target.value) || 0))) })} /></Field>
      {childrenAges.map((a, i) => <Field key={`c${i}`} label={`Child ${i + 1} age on travel date`} id={`${idp}-ca${i}`}><select id={`${idp}-ca${i}`} className="input" value={a} required onChange={(e) => set({ childrenAges: childrenAges.map((x, j) => (j === i ? e.target.value : x)) })}><option value="">Select age</option>{Array.from({ length: 16 }, (_, k) => k + 2).map((n) => <option key={n} value={n}>{n}</option>)}</select></Field>)}
      {infantAges.map((a, i) => <Field key={`i${i}`} label={`Infant ${i + 1} age on travel date`} id={`${idp}-ia${i}`}><select id={`${idp}-ia${i}`} className="input" value={a} required onChange={(e) => set({ infantAges: infantAges.map((x, j) => (j === i ? e.target.value : x)) })}><option value="">Select age</option><option value="0">Under 1</option><option value="1">1</option></select></Field>)}
      {infantAges.length > (Number(adults) || 1) && <div className="sub" style={{ gridColumn: "1 / -1" }}>Each infant travels with an adult, so infants cannot outnumber adults.</div>}
    </>
  );
}
