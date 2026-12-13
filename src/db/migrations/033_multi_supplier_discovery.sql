-- Multi-supplier flight discovery. Each supplier retains its own existing
-- searches/offers rows; this group is only the orchestration envelope.
CREATE TABLE flight_search_groups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  criteria JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing','completed','failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_flight_search_groups_agency ON flight_search_groups(agency_id, created_at DESC);

CREATE TABLE flight_search_group_suppliers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id UUID NOT NULL REFERENCES flight_search_groups(id) ON DELETE CASCADE,
  supplier_code TEXT NOT NULL,
  search_id UUID REFERENCES searches(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('processing','completed','failed')),
  error_code TEXT,
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  UNIQUE (group_id, supplier_code)
);
CREATE INDEX idx_flight_search_group_suppliers_group ON flight_search_group_suppliers(group_id);
