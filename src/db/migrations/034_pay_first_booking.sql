-- Sprint 6: customer prepayment before suppliers that charge TAPI immediately.
-- Migration 033 is the multi-supplier discovery migration and is intentionally preserved.

ALTER TABLE agent_trip_approvals
  DROP CONSTRAINT IF EXISTS agent_trip_approvals_status_check;
ALTER TABLE agent_trip_approvals
  ADD CONSTRAINT agent_trip_approvals_status_check
  CHECK (status IN ('active','payment_pending','paid','consumed','expired','revoked','unpaid_expired'));
ALTER TABLE agent_trip_approvals
  ADD COLUMN IF NOT EXISTS payment_due_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS payment_id UUID REFERENCES payments(id);

ALTER TABLE agent_trip_items
  DROP CONSTRAINT IF EXISTS agent_trip_items_status_check;
ALTER TABLE agent_trip_items
  ADD CONSTRAINT agent_trip_items_status_check
  CHECK (status IN ('proposed','selected','approved','awaiting_payment','booking','confirmed','action_required',
    'failed','reconciliation_required','cancelled'));

ALTER TABLE bookings
  ADD COLUMN IF NOT EXISTS requires_prepayment BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS prepaid_payment_id UUID REFERENCES payments(id),
  ADD COLUMN IF NOT EXISTS awaiting_payment_until TIMESTAMPTZ;

-- One durable checkout envelope per approval. Checkout initialization is external and may fail after
-- the DB commit; this row lets the same idempotent request recover without creating a second order/payment.
CREATE TABLE IF NOT EXISTS prepayment_checkouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID NOT NULL REFERENCES agencies(id),
  trip_id UUID NOT NULL REFERENCES agent_trips(id),
  trip_item_id UUID NOT NULL REFERENCES agent_trip_items(id),
  approval_id UUID NOT NULL REFERENCES agent_trip_approvals(id),
  booking_id UUID NOT NULL UNIQUE REFERENCES bookings(id),
  order_id UUID NOT NULL UNIQUE REFERENCES orders(id),
  payment_id UUID NOT NULL UNIQUE REFERENCES payments(id),
  idempotency_key TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency = 'NGN'),
  status TEXT NOT NULL CHECK (status IN ('initializing','pending','captured','booking_submitted','confirmed','ticketing_pending','refund_pending','refunded','failed','reconciliation_required','expired')),
  payment_due_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (agency_id, idempotency_key),
  UNIQUE (agency_id, approval_id)
);
CREATE INDEX IF NOT EXISTS idx_prepayment_checkouts_due
  ON prepayment_checkouts(payment_due_at) WHERE status IN ('initializing','pending');
CREATE INDEX IF NOT EXISTS idx_prepayment_checkouts_payment
  ON prepayment_checkouts(payment_id, status);
