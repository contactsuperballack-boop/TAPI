-- Operational WhatsApp ingestion: Meta phone-number tenant mapping, recoverable inbox leases,
-- short-lived account-link challenges, and per-identity failed-link throttling.
CREATE TABLE whatsapp_phone_numbers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  phone_number_id TEXT NOT NULL UNIQUE,
  display_phone_number TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_whatsapp_phone_numbers_agency ON whatsapp_phone_numbers(agency_id, status);

ALTER TABLE whatsapp_webhook_inbox
  ADD COLUMN processing_started_at TIMESTAMPTZ,
  ADD COLUMN dead_lettered_at TIMESTAMPTZ;
CREATE INDEX idx_whatsapp_webhook_inbox_lease ON whatsapp_webhook_inbox(processing_started_at)
  WHERE status = 'processing';

ALTER TABLE channel_identities
  ADD COLUMN link_failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (link_failed_attempts >= 0),
  ADD COLUMN link_locked_until TIMESTAMPTZ;

CREATE TABLE whatsapp_link_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_whatsapp_link_challenges_active ON whatsapp_link_challenges(agency_id, expires_at)
  WHERE consumed_at IS NULL;

CREATE TABLE support_ticket_notes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  author_user_id UUID NOT NULL REFERENCES users(id),
  note_text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_support_ticket_notes_ticket ON support_ticket_notes(ticket_id, created_at);
