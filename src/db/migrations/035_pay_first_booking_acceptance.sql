-- Sprint 6 executor hardening: ticketing-pending is a valid Agent trip-item state.
-- Migration 034 replaced the original status check but omitted this state even though
-- the booking state machine and trip-state mapper already use it.
ALTER TABLE agent_trip_items
  DROP CONSTRAINT IF EXISTS agent_trip_items_status_check;
ALTER TABLE agent_trip_items
  ADD CONSTRAINT agent_trip_items_status_check
  CHECK (status IN ('proposed','selected','approved','awaiting_payment','booking','ticketing_pending',
    'confirmed','action_required','failed','reconciliation_required','cancelled'));

CREATE INDEX IF NOT EXISTS idx_prepayment_checkouts_booking_status
  ON prepayment_checkouts(status, updated_at);
