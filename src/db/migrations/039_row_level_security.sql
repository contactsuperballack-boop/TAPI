-- Row-level security: the database itself refuses to show or change another agency's rows.
--
-- Defence in depth. The application already filters every query by the agency taken from the verified credential;
-- RLS means a forgotten filter, a bad join or an injected query still cannot cross agencies when the request runs as
-- the restricted role `tapi_app` (see docs/security/rls_roles.sql) with RLS_MODE=enforce.
--
-- How it works: each request sets a transaction-local setting `app.agency_id`; the policy compares every row's agency_id with it.
-- Rows are invisible when the setting is missing or different. Writes are checked the same way (WITH CHECK).
-- Policies are created but NOT forced: the table owner (migrations, background workers, the login path) is not restricted.
-- Tables whose agency_id may be NULL (audit_events, booking_outbox, ledger_entries, payments) hide those NULL rows from the
-- restricted role on purpose: a row with no owner must not be readable by every tenant.
--
-- Child tables without their own agency_id (channel_messages, support_ticket_notes, ...) are reachable only through a parent id
-- that is itself protected; global tables (users, agencies, user_sessions, ...) are intentionally not tenant scoped.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'agent_trip_approvals',
    'agent_trip_documents',
    'agent_trip_events',
    'agent_trip_items',
    'agent_trip_messages',
    'agent_trips',
    'api_clients',
    'audit_events',
    'booking_outbox',
    'bookings',
    'channel_conversations',
    'channel_identities',
    'customers',
    'duffel_cancellation_quotes',
    'flight_search_groups',
    'fulfilment_requests',
    'fx_quotes',
    'integrations',
    'ledger_entries',
    'letsfg_connections',
    'letsfg_oauth_states',
    'memberships',
    'mobility_bookings',
    'offers',
    'operators',
    'ops_case_events',
    'ops_cases',
    'orders',
    'payment_refund_requests',
    'payments',
    'prepayment_checkouts',
    'searches',
    'seat_holds',
    'settlements',
    'supplier_float_movements',
    'supplier_ledger_entries',
    'support_tickets',
    'travelers',
    'trips',
    'whatsapp_link_challenges',
    'whatsapp_phone_numbers'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
                      USING (agency_id = NULLIF(current_setting('app.agency_id', true), '')::uuid)
                      WITH CHECK (agency_id = NULLIF(current_setting('app.agency_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
