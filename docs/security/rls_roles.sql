-- Run once per environment as a database administrator, AFTER migration 039. Not a migration: it needs a password.
-- 1. A restricted role for request handling. NOBYPASSRLS is the point: Postgres applies the tenant policies to it.
--    Set the password from your secret manager; never commit a real one.
CREATE ROLE tapi_app LOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '<set-from-secret-manager>';
GRANT CONNECT ON DATABASE tapi TO tapi_app;                       -- use your database name
GRANT USAGE ON SCHEMA public TO tapi_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO tapi_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO tapi_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO tapi_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO tapi_app;
-- 2. Keep the restricted role away from tables it never needs (user_tokens stays granted: signed-in users can request a new verification email).
REVOKE ALL ON TABLE auth_throttles FROM tapi_app;                       -- only the sign-in path (owner connection) touches lockout counters
-- 3. Point the application at it:
--      DATABASE_URL      = owner connection (migrations, workers, login, webhooks)
--      DATABASE_URL_APP  = postgres://tapi_app:...@host/tapi?sslmode=require
--      RLS_MODE          = enforce
