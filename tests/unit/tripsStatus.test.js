const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const dbPath = require.resolve("../../src/db");
const fakeDb = { withTransaction: null, query: async () => ({ rows: [] }) };
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: fakeDb };
const { Trips } = require("../../src/repositories/trips");

test("trip item status update returns the locked prior state for one-time confirmation notifications", async () => {
  const original = fakeDb.withTransaction;
  const calls = [];
  fakeDb.withTransaction = async (fn) => fn({ query: async (sql, params) => {
    calls.push({ sql, params });
    if (/SELECT status FROM agent_trip_items/.test(sql)) return { rows: [{ status: "booking" }] };
    return { rows: [{ id: params[0], status: params[2], confirmation_ref: params[4] }] };
  } });
  try {
    const result = await Trips.setItemStatus("item-id", "agency-id", "confirmed", "booking-id", "PNR123");
    assert.equal(result.previousStatus, "booking");
    assert.equal(result.status, "confirmed");
    assert.equal(result.confirmation_ref, "PNR123");
    assert.equal(result.changed, true);
    assert.match(calls[0].sql, /FOR UPDATE/);
    assert.match(calls[1].sql, /confirmation_ref=COALESCE/);
  } finally { fakeDb.withTransaction = original; }
});

test("trip item status update does not signal a new confirmation when already confirmed", async () => {
  const original = fakeDb.withTransaction;
  fakeDb.withTransaction = async (fn) => fn({ query: async (sql, params) => /SELECT status FROM agent_trip_items/.test(sql)
    ? { rows: [{ status: "confirmed" }] }
    : { rows: [{ id: params[0], status: params[2], confirmation_ref: params[4] }] } });
  try {
    const result = await Trips.setItemStatus("item-id", "agency-id", "confirmed", "booking-id", "PNR123");
    assert.equal(result.previousStatus, "confirmed");
    assert.equal(result.changed, false);
  } finally { fakeDb.withTransaction = original; }
});
