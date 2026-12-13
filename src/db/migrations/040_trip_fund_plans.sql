-- Travel Fund Planner: one saved savings plan per trip (budget, schedule, two locked-savings buckets, interest estimate).
-- This table stores a PLAN only. It holds no balances at any bank or app, moves no money and is never read by the booking path.
CREATE TABLE IF NOT EXISTS agent_trip_fund_plans (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id           UUID NOT NULL REFERENCES agencies(id),
  trip_id             UUID NOT NULL REFERENCES agent_trips(id) ON DELETE CASCADE,
  inputs              JSONB NOT NULL,                       -- validated, normalised inputs the plan was built from
  plan                JSONB NOT NULL,                       -- computed result (budget, schedule, buckets, yield, disclaimers)
  start_date          DATE NOT NULL,                        -- baseline for the check-in comparison
  start_saved         NUMERIC(14,2) NOT NULL CHECK (start_saved >= 0),
  total               NUMERIC(14,2) NOT NULL CHECK (total >= 0),
  currency            TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  departure           DATE NOT NULL,
  bucket_a_matures_on DATE,
  last_check          JSONB,                                -- most recent check-in result
  last_checked_at     TIMESTAMPTZ,
  created_by_user_id  UUID,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (trip_id)
);
CREATE INDEX IF NOT EXISTS idx_agent_trip_fund_plans_agency ON agent_trip_fund_plans(agency_id, departure);

-- Same tenant isolation as every other agency table (see 039).
ALTER TABLE agent_trip_fund_plans ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON agent_trip_fund_plans;
CREATE POLICY tenant_isolation ON agent_trip_fund_plans
  USING (agency_id = NULLIF(current_setting('app.agency_id', true), '')::uuid)
  WITH CHECK (agency_id = NULLIF(current_setting('app.agency_id', true), '')::uuid);
