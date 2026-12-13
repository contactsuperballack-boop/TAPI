// Static migration-chain checks (no Postgres). They catch the defect that broke the
// first clean install: 013 re-created a table (`trips`) that 010 already owned.
// They do NOT replace running `npm run migrate` against a real database.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const DIR = path.join(__dirname, "../../src/db/migrations");
const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
const strip = (sql) => sql.replace(/--.*$/gm, "");

function scan() {
  const tables = new Map(); // name -> file that created it
  const indexes = new Map();
  const problems = [];
  for (const f of files) {
    const sql = strip(fs.readFileSync(path.join(DIR, f), "utf8"));
    for (const m of sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_0-9]+)/gi)) {
      const n = m[1].toLowerCase();
      if (tables.has(n)) problems.push(`${f}: table '${n}' already created in ${tables.get(n)}`);
      else tables.set(n, f);
    }
    for (const m of sql.matchAll(/DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([a-z_0-9]+)/gi)) tables.delete(m[1].toLowerCase());
    for (const m of sql.matchAll(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_0-9]+)/gi)) {
      const n = m[1].toLowerCase();
      if (indexes.has(n)) problems.push(`${f}: index '${n}' already created in ${indexes.get(n)}`);
      else indexes.set(n, f);
    }
    for (const m of sql.matchAll(/REFERENCES\s+([a-z_0-9]+)\s*\(/gi)) {
      if (!tables.has(m[1].toLowerCase())) problems.push(`${f}: REFERENCES '${m[1]}' which does not exist yet`);
    }
  }
  return { tables, indexes, problems };
}

test("migration chain: no duplicate tables or indexes, and every REFERENCES target already exists", () => {
  const { problems } = scan();
  assert.deepEqual(problems, []);
});

test("migration filenames are strictly increasing with no duplicate numbers", () => {
  const nums = files.map((f) => f.split("_")[0]);
  assert.equal(new Set(nums).size, nums.length);
});

test("repositories only touch tables the migrations create", () => {
  const { tables } = scan();
  const repoDir = path.join(__dirname, "../../src/repositories");
  const bad = [];
  for (const f of fs.readdirSync(repoDir).filter((x) => x.endsWith(".js"))) {
    const src = fs.readFileSync(path.join(repoDir, f), "utf8");
    for (const m of src.matchAll(/\b(?:FROM|INTO|UPDATE|JOIN)\s+([a-z_][a-z_0-9]*)\b/g)) {
      const n = m[1].toLowerCase();
      if (["select", "set", "values", "where", "only"].includes(n)) continue;
      if (/^[A-Z]/.test(m[1]) || !n.includes("_") && !tables.has(n)) continue; // prose/identifiers in comments
      if (!tables.has(n)) bad.push(`${f}: ${m[1]}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("migration 022 creates tenant-scoped private PDF trip documents with bounded storage", () => {
  const sql = fs.readFileSync(path.join(DIR, "022_trip_documents.sql"), "utf8");
  assert.match(sql, /CREATE TABLE agent_trip_documents/);
  assert.match(sql, /agency_id\s+UUID NOT NULL REFERENCES agencies/);
  assert.match(sql, /content\s+BYTEA NOT NULL/);
  assert.match(sql, /content_type\s+TEXT NOT NULL CHECK \(content_type = 'application\/pdf'\)/);
  assert.match(sql, /byte_size BETWEEN 8 AND 5242880/);
  assert.match(sql, /UNIQUE \(trip_item_id, sha256\)/);
});

test("migration 023 creates tenant-scoped WhatsApp, consent, support and encrypted webhook inbox structures", () => {
  const sql = fs.readFileSync(path.join(DIR, "023_whatsapp_channel_and_support.sql"), "utf8");
  for (const table of ["channel_identities", "channel_conversations", "channel_messages", "channel_message_events", "support_tickets", "support_assignments", "conversation_handoffs", "communication_consents", "whatsapp_webhook_inbox"]) {
    assert.match(sql, new RegExp(`CREATE TABLE ${table}\\b`));
  }
  assert.match(sql, /UNIQUE \(agency_id, wa_id\)/);
  assert.match(sql, /UNIQUE \(wa_message_id, status_stage\)/);
  assert.match(sql, /encrypted_payload TEXT NOT NULL/);
  assert.match(sql, /CHECK \(from_owner <> to_owner\)/);
  assert.match(sql, /CHECK \(\(user_id IS NOT NULL\)::int \+ \(channel_identity_id IS NOT NULL\)::int = 1\)/);
});


test("migration 024 adds tenant phone-number routing, expiring link challenges and inbox lease recovery", () => {
  const sql = fs.readFileSync(path.join(DIR, "024_whatsapp_identity_inbox_leases.sql"), "utf8");
  assert.match(sql, /CREATE TABLE whatsapp_phone_numbers/);
  assert.match(sql, /CREATE TABLE whatsapp_link_challenges/);
  assert.match(sql, /processing_started_at TIMESTAMPTZ/);
  assert.match(sql, /link_locked_until TIMESTAMPTZ/);
  assert.match(sql, /CREATE TABLE support_ticket_notes/);
});

test("migration 025 separates inbound message routing from Meta webhook deduplication", () => {
  const sql = fs.readFileSync(path.join(DIR, "025_whatsapp_message_routing_queue.sql"), "utf8");
  assert.match(sql, /route_status TEXT NOT NULL DEFAULT 'processed'/);
  assert.match(sql, /route_attempts INTEGER NOT NULL DEFAULT 0/);
  assert.match(sql, /route_dead_lettered_at TIMESTAMPTZ/);
});

test("migration 026 adds monotonic conversation ownership versions for stale AI send rejection", () => {
  const sql = fs.readFileSync(path.join(DIR, "026_whatsapp_conversation_ownership_version.sql"), "utf8");
  assert.match(sql, /ownership_version INTEGER NOT NULL DEFAULT 0/);
  assert.match(sql, /CHECK \(ownership_version >= 0\)/);
});

test("migration 027 creates encrypted-token LetsFG OAuth and MCP connection storage without Developer API billing tables", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const sql = fs.readFileSync(path.join(__dirname, "../../src/db/migrations/027_letsfg_oauth_mcp_connections.sql"), "utf8");
  assert.match(sql, /CREATE TABLE letsfg_oauth_states/);
  assert.match(sql, /encrypted_code_verifier/);
  assert.match(sql, /CREATE TABLE letsfg_connections/);
  assert.match(sql, /encrypted_access_token/);
  assert.match(sql, /encrypted_refresh_token/);
  assert.match(sql, /UNIQUE \(agency_id,user_id\)/);
  assert.doesNotMatch(sql, /agents\/register|setup-payment|prepaid_balance/i);
});

test("migration 037 replaces overlapping trip-item status checks and preserves automated plus consultant states", () => {
  const sql = fs.readFileSync(path.join(DIR, "037_trip_item_status_constraint_repair.sql"), "utf8");
  assert.match(sql, /DROP CONSTRAINT IF EXISTS ck_agent_trip_items_status/);
  assert.match(sql, /DROP CONSTRAINT IF EXISTS agent_trip_items_status_check/);
  for (const status of ["awaiting_payment", "ticketing_pending", "agent_requested", "agent_working", "booking", "confirmed", "reconciliation_required"]) {
    assert.match(sql, new RegExp(`'${status}'`));
  }
  assert.doesNotMatch(sql, /DROP\s+TABLE|TRUNCATE/i);
});

test("prepayment checkout idempotency is rechecked after the approval row lock", () => {
  const src = fs.readFileSync(path.join(__dirname, "../../src/repositories/prepaymentCheckouts.js"), "utf8");
  assert.match(src, /const findPrior = async/);
  assert.match(src, /const racedPrior = await findPrior\(\)/);
  assert.match(src, /if \(racedPrior\) return racedPrior/);
});
