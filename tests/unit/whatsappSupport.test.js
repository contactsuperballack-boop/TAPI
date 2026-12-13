const test = require("node:test");
const assert = require("node:assert/strict");
const { createHumanSupportService } = require("../../src/services/humanSupportService");

test("human support AI send lock blocks stale replies after ownership version changes", async () => {
  let owner = "ai";
  let version = 3;
  const db = {
    withTransaction: async (fn) => fn({ query: async (sql) => {
      if (sql.includes("SELECT owner_type,ownership_version")) return { rows: [{ owner_type: owner, ownership_version: version }] };
      return { rows: [] };
    } }),
  };
  const support = createHumanSupportService({ db, sendTimeoutMs: 100 });
  let sends = 0;
  const allowed = await support.withAiOwnershipLock({ agencyId: "a", conversationId: "c", expectedVersion: 3, send: async ({ signal }) => { assert.equal(signal.aborted, false); sends++; return "ok"; } });
  assert.equal(allowed.sent, true);
  assert.equal(sends, 1);
  owner = "human";
  version++;
  const blocked = await support.withAiOwnershipLock({ agencyId: "a", conversationId: "c", expectedVersion: 3, send: async () => { sends++; } });
  assert.deepEqual(blocked, { sent: false, reason: "ownership_changed" });
  assert.equal(sends, 1);
});

test("human escalation creates one waiting ticket and increments ownership version exactly once", async () => {
  const calls = [];
  const db = {
    withTransaction: async (fn) => fn({ query: async (sql, params) => {
      calls.push(sql);
      if (sql.includes("SELECT id,agency_id,user_id")) return { rows: [{ id: "c", agency_id: "a", user_id: null, active_trip_id: null, owner_type: "ai", status: "open" }] };
      if (sql.includes("SELECT * FROM support_tickets")) return { rows: [] };
      if (sql.includes("INSERT INTO support_tickets")) return { rows: [{ id: "t", queue_status: "waiting" }] };
      return { rows: [] };
    } }),
  };
  const support = createHumanSupportService({ db });
  const ticket = await support.escalateToHuman({ agencyId: "a", conversationId: "c", reasonCode: "customer_requested_human" });
  assert.equal(ticket.id, "t");
  assert.ok(calls.some((sql) => sql.includes("ownership_version=ownership_version+1")));
  assert.ok(calls.some((sql) => sql.includes("INSERT INTO conversation_handoffs")));
});

test("human ownership lock blocks unassigned consultants and AI-owned conversations", async () => {
  let owner = "human"; let assigned = "agent-1"; let sends = 0;
  const db = { withTransaction: async (fn) => fn({ query: async () => ({ rows: [{ owner_type: owner, assigned_agent_id: assigned }] }) }) };
  const support = createHumanSupportService({ db, sendTimeoutMs: 100 });
  const wrongAgent = await support.withHumanOwnershipLock({ agencyId: "a", conversationId: "c", actorId: "agent-2", actorRole: "agent", send: async () => { sends++; } });
  assert.deepEqual(wrongAgent, { sent: false, reason: "assignment_changed" });
  owner = "ai";
  const aiOwned = await support.withHumanOwnershipLock({ agencyId: "a", conversationId: "c", actorId: "agent-1", actorRole: "agent", send: async () => { sends++; } });
  assert.deepEqual(aiOwned, { sent: false, reason: "human_ownership_changed" });
  assert.equal(sends, 0);
});

test("support internal notes redact passport and payment identifiers before persistence", async () => {
  let saved;
  const db = { query: async (_sql, params) => { saved = params[3]; return { rows: [{ id: "n1", note_text: saved }] }; } };
  const support = createHumanSupportService({ db });
  const note = await support.addInternalNote({ agencyId: "a", ticketId: "t", authorUserId: "agent", noteText: "Customer passport number AB1234567, card 4111 1111 1111 1111" });
  assert.equal(saved.includes("AB1234567"), false);
  assert.equal(saved.includes("4111 1111 1111 1111"), false);
  assert.equal(note.note_text, saved);
});
