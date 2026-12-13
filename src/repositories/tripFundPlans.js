const db = require("../db");

const COLS = `id, trip_id, inputs, plan, start_date::text AS start_date, start_saved::float8 AS start_saved, total::float8 AS total,
  currency, departure::text AS departure, bucket_a_matures_on::text AS bucket_a_matures_on, last_check, last_checked_at, created_at, updated_at`;

// Every query is scoped by agency_id (and by RLS when enforced). One plan per trip; saving again replaces it and clears the last check-in.
const TripFundPlans = {
  async get(tripId, agencyId) {
    const { rows } = await db.query(`SELECT ${COLS} FROM agent_trip_fund_plans WHERE trip_id=$1 AND agency_id=$2`, [tripId, agencyId]);
    return rows[0] || null;
  },
  async upsert({ agencyId, tripId, userId, record }) {
    const { rows } = await db.query(
      `INSERT INTO agent_trip_fund_plans (agency_id, trip_id, inputs, plan, start_date, start_saved, total, currency, departure, bucket_a_matures_on, created_by_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (trip_id) DO UPDATE SET inputs=EXCLUDED.inputs, plan=EXCLUDED.plan, start_date=EXCLUDED.start_date, start_saved=EXCLUDED.start_saved,
         total=EXCLUDED.total, currency=EXCLUDED.currency, departure=EXCLUDED.departure, bucket_a_matures_on=EXCLUDED.bucket_a_matures_on,
         last_check=NULL, last_checked_at=NULL, updated_at=now()
       WHERE agent_trip_fund_plans.agency_id = EXCLUDED.agency_id
       RETURNING ${COLS}`,
      [agencyId, tripId, JSON.stringify(record.inputs), JSON.stringify(record.plan), record.startDate, record.startSaved, record.total, record.currency, record.departure, record.bucketAMaturesOn, userId || null]
    );
    return rows[0] || null;
  },
  async saveCheck(tripId, agencyId, check) {
    const { rows } = await db.query(
      `UPDATE agent_trip_fund_plans SET last_check=$3, last_checked_at=now(), updated_at=now() WHERE trip_id=$1 AND agency_id=$2 RETURNING ${COLS}`,
      [tripId, agencyId, JSON.stringify(check)]
    );
    return rows[0] || null;
  },
};

module.exports = { TripFundPlans };
