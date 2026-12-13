import { useEffect, useState } from "react";
import { Banner, Field, Loading, errText } from "./ui.jsx";
import { formatDate, formatMoney } from "./format.js";

// Travel Fund planner: a planning-only savings estimate for one trip. Every number shown is computed by the
// server; this form only collects inputs. Nothing here moves money or connects to a bank.
const CATEGORIES = [["transport", "Transport"], ["accommodation", "Accommodation"], ["food", "Food"], ["activities", "Activities"], ["other", "Other"]];
const TIMINGS = [["upfront", "Pay before travel"], ["on_trip", "Pay on the trip"]];
const STATUS = { ahead: ["ok", "Ahead of plan"], on_track: ["info", "On track"], behind: ["warn", "Behind plan"] };
const blankItem = () => ({ category: "transport", label: "", amount: "", timing: "upfront" });

export function FundPlanner({ api, trip }) {
  const [plan, setPlan] = useState(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  const [check, setCheck] = useState(null);
  const [actual, setActual] = useState("");
  const [form, setForm] = useState(() => initialForm(trip));

  useEffect(() => {
    let live = true;
    setLoading(true);
    api.getFundPlan(trip.id)
      .then((p) => { if (live) { setPlan(p); setLoading(false); setEditing(!p); if (p) setForm(formFromPlan(p, trip)); } })
      .catch((e) => { if (live) { setNotice({ tone: "bad", text: errText(e) }); setLoading(false); } });
    return () => { live = false; };
  }, [api, trip.id]);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setItem = (i, k, v) => setForm((f) => ({ ...f, items: f.items.map((it, j) => (j === i ? { ...it, [k]: v } : it)) }));

  async function save(e) {
    e.preventDefault();
    setBusy(true); setNotice(null);
    try {
      const body = buildBody(form);
      const saved = await api.saveFundPlan(trip.id, body);
      setPlan(saved); setEditing(false); setCheck(null);
      setNotice({ tone: "ok", text: "Savings plan saved." });
    } catch (ex) { setNotice({ tone: "bad", text: errText(ex) }); }
    finally { setBusy(false); }
  }

  async function checkIn(e) {
    e.preventDefault();
    setBusy(true); setNotice(null);
    try {
      const r = await api.fundPlanCheckIn(trip.id, Number(actual));
      setPlan(r.plan); setCheck(r.check);
    } catch (ex) { setNotice({ tone: "bad", text: errText(ex) }); }
    finally { setBusy(false); }
  }

  if (loading) return <Loading n={2} />;

  return <div className="stack fund-planner">
    <div className="journey-intro"><div>
      <h2>Travel fund</h2>
      <p className="sub">A planning estimate for saving towards this trip. It is not financial advice and not a promise of returns.</p>
    </div></div>

    {notice && <Banner tone={notice.tone} onClose={() => setNotice(null)}>{notice.text}</Banner>}

    {editing || !plan ? <form className="card stack" onSubmit={save}>
      <h3>Costs</h3>
      {form.items.map((it, i) => <div className="grid2" key={i}>
        <Field label="Category" id={`fund-cat-${i}`}>
          <select id={`fund-cat-${i}`} className="select" value={it.category} onChange={(e) => setItem(i, "category", e.target.value)}>
            {CATEGORIES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        <Field label="Description" id={`fund-label-${i}`}>
          <input id={`fund-label-${i}`} className="input" value={it.label} onChange={(e) => setItem(i, "label", e.target.value)} placeholder="e.g. Return flights" />
        </Field>
        <Field label={`Amount (${form.currency || "currency"})`} id={`fund-amount-${i}`}>
          <input id={`fund-amount-${i}`} className="input" inputMode="decimal" value={it.amount} onChange={(e) => setItem(i, "amount", e.target.value)} />
        </Field>
        <Field label="When" id={`fund-timing-${i}`}>
          <select id={`fund-timing-${i}`} className="select" value={it.timing} onChange={(e) => setItem(i, "timing", e.target.value)}>
            {TIMINGS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
      </div>)}
      <div className="row wrap">
        <button type="button" className="btn sm" onClick={() => setForm((f) => ({ ...f, items: [...f.items, blankItem()] }))} disabled={form.items.length >= 50}>Add a cost</button>
        {form.items.length > 1 && <button type="button" className="btn sm" onClick={() => setForm((f) => ({ ...f, items: f.items.slice(0, -1) }))}>Remove last</button>}
      </div>

      <h3>Savings</h3>
      <div className="grid2">
        <Field label="Trip currency" id="fund-currency">
          <input id="fund-currency" className="input" maxLength={3} value={form.currency} onChange={(e) => set("currency", e.target.value.toUpperCase())} />
        </Field>
        <Field label="Currency you earn in (if different)" id="fund-dest">
          <input id="fund-dest" className="input" maxLength={3} value={form.destinationCurrency} onChange={(e) => set("destinationCurrency", e.target.value.toUpperCase())} />
        </Field>
        <Field label="Already saved" id="fund-saved">
          <input id="fund-saved" className="input" inputMode="decimal" value={form.saved} onChange={(e) => set("saved", e.target.value)} />
        </Field>
        <Field label="Departure date" id="fund-departure">
          <input id="fund-departure" className="input" type="date" value={form.departure} onChange={(e) => set("departure", e.target.value)} />
        </Field>
        <Field label="Annual rate % (optional)" id="fund-apy">
          <input id="fund-apy" className="input" inputMode="decimal" value={form.apyPct} onChange={(e) => set("apyPct", e.target.value)} placeholder="From your savings product" />
        </Field>
        <Field label="First payment due (optional)" id="fund-first">
          <input id="fund-first" className="input" type="date" value={form.firstPaymentDue} onChange={(e) => set("firstPaymentDue", e.target.value)} />
        </Field>
      </div>
      <p className="sub">Contingency is added automatically (12%, or 15% when you earn in a different currency). Bucket dates are set from your departure date.</p>
      <div className="row wrap">
        <button className="btn primary" type="submit" disabled={busy}>{busy ? "Saving..." : "Save plan"}</button>
        {plan && <button type="button" className="btn" onClick={() => { setEditing(false); setForm(formFromPlan(plan, trip)); }}>Cancel</button>}
      </div>
    </form> : <PlanView plan={plan} onEdit={() => setEditing(true)} />}

    {!editing && plan && <form className="card stack" onSubmit={checkIn}>
      <h3>Check in</h3>
      <p className="sub">Enter what you have saved so far to see whether you are on track.</p>
      <div className="row wrap">
        <Field label={`Saved now (${plan.currency})`} id="fund-actual">
          <input id="fund-actual" className="input" inputMode="decimal" value={actual} onChange={(e) => setActual(e.target.value)} required />
        </Field>
        <button className="btn" type="submit" disabled={busy || actual === ""}>Check</button>
      </div>
      {check && <CheckResult check={check} currency={plan.currency} />}
    </form>}
  </div>;
}

function PlanView({ plan, onEdit }) {
  const p = plan.plan; const cur = plan.currency;
  const money = (v) => formatMoney(v, cur);
  return <div className="stack">
    <div className="card stack">
      <div className="row wrap"><h3>Budget</h3><button className="btn sm" onClick={onEdit}>Edit</button></div>
      <table className="fund-table"><tbody>
        {p.budget.items.map((it, i) => <tr key={i}><td>{it.label || it.category}</td><td>{it.timing === "upfront" ? "Before travel" : "On trip"}</td><td className="num">{money(it.amount)}</td></tr>)}
        <tr><td>Contingency ({p.budget.contingencyPct}%)</td><td /><td className="num">{money(p.budget.contingency)}</td></tr>
        <tr><th>Total</th><td /><th className="num">{money(p.budget.total)}</th></tr>
      </tbody></table>
      <p className="sub">Estimate. Costs are entered by you and confirmed only when you book.</p>
    </div>

    <div className="card stack">
      <h3>Savings schedule</h3>
      <p>Saved so far: <strong>{money(p.schedule.saved)}</strong>. Still to save: <strong>{money(p.schedule.gap)}</strong>, funded by {formatDate(p.schedule.fundedBy)}.</p>
      {p.schedule.feasible === false ? <Banner tone="warn">{p.schedule.reason}</Banner>
        : p.schedule.gap === 0 ? <p>Your target is already covered.</p>
        : <ul className="plain-list">
          <li>Weekly: {p.schedule.weekly.count} payments of {money(p.schedule.weekly.amount)}</li>
          <li>Every two weeks: {p.schedule.biweekly.count} payments of {money(p.schedule.biweekly.amount)}</li>
          <li>Monthly: {p.schedule.monthly.count} payments of {money(p.schedule.monthly.amount)}</li>
        </ul>}
    </div>

    <div className="card stack">
      <h3>Locked savings buckets</h3>
      <p className="sub">Two separate savings goals, each with its own maturity date. Choose products that match these dates.</p>
      <div className="grid2">
        <div><strong>Bucket A: {money(p.buckets.A.amount)}</strong><p>{p.buckets.A.purpose}</p><p className="sub">Matures {formatDate(p.buckets.A.maturesOn)}</p></div>
        <div><strong>Bucket B: {money(p.buckets.B.amount)}</strong><p>{p.buckets.B.purpose}</p><p className="sub">Matures {formatDate(p.buckets.B.maturesOn)}</p></div>
      </div>
    </div>

    {p.yield && <div className="card stack">
      <h3>Interest estimate</h3>
      {p.yield.label === "needs_rate" ? <p>{p.yield.message}</p>
        : p.yield.label === "illustrative_estimate" ? <p>{p.yield.message} Interest would be about {money(p.yield.range.low.interest)} to {money(p.yield.range.high.interest)}.</p>
        : <p>At {p.yield.apyPct}% a year, about {money(p.yield.interest)} gross interest.</p>}
      <p className="sub">{p.yield.note} {p.yield.assumption || ""}</p>
    </div>}

    <div className="card stack">
      <h3>Before you save</h3>
      <ul className="plain-list">{p.disclaimers.map((d, i) => <li key={i}>{d}</li>)}</ul>
    </div>
  </div>;
}

function CheckResult({ check, currency }) {
  const [tone, label] = STATUS[check.status] || ["info", check.status];
  const money = (v) => formatMoney(v, currency);
  return <div className="stack">
    <Banner tone={tone === "warn" ? "warn" : tone === "ok" ? "ok" : "info"}>{label}: you have {money(check.actual)} saved; the plan expected {money(check.planned)} by now.</Banner>
    <p>Remaining to save: {money(check.remainingGap)}.</p>
    {check.adjusted && check.adjusted.feasible && check.adjusted.gap > 0 && <p>To catch up, save about {money(check.adjusted.monthly.amount)} a month ({check.adjusted.monthly.count} payments).</p>}
    {check.flags.map((f, i) => <Banner key={i} tone="warn">{f}</Banner>)}
  </div>;
}

function initialForm(trip) {
  return { items: [blankItem()], currency: trip.currency || "USD", destinationCurrency: "", saved: "0", departure: trip.start_date || "", apyPct: "", firstPaymentDue: "" };
}

function formFromPlan(p, trip) {
  const i = p.inputs || {};
  return {
    items: (i.items || []).map((it) => ({ category: it.category, label: it.label || "", amount: String(it.amount), timing: it.timing })),
    currency: i.currency || p.currency || trip.currency || "USD",
    destinationCurrency: i.destinationCurrency || "",
    saved: String(i.saved ?? p.startSaved ?? 0),
    departure: i.departure || p.departure || "",
    apyPct: i.apyPct == null ? "" : String(i.apyPct),
    firstPaymentDue: i.firstPaymentDue || "",
  };
}

function buildBody(f) {
  const body = {
    items: f.items.map((it) => ({ category: it.category, label: it.label.trim() || it.category, amount: Number(it.amount), timing: it.timing })),
    currency: f.currency.trim(),
    saved: f.saved === "" ? 0 : Number(f.saved),
    departure: f.departure,
  };
  if (f.destinationCurrency) body.destinationCurrency = f.destinationCurrency.trim();
  if (f.apyPct !== "") body.apyPct = Number(f.apyPct);
  if (f.firstPaymentDue) body.firstPaymentDue = f.firstPaymentDue;
  return body;
}
