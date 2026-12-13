-- Durable, encrypted Duffel event inbox. Events are delivered at least once and
-- not necessarily in order; processing is asynchronous and deduplicated by event id.
CREATE TABLE duffel_webhook_inbox (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  live_mode BOOLEAN NOT NULL DEFAULT FALSE,
  supplier_order_id TEXT,
  event_fingerprint TEXT NOT NULL,
  encrypted_payload TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processing_started_at TIMESTAMPTZ,
  processed_at TIMESTAMPTZ,
  dead_at TIMESTAMPTZ,
  last_error TEXT,
  outcome TEXT
);
CREATE INDEX idx_duffel_webhook_pending ON duffel_webhook_inbox(available_at,received_at)
  WHERE processed_at IS NULL AND dead_at IS NULL;
CREATE INDEX idx_duffel_webhook_order ON duffel_webhook_inbox(supplier_order_id,received_at DESC);


-- Persist the two-step cancellation quote so the operator confirms the exact
-- refund amount/currency/recipient they reviewed, not a later replacement quote.
CREATE TABLE duffel_cancellation_quotes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id UUID NOT NULL REFERENCES bookings(id),
  agency_id UUID NOT NULL REFERENCES agencies(id),
  supplier_cancellation_id TEXT NOT NULL UNIQUE,
  refund_amount NUMERIC(12,2),
  refund_currency TEXT,
  refund_to TEXT,
  expires_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirming','confirmed','expired','superseded','failed','reconciliation_required')),
  created_by TEXT,
  confirmed_by TEXT,
  supplier_response JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at TIMESTAMPTZ
);
CREATE INDEX idx_duffel_cancellation_booking ON duffel_cancellation_quotes(booking_id,created_at DESC);
