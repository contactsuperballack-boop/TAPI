-- Persist whether a payment state was verified by the provider API or by a signed webhook.
-- webhook_verified_at remains for backward compatibility; provider_verified_at is the general proof timestamp.
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS provider_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS provider_verification_source TEXT;

ALTER TABLE payments
  DROP CONSTRAINT IF EXISTS payments_provider_verification_source_check;
ALTER TABLE payments
  ADD CONSTRAINT payments_provider_verification_source_check
  CHECK (provider_verification_source IS NULL OR provider_verification_source IN ('webhook','verify_api','initialization_expired','manual'));

CREATE INDEX IF NOT EXISTS idx_prepayment_recovery_due
  ON prepayment_checkouts(payment_due_at, updated_at)
  WHERE status IN ('initializing','pending');
