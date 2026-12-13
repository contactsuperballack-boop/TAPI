// Saved Travel Fund plan for one trip: GET read, POST save (replace), POST /check-in compare with the real balance.
// Mounted at /v1/trips/:tripId/fund-plan behind the same authenticate + limiter + audit chain as the other trip routes.
// A plan is arithmetic and advice text only: nothing here talks to a bank, a supplier or a payment provider, and nothing
// in the booking path reads it. Travellers reach these paths through the existing /v1/trips allowance (GET, POST).
const express = require("express");
const { rejectUnknown } = require("../middleware/bodyGuard");
const { Errors, ApiError } = require("../domain/errors");
const { Trips } = require("../repositories/trips");
const { TripFundPlans } = require("../repositories/tripFundPlans");
const { canAccessTrip } = require("../domain/access");
const { INPUT_KEYS, toPlanRecord, checkInRecord, TravelFundError } = require("../domain/travelFund");

const router = express.Router({ mergeParams: true });
const bad = (detail) => new ApiError("VALIDATION_ERROR", 400, "Invalid request", detail);
const todayUtc = () => new Date().toISOString().slice(0, 10);

async function loadTrip(req) { // 404, not 403, so trip ids cannot be probed
  const trip = await Trips.get(req.params.tripId, req.tenant.agencyId);
  if (!trip || !canAccessTrip(req.principal, trip)) throw Errors.NotFound("Trip");
  return trip;
}
const rethrow = (e) => { throw e instanceof TravelFundError ? bad(e.message) : e; };

function publicPlan(row) {
  if (!row) return null;
  return {
    tripId: row.trip_id, plan: row.plan, inputs: row.inputs, startDate: row.start_date, startSaved: row.start_saved, total: row.total, currency: row.currency,
    departure: row.departure, bucketAMaturesOn: row.bucket_a_matures_on, lastCheck: row.last_check, lastCheckedAt: row.last_checked_at, updatedAt: row.updated_at,
  };
}

router.get("/", async (req, res, next) => {
  try {
    res.set("Cache-Control", "private, no-store");
    const trip = await loadTrip(req);
    res.json({ plan: publicPlan(await TripFundPlans.get(trip.id, req.tenant.agencyId)) });
  } catch (err) { next(err); }
});

router.post("/", rejectUnknown(INPUT_KEYS), async (req, res, next) => {
  try {
    const trip = await loadTrip(req);
    let record; try { record = toPlanRecord(req.body, todayUtc()); } catch (e) { rethrow(e); }
    const row = await TripFundPlans.upsert({ agencyId: req.tenant.agencyId, tripId: trip.id, userId: req.principal.userId, record });
    if (!row) throw Errors.NotFound("Trip");
    await Trips.event(req.tenant.agencyId, trip.id, "fund_plan_saved", { currency: record.currency, by: req.principal.actor });
    res.set("Cache-Control", "private, no-store").json({ plan: publicPlan(row) });
  } catch (err) { next(err); }
});

router.post("/check-in", rejectUnknown(["actualSaved"]), async (req, res, next) => {
  try {
    const trip = await loadTrip(req);
    const stored = await TripFundPlans.get(trip.id, req.tenant.agencyId);
    if (!stored) throw Errors.NotFound("Savings plan");
    const actual = req.body && req.body.actualSaved;
    if (typeof actual !== "number") throw bad("actualSaved must be a number");
    let check; try { check = checkInRecord(stored, actual, todayUtc()); } catch (e) { rethrow(e); }
    const row = await TripFundPlans.saveCheck(trip.id, req.tenant.agencyId, { ...check, checkedOn: todayUtc() });
    res.set("Cache-Control", "private, no-store").json({ plan: publicPlan(row), check });
  } catch (err) { next(err); }
});

module.exports = router;
