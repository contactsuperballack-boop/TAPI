// Guards migration 037: every status the application can write to agent_trip_items
// must be allowed by the final CHECK constraint. Static check only (no Postgres);
// it does not replace the DB integration tests run in CI.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { mapBookingStatusToItemStatus } = require("../../src/domain/tripStateMachine");

const MIG = path.join(__dirname, "../../src/db/migrations");
const SRC = path.join(__dirname, "../../src");

function finalCheckList() {
  const files = fs.readdirSync(MIG).filter((f) => f.endsWith(".sql")).sort();
  let list = null;
  for (const f of files) {
    const sql = fs.readFileSync(path.join(MIG, f), "utf8").replace(/--.*$/gm, "");
    // Only constraints on agent_trip_items status; the last migration that sets it wins.
    for (const m of sql.matchAll(/ALTER\s+TABLE\s+agent_trip_items\s+ADD\s+CONSTRAINT\s+\w+\s+CHECK\s*\(\s*status\s+IN\s*\(([^)]*)\)/gi)) {
      list = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    }
  }
  return list;
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out); else if (p.endsWith(".js")) out.push(p);
  }
  return out;
}

test("final trip-item status CHECK exists and is a single named constraint", () => {
  const list = finalCheckList();
  assert.ok(list && list.length > 0, "no agent_trip_items status CHECK found");
  const sql = fs.readFileSync(path.join(MIG, fs.readdirSync(MIG).filter((f) => f.startsWith("037"))[0]), "utf8");
  assert.match(sql, /DROP CONSTRAINT IF EXISTS ck_agent_trip_items_status/);
  assert.match(sql, /DROP CONSTRAINT IF EXISTS agent_trip_items_status_check/);
});

test("every booking status maps to an allowed trip-item status", () => {
  const allowed = new Set(finalCheckList());
  const bookingStatuses = ["created", "pending", "processing", "ticketing_pending", "confirmed", "action_required",
    "failed", "cancel_requested", "cancelled", "refund_pending", "refunded", "refund_failed", "price_changed",
    "reconciliation_required", "something_unknown"];
  for (const b of bookingStatuses) {
    const s = mapBookingStatusToItemStatus(b);
    assert.ok(allowed.has(s), `booking '${b}' maps to '${s}', which the CHECK rejects`);
  }
});

test("every literal status written to agent_trip_items in src is allowed", () => {
  const allowed = new Set(finalCheckList());
  const bad = [];
  for (const f of walk(SRC)) {
    const text = fs.readFileSync(f, "utf8");
    for (const m of text.matchAll(/UPDATE\s+agent_trip_items\s+SET\s+status\s*=\s*'([a-z_]+)'/gi)) {
      if (!allowed.has(m[1])) bad.push(`${path.relative(SRC, f)}: ${m[1]}`);
    }
  }
  assert.deepEqual(bad, []);
});
