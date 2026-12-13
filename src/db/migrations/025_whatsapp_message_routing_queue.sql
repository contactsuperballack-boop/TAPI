-- Decouple webhook persistence from AI/human routing so a router failure cannot
-- make an already-deduplicated Meta event permanently skip conversation handling.
ALTER TABLE channel_messages
  ADD COLUMN route_status TEXT NOT NULL DEFAULT 'processed'
    CHECK (route_status IN ('pending','processing','processed','failed')),
  ADD COLUMN route_attempts INTEGER NOT NULL DEFAULT 0 CHECK (route_attempts >= 0),
  ADD COLUMN route_available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN route_started_at TIMESTAMPTZ,
  ADD COLUMN route_dead_lettered_at TIMESTAMPTZ;
CREATE INDEX idx_channel_messages_route_queue ON channel_messages(route_available_at, created_at)
  WHERE direction='inbound' AND route_status IN ('pending','failed');
CREATE INDEX idx_channel_messages_route_lease ON channel_messages(route_started_at)
  WHERE direction='inbound' AND route_status='processing';
