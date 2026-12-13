-- Sprint 7: repair the overlapping trip-item status CHECK constraints introduced by
-- migrations 015, 034 and 035. The earlier named constraint survived 034/035 and
-- rejected awaiting_payment/ticketing_pending; the newer constraint omitted the
-- existing consultant fulfilment states. Preserve every supported state in one CHECK.
ALTER TABLE agent_trip_items
  DROP CONSTRAINT IF EXISTS ck_agent_trip_items_status,
  DROP CONSTRAINT IF EXISTS agent_trip_items_status_check;

ALTER TABLE agent_trip_items
  ADD CONSTRAINT agent_trip_items_status_check
  CHECK (status IN (
    'proposed','selected','approved','awaiting_payment','booking','ticketing_pending',
    'agent_requested','agent_working','confirmed','action_required','failed',
    'reconciliation_required','cancelled'
  ));
