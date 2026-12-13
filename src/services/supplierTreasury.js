const db = require("../db");
const { fromMinor } = require("../domain/money");

const SupplierTreasury = {
  async recordMovement({ agencyId, supplierCode, kind, amountMinor, currency, idempotencyKey, bookingId, externalReference, detail, recordedBy, direction = 1 }) {
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw new Error("amountMinor must be a positive safe integer");
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error("currency must be an ISO 4217 code");
    if (!["top_up", "charge", "refund", "adjustment"].includes(kind)) throw new Error("unsupported float movement kind");
    if (kind !== "adjustment") direction = 1;
    if (![1, -1].includes(direction)) throw new Error("direction must be 1 or -1");
    const { rows } = await db.query(
      `INSERT INTO supplier_float_movements (agency_id,supplier_code,kind,amount_minor,direction,currency,idempotency_key,booking_id,external_reference,detail,recorded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (idempotency_key) DO NOTHING RETURNING *`,
      [agencyId,supplierCode,kind,amountMinor,direction,currency,idempotencyKey,bookingId || null,externalReference || null,detail || {},recordedBy || null]
    );
    if (rows[0]) return { ...rows[0], _created: true };
    const existing = await db.query(`SELECT * FROM supplier_float_movements WHERE idempotency_key=$1`, [idempotencyKey]);
    const row = existing.rows[0];
    if (!row || row.agency_id !== agencyId || row.supplier_code !== supplierCode || row.kind !== kind || Number(row.amount_minor) !== amountMinor || Number(row.direction) !== direction || row.currency !== currency) {
      throw new Error("idempotency key already belongs to a different supplier float movement");
    }
    return { ...row, _created: false };
  },

  async balance({ agencyId, supplierCode, currency }) {
    const { rows } = await db.query(
      `SELECT COALESCE(SUM(CASE WHEN kind IN ('top_up','refund') THEN amount_minor
                                WHEN kind='charge' THEN -amount_minor
                                WHEN kind='adjustment' THEN amount_minor * direction
                                ELSE 0 END),0)::bigint AS available_minor,
              COALESCE(SUM(CASE WHEN kind='adjustment' THEN amount_minor * direction ELSE 0 END),0)::bigint AS adjustments_minor
         FROM supplier_float_movements WHERE agency_id=$1 AND supplier_code=$2 AND currency=$3`,
      [agencyId,supplierCode,currency]
    );
    return { availableMinor: Number(rows[0].available_minor), adjustmentsMinor: Number(rows[0].adjustments_minor) };
  },

  async assertSufficientFloat({ agencyId, supplierCode, currency, requiredMinor }) {
    const balance = await this.balance({ agencyId, supplierCode, currency });
    if (!Number.isSafeInteger(requiredMinor) || requiredMinor <= 0) throw new Error("requiredMinor must be a positive safe integer");
    if (balance.availableMinor < requiredMinor) {
      const err = new Error(`Insufficient recorded ${supplierCode} float: ${fromMinor(balance.availableMinor, currency)} ${currency} available; ${fromMinor(requiredMinor, currency)} ${currency} required.`);
      err.code = "SUPPLIER_FLOAT_INSUFFICIENT";
      err.status = 409;
      throw err;
    }
    return balance;
  },
};

module.exports = { SupplierTreasury };
