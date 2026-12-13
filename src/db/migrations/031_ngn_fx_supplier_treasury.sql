-- Sprint 4: bind exact FX prices to customer approvals and add an auditable
-- supplier-side ledger / Duffel float register. No PSP is selected here.

ALTER TABLE fx_quotes
  ADD COLUMN base_amount_minor BIGINT,
  ADD COLUMN quote_amount_minor BIGINT,
  ADD COLUMN supplier_offer_id TEXT,
  ADD COLUMN markup_bps INTEGER NOT NULL DEFAULT 0 CHECK (markup_bps BETWEEN 0 AND 10000),
  ADD COLUMN service_fee_minor BIGINT NOT NULL DEFAULT 0 CHECK (service_fee_minor >= 0),
  ADD CONSTRAINT fx_quote_amounts_nonnegative CHECK (
    (base_amount_minor IS NULL OR base_amount_minor >= 0) AND
    (quote_amount_minor IS NULL OR quote_amount_minor >= 0)
  );

ALTER TABLE agent_trip_approvals
  ADD COLUMN fx_quote_id UUID REFERENCES fx_quotes(id),
  ADD COLUMN approved_customer_total_minor BIGINT,
  ADD COLUMN approved_customer_currency TEXT,
  ADD COLUMN approved_markup_bps INTEGER NOT NULL DEFAULT 0 CHECK (approved_markup_bps BETWEEN 0 AND 10000),
  ADD COLUMN approved_service_fee_minor BIGINT NOT NULL DEFAULT 0 CHECK (approved_service_fee_minor >= 0),
  ADD CONSTRAINT approval_customer_total_nonnegative CHECK
    (approved_customer_total_minor IS NULL OR approved_customer_total_minor >= 0);

-- Supplier-side entries are separate from customer payment entries because
-- a supplier charge may happen before/without a customer PSP payment record.
CREATE TABLE supplier_ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID NOT NULL REFERENCES agencies(id),
  booking_id UUID REFERENCES bookings(id),
  order_id UUID REFERENCES orders(id),
  supplier_code TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('supplier_charge','supplier_refund','supplier_fee','fx_adjustment')),
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 0),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  idempotency_key TEXT NOT NULL UNIQUE,
  supplier_reference TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_supplier_ledger_booking ON supplier_ledger_entries(booking_id);
CREATE INDEX idx_supplier_ledger_agency ON supplier_ledger_entries(agency_id, created_at DESC);

CREATE FUNCTION supplier_ledger_entries_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'supplier_ledger_entries is append-only (% rejected)', TG_OP;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER supplier_ledger_entries_no_update BEFORE UPDATE OR DELETE ON supplier_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION supplier_ledger_entries_immutable();

-- A register of movements against the supplier's prefunded balance. This is
-- an internal operational register, NOT a live Duffel balance API mirror.
CREATE TABLE supplier_float_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID NOT NULL REFERENCES agencies(id),
  supplier_code TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('top_up','charge','refund','adjustment')),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  direction SMALLINT NOT NULL DEFAULT 1 CHECK (direction IN (-1,1)),
  currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  idempotency_key TEXT NOT NULL UNIQUE,
  booking_id UUID REFERENCES bookings(id),
  external_reference TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  recorded_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_supplier_float_balance ON supplier_float_movements(agency_id, supplier_code, currency, created_at);

CREATE FUNCTION supplier_float_movements_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'supplier_float_movements is append-only (% rejected)', TG_OP;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER supplier_float_movements_no_update BEFORE UPDATE OR DELETE ON supplier_float_movements
  FOR EACH ROW EXECUTE FUNCTION supplier_float_movements_immutable();
