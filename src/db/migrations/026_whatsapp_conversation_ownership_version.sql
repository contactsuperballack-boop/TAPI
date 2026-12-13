-- Monotonic ownership version lets outbound adapters reject stale AI replies after a human takeover.
ALTER TABLE channel_conversations
  ADD COLUMN ownership_version INTEGER NOT NULL DEFAULT 0 CHECK (ownership_version >= 0);
