// The operations queue (staff only; mounted behind authenticate + requireRole("admin","agent")).
const express = require("express");
const { Errors, ApiError } = require("../domain/errors");
const { isUuid } = require("../domain/ids");
const { OpsCases } = require("../repositories/opsCases");
const { Bookings } = require("../repositories");
const D = require("../domain/opsCase");
const S = require("../services/opsCaseService");

const router = express.Router();

const view = (r, now = new Date()) => ({
  id: r.id, kind: r.kind, status: r.status, priority: r.priority, title: r.title,
  dueAt: r.due_at, overdue: D.isOverdue(r, now), createdAt: r.created_at,
  detail: { reason: r.detail && r.detail.reason || null, code: r.detail && r.detail.code || null, supplier: r.detail && r.detail.supplier || null },
  guidance: D.guidanceFor({ kind: r.kind, detail: r.detail, submissionKey: r.submission_key || (r.detail && r.detail.submissionKey), bookingType: r.booking_type || (r.detail && r.detail.bookingType) }),
  resolutions: Object.entries(D.KINDS[r.kind].resolutions).map(([id, s]) => ({ id, label: s.label, needsReference: !!s.needsReference })),
  booking: r.booking_id ? { id: r.booking_id, type: r.booking_type, status: r.booking_status, supplier: r.supplier_code, submissionKey: r.submission_key || null } : null,
  payment: r.payment_id ? { id: r.payment_id, status: r.payment_status, amount: r.payment_amount != null ? Number(r.payment_amount) : null, currency: r.payment_currency } : null,
  owner: r.owner_name || (r.owner_key ? "A colleague" : null), ownerKey: r.owner_key || null, claimedAt: r.claimed_at,
  resolution: r.resolution ? { id: r.resolution, note: r.resolution_note, reference: r.resolution_reference, by: r.resolved_by, at: r.resolved_at } : null,
});

async function load(req) {
  if (!isUuid(req.params.id)) throw Errors.NotFound("Case");
  const c = await OpsCases.get(req.params.id, req.tenant.agencyId);
  if (!c) throw Errors.NotFound("Case");
  return c;
}

router.get("/", async (req, res, next) => {
  try {
    const scope = ["open", "mine", "team", "done"].includes(req.query.scope) ? req.query.scope : "open";
    const rows = await OpsCases.list({ agencyId: req.tenant.agencyId, scope, ownerKey: D.ownerKey(req.principal), limit: 100 });
    res.json({ cases: rows.map((r) => view(r)), counts: await OpsCases.counts(req.tenant.agencyId) });
  } catch (err) { next(err); }
});

router.get("/:id", async (req, res, next) => {
  try {
    const c = await load(req);
    res.json({ ...view(c), events: (await OpsCases.events(c.id, req.tenant.agencyId)).map((e) => ({ actor: e.actor, action: e.action, detail: e.detail, at: e.created_at })) });
  } catch (err) { next(err); }
});

router.post("/:id/claim", async (req, res, next) => {
  try { const c = await load(req); await S.claim({ c, principal: req.principal, OpsCases }); res.json(view(await load(req))); } catch (err) { next(err); }
});

router.post("/:id/release", async (req, res, next) => {
  try { const c = await load(req); await S.release({ c, principal: req.principal, OpsCases }); res.json(view(await load(req))); } catch (err) { next(err); }
});

router.post("/:id/note", async (req, res, next) => {
  try {
    const c = await load(req);
    const text = req.body && typeof req.body.note === "string" ? req.body.note.trim() : "";
    if (text.length < 2 || text.length > 1000) throw new ApiError("VALIDATION_ERROR", 400, "Invalid request", "note must be 2 to 1000 characters");
    await OpsCases.addNote(c.id, req.tenant.agencyId, D.ownerKey(req.principal), text);
    res.status(201).json({ ok: true });
  } catch (err) { next(err); }
});

router.post("/:id/resolve", async (req, res, next) => {
  try {
    const c = await load(req);
    await S.resolve({ c, principal: req.principal, body: req.body || {}, Bookings, OpsCases });
    res.json(view(await load(req)));
  } catch (err) { next(err); }
});

module.exports = router;
