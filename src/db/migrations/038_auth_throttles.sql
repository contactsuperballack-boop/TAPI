-- Sign-in lockout state (item: account lockout together with IP rate limiting).
-- One row per throttle key. Keys are SHA-256 digests (optionally peppered), so neither an email address nor an
-- IP address is stored in clear here, and a throttle row exists for unknown emails too (no account enumeration).
--   scope   'acct_ip'  failures for one email from one IP
--           'acct'     failures for one email from any IP
--           'ip'       failures from one IP across all emails (credential stuffing)
--           'trust'    an IP that recently signed in successfully to that account (lets the real owner in during an attack)
CREATE TABLE auth_throttles (
  key_hash          TEXT PRIMARY KEY,
  scope             TEXT NOT NULL CHECK (scope IN ('acct_ip','acct','ip','trust')),
  failures          INTEGER NOT NULL DEFAULT 0,
  window_started_at TIMESTAMPTZ NOT NULL,
  last_failure_at   TIMESTAMPTZ,
  lock_count        INTEGER NOT NULL DEFAULT 0,
  locked_until      TIMESTAMPTZ,
  trusted_until     TIMESTAMPTZ,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_auth_throttles_updated ON auth_throttles (updated_at);
