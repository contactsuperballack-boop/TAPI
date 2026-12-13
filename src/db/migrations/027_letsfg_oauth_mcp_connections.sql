-- LetsFG PFS OAuth connection records for the remote MCP server.
-- Tokens and PKCE verifiers are encrypted by the application before storage.
-- This migration deliberately does not create a Developer API billing account.
CREATE TABLE letsfg_oauth_states (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state_hash CHAR(64) NOT NULL UNIQUE,
  encrypted_code_verifier TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  requested_scopes TEXT[] NOT NULL DEFAULT ARRAY['flights:search']::text[],
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_letsfg_oauth_states_expiry ON letsfg_oauth_states(expires_at) WHERE consumed_at IS NULL;

CREATE TABLE letsfg_connections (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agency_id UUID NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  oauth_client_id TEXT NOT NULL,
  encrypted_access_token TEXT NOT NULL,
  encrypted_refresh_token TEXT NOT NULL,
  access_token_expires_at TIMESTAMPTZ NOT NULL,
  granted_scopes TEXT[] NOT NULL DEFAULT ARRAY[]::text[],
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disconnected','reauthorization_required')),
  connected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (agency_id,user_id)
);
CREATE INDEX idx_letsfg_connections_user ON letsfg_connections(user_id,status);
