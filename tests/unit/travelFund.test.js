// Travel Fund Planner: deterministic calculators + the model tool. node:test, no DB, no network.
const test = require("node:test");
const assert = require("node:assert/strict");
const F = require("../../src/domain/travelFund");
const { TOOL_SPECS, toolNames, createToolHandlers } = require("../../src/agent/tools");
const { SYSTEM_PROMPT } = require("../../src/agent/agentLoop");

const ITEMS = [
  { category: "transport", label: "Return flights", amount: 600, timing: "upfront" },
  { category: "accommodation", label: "Hotel 7 nights", amount: 700, timing: "upfront" },
  { category: "food", label: "Meals", amount: 300, timing: "on_trip" },
  { category: "activities", label: "Tours and transit", amount: 200, timing: "on_trip" },
];

test("budget: subtotal, 12% default contingency, upfront vs on-trip split; total is the sum of its parts", () => {
  const b = F.buildBudget({ items: ITEMS, currency: "USD" });
  assert.equal(b.subtotal, 1800);
  assert.equal(b.contingencyPct, 12);
  assert.equal(b.contingency, 216);
  assert.equal(b.total, 2016);
  assert.equal(b.upfront, 1300);
  assert.equal(b.onTrip, 500);
  assert.equal(b.upfront + b.onTrip + b.contingency, b.total);
  assert.equal(b.byCategory.transport, 600);
});

test("budget: contingency is clamped to 10-15%; a different destination currency defaults to 15% and adds an FX note", () => {
  assert.equal(F.buildBudget({ items: ITEMS, currency: "USD", contingencyPct: 2 }).contingencyPct, 10);
  assert.equal(F.buildBudget({ items: ITEMS, currency: "USD", contingencyPct: 40 }).contingencyPct, 15);
  const fx = F.buildBudget({ items: ITEMS, currency: "NGN", destinationCurrency: "JPY" });
  assert.equal(fx.contingencyPct, 15);
  assert.match(fx.notes.join(" "), /exchange-rate/i);
  assert.equal(F.buildBudget({ items: ITEMS, currency: "USD", destinationCurrency: "USD" }).notes.length, 0);
});

test("budget: refuses empty, negative, non-numeric and unknown-timing input", () => {
  assert.throws(() => F.buildBudget({ items: [], currency: "USD" }), /items/);
  assert.throws(() => F.buildBudget({ items: [{ category: "food", label: "x", amount: -5, timing: "on_trip" }], currency: "USD" }), /amount/);
  assert.throws(() => F.buildBudget({ items: [{ category: "food", label: "x", amount: "lots", timing: "on_trip" }], currency: "USD" }), /amount/);
  assert.throws(() => F.buildBudget({ items: [{ category: "food", label: "x", amount: 5, timing: "later" }], currency: "USD" }), /timing/);
  assert.throws(() => F.buildBudget({ items: ITEMS, currency: "dollars" }), /currency/);
});

test("schedule: target is 14 days before departure; weekly and monthly contributions round UP so the goal is met", () => {
  const s = F.savingsSchedule({ total: 2016, saved: 600, today: "2026-12-12", departure: "2027-10-16" });
  assert.equal(s.feasible, true);
  assert.equal(s.fundedBy, "2027-10-02");
  assert.equal(s.gap, 1416);
  assert.equal(s.weekly.count, 42);
  assert.equal(s.weekly.amount, 33.72);
  assert.ok(s.weekly.amount * s.weekly.count >= s.gap);
  assert.equal(s.monthly.count, 9);
  assert.equal(s.monthly.amount, 157.34);
  assert.ok(s.monthly.amount * s.monthly.count >= s.gap);
});

test("schedule: already funded needs nothing; a past or too-close target is reported infeasible, never divided by zero", () => {
  assert.equal(F.savingsSchedule({ total: 500, saved: 900, today: "2026-12-12", departure: "2027-10-16" }).gap, 0);
  const late = F.savingsSchedule({ total: 2016, saved: 0, today: "2027-10-10", departure: "2027-10-16" });
  assert.equal(late.feasible, false);
  assert.match(late.reason, /before|time/i);
  assert.throws(() => F.savingsSchedule({ total: 100, saved: 0, today: "2026-12-12", departure: "2026-12-01" }), /departure/);
  assert.throws(() => F.savingsSchedule({ total: 100, saved: 0, today: "12/12/2026", departure: "2027-10-16" }), /YYYY-MM-DD/);
});

test("buckets: A matures 6-12 weeks before departure, B 7-14 days before; A never matures after the date its money is needed", () => {
  const b = F.buildBuckets({ upfront: 1300, onTripPlusBuffer: 716, departure: "2027-10-16" });
  assert.equal(b.A.amount, 1300);
  assert.equal(b.A.maturesOn, "2027-08-21"); // 8 weeks before
  assert.equal(b.B.amount, 716);
  assert.equal(b.B.maturesOn, "2027-10-06"); // 10 days before
  const early = F.buildBuckets({ upfront: 1300, onTripPlusBuffer: 716, departure: "2027-10-16", firstPaymentDue: "2027-07-01" });
  assert.equal(early.A.maturesOn, "2027-06-29"); // two days before the first payment is due
  assert.ok(early.A.maturesOn < "2027-07-01");
  assert.throws(() => F.buildBuckets({ upfront: 1, onTripPlusBuffer: 1, departure: "2027-10-16", bucketAWeeksBefore: 3 }), /6 and 12/);
  assert.throws(() => F.buildBuckets({ upfront: 1, onTripPlusBuffer: 1, departure: "2027-10-16", bucketBDaysBefore: 3 }), /7 and 14/);
});

test("yield: one 12-month deposit at 4.5% APY earns exactly 4.5%; a half year earns about half", () => {
  const y = F.projectYield({ apyPct: 4.5, currency: "USD", deposits: [{ date: "2026-12-12", amount: 1000 }], lockEnd: "2027-12-12" });
  assert.equal(y.interest, 45);
  assert.equal(y.label, "estimate");
  const h = F.projectYield({ apyPct: 4.5, currency: "USD", deposits: [{ date: "2026-12-12", amount: 1000 }], lockEnd: "2027-06-12" });
  assert.ok(h.interest > 22 && h.interest < 22.6);
});

test("yield: staggered deposits earn less than the same total locked up front, and the result shows both", () => {
  const deposits = [0, 1, 2, 3].map((m) => ({ date: `2027-0${m + 1}-01`, amount: 250 }));
  const y = F.projectYield({ apyPct: 5, currency: "USD", deposits, lockEnd: "2027-10-02", compareLumpSum: true });
  assert.ok(y.interest > 0);
  assert.ok(y.lumpSumInterest > y.interest);
  assert.equal(y.totalDeposited, 1000);
});

test("yield: with no rate, USD/EUR get a clearly labelled 4-5% range; other currencies are NOT given an invented rate", () => {
  const u = F.projectYield({ currency: "USD", deposits: [{ date: "2026-12-12", amount: 1000 }], lockEnd: "2027-12-12" });
  assert.equal(u.label, "illustrative_estimate");
  assert.equal(u.range.low.interest, 40);
  assert.equal(u.range.high.interest, 50);
  const n = F.projectYield({ currency: "NGN", deposits: [{ date: "2026-12-12", amount: 1000 }], lockEnd: "2027-12-12" });
  assert.equal(n.needsRate, true);
  assert.equal(n.interest, undefined);
  assert.equal(n.range, undefined);
});

test("yield: rejects absurd rates, deposits after the lock ends and negative amounts", () => {
  assert.throws(() => F.projectYield({ apyPct: 150, currency: "USD", deposits: [{ date: "2026-12-12", amount: 1 }], lockEnd: "2027-12-12" }), /apy/i);
  assert.throws(() => F.projectYield({ apyPct: 4, currency: "USD", deposits: [{ date: "2028-01-01", amount: 1 }], lockEnd: "2027-12-12" }), /lock/i);
  assert.throws(() => F.projectYield({ apyPct: 4, currency: "USD", deposits: [{ date: "2026-12-12", amount: -1 }], lockEnd: "2027-12-12" }), /amount/);
});

test("milestone: behind plan recalculates the weekly amount from today's balance", () => {
  const m = F.milestoneCheck({ startDate: "2026-12-12", startSaved: 600, total: 2016, departure: "2027-10-16", today: "2027-05-08", actualSaved: 1000 });
  assert.equal(m.planned, 1308);
  assert.equal(m.status, "behind");
  assert.equal(m.difference, -308);
  assert.equal(m.remainingGap, 1016);
  assert.equal(m.adjusted.weekly.count, 21);
  assert.equal(m.adjusted.weekly.amount, 48.39);
});

test("milestone: ahead, on track, and funds due within 30 days are flagged and must not be re-locked", () => {
  const ahead = F.milestoneCheck({ startDate: "2026-12-12", startSaved: 600, total: 2016, departure: "2027-10-16", today: "2027-05-08", actualSaved: 1500 });
  assert.equal(ahead.status, "ahead");
  const on = F.milestoneCheck({ startDate: "2026-12-12", startSaved: 600, total: 2016, departure: "2027-10-16", today: "2027-05-08", actualSaved: 1300 });
  assert.equal(on.status, "on_track");
  const soon = F.milestoneCheck({ startDate: "2026-12-12", startSaved: 600, total: 2016, departure: "2027-10-16", today: "2027-08-01", actualSaved: 1800, bucketAMaturesOn: "2027-08-21" });
  assert.ok(soon.flags.some((f) => /do not re-lock|not re-lock/i.test(f)));
  assert.ok(soon.flags.some((f) => /2027-08-21/.test(f)));
});

test("planTravelFund ties it together and always carries the safety notes (no product endorsement, verify terms)", () => {
  const p = F.planTravelFund({ items: ITEMS, currency: "USD", saved: 600, departure: "2027-10-16", apyPct: 4.5 }, { today: "2026-12-12" });
  assert.equal(p.budget.total, 2016);
  assert.equal(p.schedule.weekly.amount, 33.72);
  assert.equal(p.buckets.A.amount, 1300);
  assert.equal(p.buckets.B.amount, 716);
  assert.ok(p.yield.interest > 0);
  assert.match(p.disclaimers.join(" "), /verify/i);
  assert.match(p.disclaimers.join(" "), /not financial advice|no specific/i);
  assert.ok(!/(bank|app)\s+(called|named)\s/i.test(JSON.stringify(p)));
});

test("model tool: exists, is read-only (no money verb in its name), validates input, and returns the plan", async () => {
  assert.ok(toolNames().includes("plan_travel_fund"));
  for (const n of toolNames()) assert.doesNotMatch(n, /book|approve|pay|cancel|refund|authorize|charge/i, n);
  const spec = TOOL_SPECS.find((t) => t.name === "plan_travel_fund");
  assert.ok(spec.inputSchema.required.includes("items"));
  const h = createToolHandlers({ agencyId: "a", tripId: "t" }, { now: () => new Date("2026-12-12T09:00:00Z") });
  const out = await h.plan_travel_fund({ items: ITEMS, currency: "USD", saved: 600, departure: "2027-10-16" });
  assert.equal(out.budget.total, 2016);
  await assert.rejects(h.plan_travel_fund({ items: [], currency: "USD", saved: 0, departure: "2027-10-16" }), (e) => e.code === "BAD_TOOL_ARGS");
});

test("model tool: untrusted labels are clamped and stripped of control characters", async () => {
  const h = createToolHandlers({ agencyId: "a", tripId: "t" }, { now: () => new Date("2026-12-12T09:00:00Z") });
  const evil = [{ category: "food", label: "x\u0000" + "A".repeat(500), amount: 10, timing: "on_trip" }];
  const out = await h.plan_travel_fund({ items: evil, currency: "USD", saved: 0, departure: "2027-10-16" });
  assert.ok(out.budget.items[0].label.length <= 200);
  assert.ok(!out.budget.items[0].label.includes("\u0000"));
});

test("system prompt tells the model to use the tool for numbers and not to endorse financial products", () => {
  assert.match(SYSTEM_PROMPT, /plan_travel_fund/);
  assert.match(SYSTEM_PROMPT, /never (do|work out|calculate)/i);
  assert.match(SYSTEM_PROMPT, /endorse|recommend a specific/i);
});

const { toPlanRecord, checkInRecord, TravelFundError } = F;
const planBody = { items: [{ category: "transport", label: "Flights", amount: 1200, timing: "upfront" }], currency: "USD", saved: 300, departure: "2027-10-16" };
test("toPlanRecord stores the computed totals and the bucket A date, not the raw request", () => {
  const rec = toPlanRecord(planBody, "2026-12-13");
  assert.equal(rec.total, 1344);
  assert.equal(rec.startSaved, 300);
  assert.equal(rec.bucketAMaturesOn, "2027-08-21");
  assert.equal(rec.departure, "2027-10-16");
  assert.equal(rec.inputs.saved, 300);
});
test("toPlanRecord rejects unknown input values", () => {
  assert.throws(() => toPlanRecord({ ...planBody, currency: "usd" }, "2026-12-13"), TravelFundError);
});
test("checkInRecord reports behind when the balance is well below the planned path", () => {
  const stored = toPlanRecord(planBody, "2026-12-13");
  const row = { start_date: stored.startDate, start_saved: stored.startSaved, total: stored.total, departure: stored.departure, bucket_a_matures_on: stored.bucketAMaturesOn };
  const check = checkInRecord(row, 300, "2027-06-13");
  assert.equal(check.status, "behind");
  assert.ok(check.remainingGap > 0);
});
test("checkInRecord without a stored plan fails clearly", () => {
  assert.throws(() => checkInRecord(null, 10, "2026-12-13"), TravelFundError);
});
