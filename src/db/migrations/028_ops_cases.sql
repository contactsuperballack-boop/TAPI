-- Operations queue: every unresolved booking or payment gets an owner, a deadline and a next action.
--
-- A case is opened automatically (from the outbox) when a booking needs a human decision or a settlement escalates,
-- is claimed by exactly one staff member, and is resolved with a recorded reason. Cases close themselves when the
-- system resolves the underlying booking (e.g. the poller confirms it). One OPEN case per subject (dedupe_key).
CREATE TABLE ops_cases (
  id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id             UUID NOT NULL REFERENCES agencies(id),
  kind                  TEXT NOT NULL CHECK (kind IN ('booking_unresolved', 'payment_attention', 'authorization_expiring')),
  status                TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'claimed', 'resolved')),
  priority              TEXT NOT NULL CHECK (priority IN ('urgent', 'high', 'normal')),
  title                 TEXT NOT NULL,
  detail                JSONB NOT NULL DEFAULT '{}'::jsonb,
  booking_id            UUID REFERENCES bookings(id),
  payment_id            UUID REFERENCES payments(id),
  order_id              UUID,
  dedupe_key            TEXT NOT NULL,
  owner_key             TEXT,              -- user id, or the actor string for API-key/service principals
  owner_name            TEXT,
  claimed_at            TIMESTAMPTZ,
  due_at                TIMESTAMPTZ NOT NULL,
  resolution            TEXT,
  resolution_note       TEXT,
  resolution_reference  TEXT,
  resolved_by           TEXT,
  resolved_at           TIMESTAMPTZ,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status <> 'claimed' OR owner_key IS NOT NULL),
  CHECK (status <> 'resolved' OR (resolution IS NOT NULL AND resolved_at IS NOT NULL))
);
-- At most one live case per subject; once resolved, a new problem on the same subject opens a fresh case.
CREATE UNIQUE INDEX uniq_live_ops_case ON ops_cases(dedupe_key) WHERE status IN ('open', 'claimed');
CREATE INDEX idx_ops_cases_queue ON ops_cases(agency_id, status, due_at);
CREATE INDEX idx_ops_cases_booking ON ops_cases(booking_id) WHERE booking_id IS NOT NULL;

CREATE TABLE ops_case_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id     UUID NOT NULL REFERENCES ops_cases(id),
  agency_id   UUID NOT NULL,
  actor       TEXT NOT NULL,
  action      TEXT NOT NULL,              -- opened | claimed | released | noted | resolved | auto_resolved
  detail      JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_ops_case_events_case ON ops_case_events(case_id, created_at);
