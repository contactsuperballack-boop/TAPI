-- WhatsApp channel, durable webhook inbox, identity/consent, and human support foundations.
-- Inbound webhook payloads are encrypted at rest by the application before insertion.
CREATE TABLE channel_identities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID NOT NULL REFERENCES agencies(id),
  wa_id TEXT NOT NULL,
  phone_e164 TEXT,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  verification_status TEXT NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('unverified','pending','verified','unlinked')),
  step_up_verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_channel_identity_agency_wa UNIQUE (agency_id, wa_id)
);
CREATE INDEX idx_channel_identities_user ON channel_identities(user_id) WHERE user_id IS NOT NULL;
CREATE INDEX idx_channel_identities_phone ON channel_identities(agency_id, phone_e164) WHERE phone_e164 IS NOT NULL;

CREATE TABLE channel_conversations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID NOT NULL REFERENCES agencies(id),
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  channel_identity_id UUID REFERENCES channel_identities(id) ON DELETE SET NULL,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp','web','mobile')),
  active_trip_id UUID REFERENCES agent_trips(id) ON DELETE SET NULL,
  owner_type TEXT NOT NULL DEFAULT 'ai' CHECK (owner_type IN ('ai','human')),
  assigned_agent_id UUID REFERENCES users(id) ON DELETE SET NULL,
  customer_window_expires_at TIMESTAMPTZ,
  last_message_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','archived')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ck_conversation_channel_identity CHECK (channel <> 'whatsapp' OR channel_identity_id IS NOT NULL)
);
CREATE INDEX idx_channel_conversations_queue ON channel_conversations(agency_id, status, owner_type, last_message_at DESC);
CREATE INDEX idx_channel_conversations_user ON channel_conversations(user_id, last_message_at DESC);

CREATE TABLE channel_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES channel_conversations(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('inbound','outbound')),
  sender_type TEXT NOT NULL CHECK (sender_type IN ('customer','ai','human','system')),
  wa_message_id TEXT,
  message_type TEXT NOT NULL CHECK (message_type IN ('text','interactive','flow_response','template','document','audio')),
  body_text TEXT,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  redacted_for_llm BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_channel_messages_wa_id ON channel_messages(wa_message_id) WHERE wa_message_id IS NOT NULL;
CREATE INDEX idx_channel_messages_conversation ON channel_messages(conversation_id, created_at);

CREATE TABLE channel_message_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wa_message_id TEXT NOT NULL,
  status_stage TEXT NOT NULL CHECK (status_stage IN ('sent','delivered','read','failed')),
  error_code TEXT,
  error_detail TEXT,
  occurred_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_channel_message_event_stage UNIQUE (wa_message_id, status_stage)
);

CREATE TABLE support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID NOT NULL REFERENCES agencies(id),
  conversation_id UUID NOT NULL REFERENCES channel_conversations(id) ON DELETE CASCADE,
  user_id UUID REFERENCES users(id) ON DELETE SET NULL,
  trip_id UUID REFERENCES agent_trips(id) ON DELETE SET NULL,
  booking_id UUID REFERENCES bookings(id) ON DELETE SET NULL,
  order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
  reason_code TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  queue_status TEXT NOT NULL DEFAULT 'waiting' CHECK (queue_status IN ('waiting','assigned','escalated','resolved')),
  ai_summary TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);
CREATE INDEX idx_support_tickets_queue ON support_tickets(agency_id, queue_status, priority, created_at);
CREATE INDEX idx_support_tickets_conversation ON support_tickets(conversation_id, created_at DESC);
CREATE UNIQUE INDEX uq_support_ticket_active_conversation ON support_tickets(conversation_id)
  WHERE queue_status IN ('waiting','assigned','escalated');

CREATE TABLE support_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  agent_user_id UUID NOT NULL REFERENCES users(id),
  assigned_by UUID REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','released','completed')),
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  released_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX uq_support_assignment_active_ticket ON support_assignments(ticket_id) WHERE status = 'active';
CREATE INDEX idx_support_assignments_agent ON support_assignments(agent_user_id, status);

CREATE TABLE conversation_handoffs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES channel_conversations(id) ON DELETE CASCADE,
  ticket_id UUID REFERENCES support_tickets(id) ON DELETE SET NULL,
  from_owner TEXT NOT NULL CHECK (from_owner IN ('ai','human')),
  to_owner TEXT NOT NULL CHECK (to_owner IN ('ai','human')),
  actor_id UUID REFERENCES users(id),
  reason TEXT NOT NULL,
  summary_snapshot TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ck_handoff_owner_changed CHECK (from_owner <> to_owner)
);
CREATE INDEX idx_conversation_handoffs_conversation ON conversation_handoffs(conversation_id, created_at);

CREATE TABLE communication_consents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  channel_identity_id UUID REFERENCES channel_identities(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp','web','mobile','email','sms')),
  consent_type TEXT NOT NULL CHECK (consent_type IN ('service_transactional','marketing')),
  granted BOOLEAN NOT NULL,
  source TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT ck_consent_subject CHECK ((user_id IS NOT NULL)::int + (channel_identity_id IS NOT NULL)::int = 1)
);
CREATE UNIQUE INDEX uq_communication_consent_user ON communication_consents(user_id, channel, consent_type) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX uq_communication_consent_identity ON communication_consents(channel_identity_id, channel, consent_type) WHERE channel_identity_id IS NOT NULL;

-- Durable, encrypted inbox: acknowledge Meta only after this row commits. A worker can safely retry it.
CREATE TABLE whatsapp_webhook_inbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  event_fingerprint CHAR(64) NOT NULL UNIQUE,
  encrypted_payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','processed','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  last_error TEXT
);
CREATE INDEX idx_whatsapp_webhook_inbox_pending ON whatsapp_webhook_inbox(available_at, received_at)
  WHERE status IN ('pending','failed');
