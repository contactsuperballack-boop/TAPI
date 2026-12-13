// Travel Fund Planner: pure, deterministic calculators (no database, no network, no clock).
// The model proposes cost estimates; CODE does every total, contribution and interest figure, so the numbers
// can be tested and never depend on the model's arithmetic. Nothing here moves, locks or books money: it plans.
// Dates are 'YYYY-MM-DD' strings, handled in UTC. Money is rounded in whole minor units (cents).

class TravelFundError extends Error { constructor(msg) { super(msg); this.code = "BAD_INPUT"; } }
const bad = (m) => { throw new TravelFundError(m); };

const CATEGORIES = ["transport", "accommodation", "food", "activities", "other"];
const TIMINGS = ["upfront", "on_trip"];
const MAX_ITEMS = 60;
const MAX_AMOUNT = 1_000_000_000;
const FUNDED_BEFORE_DEPARTURE_DAYS = 14; // goal is 100% funded at least two weeks before departure
const FX_BUFFER_DEFAULT = 15, BUFFER_DEFAULT = 12, BUFFER_MIN = 10, BUFFER_MAX = 15;
const ILLUSTRATIVE_RANGE = { low: 4, high: 5 }; // % p.a., only for USD/EUR vaults and only when the user gave no rate
const MAX_APY = 30;

// ---------- dates (UTC) ----------
const DATE = /^\d{4}-\d{2}-\d{2}$/;
function parseDate(s, name) {
  if (typeof s !== "string" || !DATE.test(s)) bad(`${name} must be YYYY-MM-DD`);
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) bad(`${name} is not a real date`);
  return d;
}
const fmt = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => fmt(new Date(parseDate(s, "date").getTime() + n * 86_400_000));
const diffDays = (a, b) => Math.round((parseDate(a, "date") - parseDate(b, "date")) / 86_400_000); // a - b
function addMonths(s, n) {
  const d = parseDate(s, "date");
  const day = d.getUTCDate();
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(day, last));
  return fmt(t);
}

// ---------- money ----------
const cents = (n) => Math.round(Number(n) * 100);
const units = (c) => c / 100;
function money(v, name, { allowZero = true } = {}) {
  const n = typeof v === "number" ? v : NaN;
  if (!Number.isFinite(n) || n < 0 || n > MAX_AMOUNT || (!allowZero && n === 0)) bad(`${name} must be a number from ${allowZero ? "0" : "0.01"} to ${MAX_AMOUNT}`);
  return cents(n);
}
const ccy = (v, name) => { if (typeof v !== "string" || !/^[A-Z]{3}$/.test(v)) bad(`${name} must be a 3-letter currency code such as USD`); return v; };
const cleanLabel = (s) => String(s ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").slice(0, 200);

// ---------- 1. itemised budget ----------
function buildBudget({ items, currency, destinationCurrency, contingencyPct } = {}) {
  ccy(currency, "currency");
  if (destinationCurrency !== undefined) ccy(destinationCurrency, "destinationCurrency");
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS) bad(`items must list 1 to ${MAX_ITEMS} cost lines`);
  const fxDiffers = !!destinationCurrency && destinationCurrency !== currency;
  let pct = contingencyPct === undefined || contingencyPct === null ? (fxDiffers ? FX_BUFFER_DEFAULT : BUFFER_DEFAULT) : Number(contingencyPct);
  if (!Number.isFinite(pct)) bad("contingencyPct must be a number");
  pct = Math.min(BUFFER_MAX, Math.max(BUFFER_MIN, pct));

  let subC = 0, upC = 0, tripC = 0;
  const byCategory = Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
  const lines = items.map((it, i) => {
    if (!it || typeof it !== "object") bad(`items[${i}] must be an object`);
    if (!CATEGORIES.includes(it.category)) bad(`items[${i}].category must be one of ${CATEGORIES.join(", ")}`);
    if (!TIMINGS.includes(it.timing)) bad(`items[${i}].timing must be upfront or on_trip`);
    const c = money(it.amount, `items[${i}].amount`);
    subC += c;
    if (it.timing === "upfront") upC += c; else tripC += c;
    byCategory[it.category] += c;
    return { category: it.category, label: cleanLabel(it.label), amount: units(c), timing: it.timing };
  });
  const contC = Math.round((subC * pct) / 100);
  const notes = [];
  if (fxDiffers) notes.push(`Prices in ${destinationCurrency} will move against ${currency}, so a ${pct}% buffer covers exchange-rate changes and unexpected costs. Keep the savings goal in ${currency}.`);
  return {
    currency, items: lines, subtotal: units(subC), contingencyPct: pct, contingency: units(contC), total: units(subC + contC),
    upfront: units(upC), onTrip: units(tripC), onTripWithBuffer: units(tripC + contC),
    byCategory: Object.fromEntries(Object.entries(byCategory).map(([k, v]) => [k, units(v)])), notes,
    label: "estimate",
  };
}

// ---------- 2. reverse savings schedule ----------
function perPeriod(gapC, count) { return { count, amount: units(Math.ceil(gapC / count)) }; } // round UP so the goal is met
function savingsSchedule({ total, saved, today, departure } = {}) {
  const totalC = money(total, "total"), savedC = money(saved, "saved");
  parseDate(today, "today"); parseDate(departure, "departure");
  if (diffDays(departure, today) <= 0) bad("departure must be after today");
  const fundedBy = addDays(departure, -FUNDED_BEFORE_DEPARTURE_DAYS);
  const gapC = Math.max(0, totalC - savedC);
  const base = { total: units(totalC), saved: units(savedC), gap: units(gapC), fundedBy, label: "estimate" };
  if (gapC === 0) return { ...base, feasible: true, weekly: { count: 0, amount: 0 }, biweekly: { count: 0, amount: 0 }, monthly: { count: 0, amount: 0 } };
  const days = diffDays(fundedBy, today);
  if (days <= 0) return { ...base, feasible: false, reason: `The target date (${FUNDED_BEFORE_DEPARTURE_DAYS} days before departure) has passed or is today, so there is no time left to save in steps before departure. Consider a smaller trip, a later date, or a lump sum.` };
  let months = 0; while (addMonths(today, months + 1) <= fundedBy) months++;
  return {
    ...base, feasible: true,
    weekly: perPeriod(gapC, Math.max(1, Math.floor(days / 7))),
    biweekly: perPeriod(gapC, Math.max(1, Math.floor(days / 14))),
    monthly: perPeriod(gapC, Math.max(1, months)),
  };
}

// ---------- 3. two locked-savings buckets with staggered maturities ----------
function buildBuckets({ upfront, onTripPlusBuffer, departure, bucketAWeeksBefore = 8, bucketBDaysBefore = 10, firstPaymentDue } = {}) {
  const upC = money(upfront, "upfront"), tripC = money(onTripPlusBuffer, "onTripPlusBuffer");
  parseDate(departure, "departure");
  if (!Number.isInteger(bucketAWeeksBefore) || bucketAWeeksBefore < 6 || bucketAWeeksBefore > 12) bad("bucketAWeeksBefore must be between 6 and 12");
  if (!Number.isInteger(bucketBDaysBefore) || bucketBDaysBefore < 7 || bucketBDaysBefore > 14) bad("bucketBDaysBefore must be between 7 and 14");
  let aDate = addDays(departure, -7 * bucketAWeeksBefore);
  const notes = [];
  if (firstPaymentDue !== undefined) {
    parseDate(firstPaymentDue, "firstPaymentDue");
    const latest = addDays(firstPaymentDue, -2); // never lock money past the day it is needed
    if (latest < aDate) { aDate = latest; notes.push(`Bucket A was moved earlier so it matures before the first payment is due (${firstPaymentDue}).`); }
  }
  return {
    A: { purpose: "Early booking liquidity: flights, visas and deposits. Use a flexible or short-lock option.", amount: units(upC), maturesOn: aDate },
    B: { purpose: "Main trip vault: accommodation balances, on-trip spending and the contingency buffer.", amount: units(tripC), maturesOn: addDays(departure, -bucketBDaysBefore) },
    notes,
  };
}

// ---------- 4. yield projection (an estimate, never a promise) ----------
function interestFor(deposits, lockEnd, apy) {
  let c = 0;
  for (const d of deposits) {
    const days = diffDays(lockEnd, d.date);
    c += d.cents * (Math.pow(1 + apy / 100, days / 365) - 1); // APY is an effective annual rate
  }
  return Math.round(c) / 100;
}
function projectYield({ apyPct, currency, deposits, lockEnd, compareLumpSum = false } = {}) {
  ccy(currency, "currency");
  parseDate(lockEnd, "lockEnd");
  if (!Array.isArray(deposits) || deposits.length === 0 || deposits.length > 400) bad("deposits must list 1 to 400 deposits");
  const ds = deposits.map((d, i) => {
    if (!d || typeof d !== "object") bad(`deposits[${i}] must be an object`);
    parseDate(d.date, `deposits[${i}].date`);
    if (d.date > lockEnd) bad(`deposits[${i}].date must be on or before lockEnd`);
    return { date: d.date, cents: money(d.amount, `deposits[${i}].amount`) };
  });
  const totalC = ds.reduce((s, d) => s + d.cents, 0);
  const common = { currency, lockEnd, totalDeposited: units(totalC), note: "Gross interest before any tax or fees, assuming the rate stays fixed and nothing is withdrawn early." };
  const lump = (apy) => interestFor([{ date: ds.reduce((m, d) => (d.date < m ? d.date : m), ds[0].date), cents: totalC }], lockEnd, apy);

  if (apyPct === undefined || apyPct === null) {
    if (!["USD", "EUR"].includes(currency)) return { ...common, label: "needs_rate", needsRate: true, message: `Tell me the annual rate your savings app shows for ${currency}; I will not guess one.` };
    const r = (apy) => ({ apyPct: apy, interest: interestFor(ds, lockEnd, apy) });
    return { ...common, label: "illustrative_estimate", range: { low: r(ILLUSTRATIVE_RANGE.low), high: r(ILLUSTRATIVE_RANGE.high) }, message: `Illustrative only (${ILLUSTRATIVE_RANGE.low}% to ${ILLUSTRATIVE_RANGE.high}% p.a.). Replace with the real rate from your savings product.` };
  }
  const apy = Number(apyPct);
  if (!Number.isFinite(apy) || apy < 0 || apy > MAX_APY) bad(`apyPct must be between 0 and ${MAX_APY}`);
  const out = { ...common, label: "estimate", apyPct: apy, interest: interestFor(ds, lockEnd, apy) };
  if (compareLumpSum) out.lumpSumInterest = lump(apy);
  return out;
}

// ---------- 5. follow-up check-in ----------
function milestoneCheck({ startDate, startSaved, total, departure, today, actualSaved, bucketAMaturesOn } = {}) {
  parseDate(startDate, "startDate"); parseDate(today, "today"); parseDate(departure, "departure");
  const startC = money(startSaved, "startSaved"), totalC = money(total, "total"), actualC = money(actualSaved, "actualSaved");
  const fundedBy = addDays(departure, -FUNDED_BEFORE_DEPARTURE_DAYS);
  const span = Math.max(1, diffDays(fundedBy, startDate));
  const frac = Math.min(1, Math.max(0, diffDays(today, startDate) / span));
  const plannedC = Math.round(startC + Math.max(0, totalC - startC) * frac);
  const diffC = actualC - plannedC;
  const tol = Math.round(totalC * 0.01);
  const status = diffC > tol ? "ahead" : diffC < -tol ? "behind" : "on_track";
  const flags = [];
  if (bucketAMaturesOn) {
    parseDate(bucketAMaturesOn, "bucketAMaturesOn");
    const d = diffDays(bucketAMaturesOn, today);
    if (d >= 0 && d <= 30) flags.push(`Bucket A matures on ${bucketAMaturesOn} (${d} days): use it for flights, visas and deposits, and do not re-lock any funds needed within the next 30 days.`);
  }
  if (status === "behind") flags.push("Behind plan: the adjusted contribution below catches up by the target date.");
  const adjusted = diffDays(departure, today) > 0 ? savingsSchedule({ total: units(totalC), saved: units(actualC), today, departure }) : null;
  return { planned: units(plannedC), actual: units(actualC), difference: units(diffC), status, remainingGap: units(Math.max(0, totalC - actualC)), adjusted, flags, label: "estimate" };
}

// ---------- orchestrator used by the model tool ----------
function planTravelFund(input = {}, { today } = {}) {
  parseDate(today, "today");
  const budget = buildBudget(input);
  const schedule = savingsSchedule({ total: budget.total, saved: input.saved ?? 0, today, departure: input.departure });
  const buckets = buildBuckets({ upfront: budget.upfront, onTripPlusBuffer: budget.onTripWithBuffer, departure: input.departure, bucketAWeeksBefore: input.bucketAWeeksBefore, bucketBDaysBefore: input.bucketBDaysBefore, firstPaymentDue: input.firstPaymentDue });
  let yieldProjection = null;
  if (schedule.feasible) {
    const deposits = [];
    if (schedule.saved > 0) deposits.push({ date: today, amount: schedule.saved });
    let left = cents(schedule.gap);
    for (let k = 1; k <= schedule.monthly.count && left > 0; k++) {
      const c = Math.min(left, cents(schedule.monthly.amount));
      deposits.push({ date: addMonths(today, k), amount: units(c) });
      left -= c;
    }
    if (deposits.length) {
      yieldProjection = projectYield({ apyPct: input.apyPct, currency: budget.currency, deposits, lockEnd: buckets.B.maturesOn, compareLumpSum: input.apyPct != null });
      yieldProjection.assumption = "Assumes every deposit stays locked until Bucket B matures, so it is an upper estimate: Bucket A matures earlier and earns less.";
    }
  }
  return {
    budget, schedule, buckets, yield: yieldProjection,
    disclaimers: [
      "These are planning estimates, not financial advice and not a promise of returns.",
      "Verify the exact interest rate, early-withdrawal penalties and deposit insurance in the savings product you choose. No specific bank, fund or app is recommended here.",
      `Keep the savings target in ${budget.currency}, the currency you earn in. Never lock money past the date it is needed to book or travel.`,
    ],
  };
}

// ---------- saved plans (used by the trip routes) ----------
const INPUT_KEYS = ["items", "currency", "destinationCurrency", "contingencyPct", "saved", "departure", "apyPct", "firstPaymentDue", "bucketAWeeksBefore", "bucketBDaysBefore"];

/** Validates raw request input, runs the plan, and returns exactly what is stored. Throws TravelFundError on bad input. */
function toPlanRecord(raw, today) {
  if (!raw || typeof raw !== "object") bad("a plan body is required");
  const input = { ...raw, saved: raw.saved === undefined ? 0 : raw.saved };
  const plan = planTravelFund(input, { today });
  const inputs = { items: plan.budget.items, currency: plan.budget.currency, contingencyPct: plan.budget.contingencyPct, saved: plan.schedule.saved, departure: input.departure };
  for (const k of ["destinationCurrency", "apyPct", "firstPaymentDue", "bucketAWeeksBefore", "bucketBDaysBefore"]) if (input[k] !== undefined && input[k] !== null) inputs[k] = input[k];
  return { inputs, plan, startDate: today, startSaved: plan.schedule.saved, total: plan.budget.total, currency: plan.budget.currency, departure: input.departure, bucketAMaturesOn: plan.buckets.A.maturesOn };
}

/** Compares the traveller's real balance with the stored plan. `stored` is the row from the repository. */
function checkInRecord(stored, actualSaved, today) {
  if (!stored) bad("no saved plan for this trip");
  return milestoneCheck({ startDate: stored.start_date, startSaved: stored.start_saved, total: stored.total, departure: stored.departure, today, actualSaved, bucketAMaturesOn: stored.bucket_a_matures_on || undefined });
}

module.exports = { INPUT_KEYS, toPlanRecord, checkInRecord, TravelFundError, buildBudget, savingsSchedule, buildBuckets, projectYield, milestoneCheck, planTravelFund, CATEGORIES, TIMINGS, addDays, addMonths, diffDays };
