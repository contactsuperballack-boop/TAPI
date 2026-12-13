const db = require("../db");

const SELECT = `
  SELECT c.*, b.type AS booking_type, b.status AS booking_status, b.supplier_code, b.submission_key, b.supplier_booking_id,
         p.status AS payment_status, p.amount AS payment_amount, p.currency AS payment_currency
    FROM ops_cases c
    LEFT JOIN bookings b ON b.id = c.booking_id
    LEFT JOIN payments p ON p.id = c.payment_id`;

const OpsCases = {
  // Opens a case unless a live one already exists for the same subject (partial unique index uniq_live_ops_case).
  async openOrGet({ agencyId, kind, priority, title, detail = {}, bookingId = null, paymentId = null, orderId = null, dedupeKey, dueAt }) {
    return db.withTransaction(async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO ops_cases (agency_id, kind, priority, title, detail, booking_id, payment_id, order_id, dedupe_key, due_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (dedupe_key) WHERE status IN ('open','claimed') DO NOTHING RETURNING *`,
        [agencyId, kind, priority, title, detail, bookingId, paymentId, orderId, dedupeKey, dueAt]);
      if (rows[0]) {
        await tx.query(`INSERT INTO ops_case_events (case_id, agency_id, actor, action, detail) VALUES ($1,$2,'system','opened',$3)`, [rows[0].id, agencyId, { kind }]);
        return { case: rows[0], created: true };
      }
      const { rows: live } = await tx.query(`SELECT * FROM ops_cases WHERE dedupe_key=$1 AND status IN ('open','claimed')`, [dedupeKey]);
      return { case: live[0], created: false };
    });
  },

  async get(id, agencyId) {
    const { rows } = await db.query(`${SELECT} WHERE c.id=$1 AND c.agency_id=$2`, [id, agencyId]);
    return rows[0] || null;
  },

  // scope: open (unclaimed) | mine (claimed by me) | team (claimed by others) | done (recently resolved)
  async list({ agencyId, scope, ownerKey, limit = 100 }) {
    const where = { open: "c.status='open'", mine: "c.status='claimed' AND c.owner_key=$2", team: "c.status='claimed' AND c.owner_key<>$2", done: "c.status='resolved'" }[scope];
    if (!where) throw new Error(`unknown scope ${scope}`);
    const order = scope === "done" ? "c.resolved_at DESC" : "CASE c.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 ELSE 2 END, c.due_at ASC";
    const params = scope === "mine" || scope === "team" ? [agencyId, ownerKey, limit] : [agencyId, limit];
    const lim = params.length === 3 ? "$3" : "$2";
    const { rows } = await db.query(`${SELECT} WHERE c.agency_id=$1 AND ${where} ORDER BY ${order} LIMIT ${lim}`, params);
    return rows;
  },

  // Atomic: exactly one claimer wins.
  async claim(id, agencyId, { ownerKey, ownerName }) {
    return db.withTransaction(async (tx) => {
      const { rows } = await tx.query(
        `UPDATE ops_cases SET status='claimed', owner_key=$3, owner_name=$4, claimed_at=now(), updated_at=now() WHERE id=$1 AND agency_id=$2 AND status='open' RETURNING *`,
        [id, agencyId, ownerKey, ownerName || null]);
      if (rows[0]) await tx.query(`INSERT INTO ops_case_events (case_id, agency_id, actor, action) VALUES ($1,$2,$3,'claimed')`, [id, agencyId, ownerKey]);
      return rows[0] || null;
    });
  },

  async release(id, agencyId, actor) {
    return db.withTransaction(async (tx) => {
      const { rows } = await tx.query(
        `UPDATE ops_cases SET status='open', owner_key=NULL, owner_name=NULL, claimed_at=NULL, updated_at=now() WHERE id=$1 AND agency_id=$2 AND status='claimed' RETURNING *`, [id, agencyId]);
      if (rows[0]) await tx.query(`INSERT INTO ops_case_events (case_id, agency_id, actor, action) VALUES ($1,$2,$3,'released')`, [id, agencyId, actor]);
      return rows[0] || null;
    });
  },

  // Only the claimed case can be resolved, and only once.
  async resolve(id, agencyId, { actor, resolution, note, reference }) {
    return db.withTransaction(async (tx) => {
      const { rows } = await tx.query(
        `UPDATE ops_cases SET status='resolved', resolution=$3, resolution_note=$4, resolution_reference=$5, resolved_by=$6, resolved_at=now(), updated_at=now()
          WHERE id=$1 AND agency_id=$2 AND status='claimed' RETURNING *`, [id, agencyId, resolution, note, reference || null, actor]);
      if (rows[0]) await tx.query(`INSERT INTO ops_case_events (case_id, agency_id, actor, action, detail) VALUES ($1,$2,$3,'resolved',$4)`, [id, agencyId, actor, { resolution }]);
      return rows[0] || null;
    });
  },

  // The system resolved the underlying booking: close any live case for it.
  async autoResolveByBooking(bookingId, { note }) {
    return db.withTransaction(async (tx) => {
      const { rows } = await tx.query(
        `UPDATE ops_cases SET status='resolved', resolution='resolved_automatically', resolution_note=$2, resolved_by='system', resolved_at=now(), updated_at=now()
          WHERE booking_id=$1 AND status IN ('open','claimed') RETURNING *`, [bookingId, note]);
      for (const r of rows) await tx.query(`INSERT INTO ops_case_events (case_id, agency_id, actor, action, detail) VALUES ($1,$2,'system','auto_resolved',$3)`, [r.id, r.agency_id, { note }]);
      return rows;
    });
  },

  async addNote(id, agencyId, actor, text) {
    await db.query(`INSERT INTO ops_case_events (case_id, agency_id, actor, action, detail) VALUES ($1,$2,$3,'noted',$4)`, [id, agencyId, actor, { text }]);
  },

  async events(id, agencyId) {
    const { rows } = await db.query(`SELECT actor, action, detail, created_at FROM ops_case_events WHERE case_id=$1 AND agency_id=$2 ORDER BY created_at, id`, [id, agencyId]);
    return rows;
  },

  async counts(agencyId) {
    const { rows } = await db.query(
      `SELECT COUNT(*) FILTER (WHERE status='open')::int AS open, COUNT(*) FILTER (WHERE status='claimed')::int AS claimed,
              COUNT(*) FILTER (WHERE status IN ('open','claimed') AND due_at < now())::int AS overdue FROM ops_cases WHERE agency_id=$1`, [agencyId]);
    return rows[0];
  },
};

module.exports = { OpsCases };
