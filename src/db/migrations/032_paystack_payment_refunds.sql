-- Sprint 4 Paystack integration: durable refund references are required because
-- Paystack processes refunds asynchronously and retries must reuse one unique reference.
CREATE TABLE payment_refund_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID NOT NULL REFERENCES agencies(id),
  order_id UUID NOT NULL REFERENCES orders(id),
  payment_id UUID NOT NULL REFERENCES payments(id),
  provider TEXT NOT NULL,
  provider_refund_reference TEXT NOT NULL UNIQUE,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL CHECK (currency = 'NGN'),
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','processing','processed','failed','reconciliation_required')),
  provider_event_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (agency_id, idempotency_key)
);
CREATE INDEX idx_payment_refunds_payment ON payment_refund_requests(payment_id, created_at DESC);
CREATE INDEX idx_payment_refunds_order ON payment_refund_requests(order_id, status);
