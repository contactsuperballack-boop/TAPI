const test = require("node:test");
const assert = require("node:assert/strict");
const { createWhatsAppIdentityService } = require("../../src/services/whatsappIdentity");

test("WhatsApp account linking uses a short-lived HMAC challenge and binds only after code proof", async () => {
  const calls = [];
  const db = {
    query: async (sql, params) => { calls.push({ sql, params }); return { rows: [] }; },
    withTransaction: async (fn) => fn({ query: async (sql, params) => {
      calls.push({ sql, params });
      if (sql.includes("INSERT INTO channel_identities")) return { rows: [{ id: "identity-1", user_id: null, verification_status: "unverified", link_failed_attempts: 0 }] };
      if (sql.includes("SELECT id,user_id FROM whatsapp_link_challenges")) return { rows: [{ id: "challenge-1", user_id: "user-1" }] };
      return { rows: [] };
    } }),
  };
  const service = createWhatsAppIdentityService({ db, pepper: "a-secure-test-pepper-that-is-long-enough", now: () => new Date("2026-11-21T12:00:00Z"), randomCode: () => "1234567890" });
  const challenge = await service.createLinkChallenge({ agencyId: "agency-1", userId: "user-1" });
  assert.equal(challenge.code, "1234567890");
  assert.equal(challenge.expiresAt.toISOString(), "2026-11-21T12:10:00.000Z");
  const linked = await service.linkIdentity({ agencyId: "agency-1", waId: "2348012345678", code: challenge.code });
  assert.equal(linked.linked, true);
  assert.equal(linked.userId, "user-1");
  assert.ok(calls.some((c) => c.sql.includes("verification_status='verified'")));
  assert.ok(calls.some((c) => c.sql.includes("step_up_verified_at=NULL")));
});

test("WhatsApp link code generation fails closed without a strong pepper", async () => {
  const service = createWhatsAppIdentityService({ db: {}, pepper: "short" });
  await assert.rejects(() => service.createLinkChallenge({ agencyId: "a", userId: "u" }), { code: "WHATSAPP_LINK_SECRET_MISSING" });
});

test("WhatsApp send policy permits customer-session replies but requires explicit consent for templates and marketing", async () => {
  let granted = false;
  const db = { query: async () => ({ rows: [{ granted }] }) };
  const service = createWhatsAppIdentityService({ db, pepper: "a-secure-test-pepper-that-is-long-enough", now: () => new Date("2026-11-21T12:00:00Z") });
  const windowExpiresAt = new Date("2026-11-21T13:00:00Z");
  assert.deepEqual(await service.canSend({ agencyId: "a", waId: "2348012345678", windowExpiresAt }), { allowed: true, mode: "session" });
  assert.deepEqual(await service.canSend({ agencyId: "a", waId: "2348012345678", windowExpiresAt: new Date("2026-11-21T11:00:00Z") }), { allowed: false, reason: "customer_service_window_closed" });
  assert.deepEqual(await service.canSend({ agencyId: "a", waId: "2348012345678", windowExpiresAt: new Date("2026-11-21T11:00:00Z"), isTemplate: true }), { allowed: false, reason: "customer_service_window_closed" });
  granted = true;
  assert.deepEqual(await service.canSend({ agencyId: "a", waId: "2348012345678", windowExpiresAt: new Date("2026-11-21T11:00:00Z"), isTemplate: true }), { allowed: true, mode: "template" });
  assert.deepEqual(await service.canSend({ agencyId: "a", waId: "2348012345678", category: "marketing", windowExpiresAt }), { allowed: false, reason: "approved_marketing_template_required" });
  assert.deepEqual(await service.canSend({ agencyId: "a", waId: "2348012345678", category: "marketing", windowExpiresAt, isTemplate: true }), { allowed: true, mode: "template" });
});

test("WhatsApp account linking alone never satisfies the separate step-up verification gate", () => {
  const service = createWhatsAppIdentityService({ db: {}, pepper: "a-secure-test-pepper-that-is-long-enough", now: () => new Date("2026-11-21T12:00:00Z") });
  assert.equal(service.canAccessPrivateData({ user_id: "u", verification_status: "verified", step_up_verified_at: null }), false);
  assert.equal(service.canAccessPrivateData({ user_id: "u", verification_status: "verified", step_up_verified_at: "2026-11-21T11:55:00Z" }), true);
  assert.equal(service.canAccessPrivateData({ user_id: null, verification_status: "verified", step_up_verified_at: "2026-11-21T11:55:00Z" }), false);
  assert.equal(service.canAccessPrivateData({ user_id: "u", verification_status: "verified", step_up_verified_at: "2026-11-21T11:30:00Z" }), false);
});
