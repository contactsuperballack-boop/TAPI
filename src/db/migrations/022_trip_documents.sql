-- Sprint: private trip documents uploaded by authorised agency staff after supplier confirmation.
-- MVP storage is PostgreSQL BYTEA with a strict 5 MiB PDF limit. Move content to private object storage
-- before high-volume production; never expose public object URLs or supplier credentials to clients.
CREATE TABLE agent_trip_documents (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id           UUID NOT NULL REFERENCES agencies(id),
  trip_id             UUID NOT NULL REFERENCES agent_trips(id) ON DELETE CASCADE,
  trip_item_id        UUID NOT NULL REFERENCES agent_trip_items(id) ON DELETE CASCADE,
  uploaded_by_user_id UUID REFERENCES users(id),
  kind                TEXT NOT NULL CHECK (kind IN ('ticket','hotel_voucher','itinerary','receipt','other')),
  file_name           TEXT NOT NULL,
  content_type        TEXT NOT NULL CHECK (content_type = 'application/pdf'),
  byte_size           INTEGER NOT NULL CHECK (byte_size BETWEEN 8 AND 5242880),
  sha256              CHAR(64) NOT NULL,
  content             BYTEA NOT NULL,
  source              TEXT NOT NULL CHECK (source IN ('supplier_portal_upload')),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_trip_document_hash UNIQUE (trip_item_id, sha256)
);
CREATE INDEX idx_agent_trip_documents_trip ON agent_trip_documents(agency_id, trip_id, created_at DESC);
