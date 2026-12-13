const db = require("../db");
const crypto = require("crypto");
const { fromMinor } = require("../domain/money");

const PrepaymentCheckouts = {
  // Atomically reserve the supplier offer and create the order, payment and checkout envelope.
  // Provider I/O deliberately happens after this transaction commits.
  async create({ agencyId, tripId, tripItemId, approvalId, idempotencyKey, paymentWindowMinutes = 20 }) {
    return db.withTransaction(async (tx) => {
      const findPrior = async () => {
        const { rows } = await tx.query(
          `SELECT pc.*, b.status AS booking_status, o.status AS order_status,
                  p.status AS payment_status, p.provider_ref, p.checkout_url,
                  p.amount AS payment_amount, p.currency AS payment_currency
             FROM prepayment_checkouts pc
             JOIN bookings b ON b.id=pc.booking_id
             JOIN orders o ON o.id=pc.order_id
             JOIN payments p ON p.id=pc.payment_id
            WHERE pc.agency_id=$1 AND pc.idempotency_key=$2 FOR UPDATE OF pc`,
          [agencyId, idempotencyKey]
        );
        const prior = rows[0];
        if (!prior) return null;
        if (prior.trip_id !== tripId || prior.trip_item_id !== tripItemId || prior.approval_id !== approvalId) {
          const err = new Error("Checkout idempotency key was already used for a different trip item or approval.");
          err.code = "IDEMPOTENCY_KEY_REUSED";
          throw err;
        }
        return { ...prior, isNew: false };
      };
      const prior = await findPrior();
      if (prior) return prior;

      const { rows: approvalRows } = await tx.query(
        `SELECT a.*, i.kind, i.status AS item_status, i.offer_id AS item_offer_id,
                i.quoted_price, i.currency AS item_currency, i.trip_id AS item_trip_id,
                t.traveler_id, o.supplier_code, o.price AS live_offer_price,
                o.currency AS live_offer_currency, o.expires_at AS offer_expires_at
           FROM agent_trip_approvals a
           JOIN agent_trip_items i ON i.id=a.trip_item_id AND i.agency_id=a.agency_id
           JOIN agent_trips t ON t.id=i.trip_id AND t.agency_id=i.agency_id
           JOIN offers o ON o.id::text=i.offer_id AND o.agency_id=i.agency_id
          WHERE a.id=$1 AND a.agency_id=$2 AND a.trip_id=$3 AND a.trip_item_id=$4
          FOR UPDATE OF a, i, o`,
        [approvalId, agencyId, tripId, tripItemId]
      );
      const a = approvalRows[0];
      // Two identical requests can both miss the first idempotency lookup. The approval row lock
      // serializes them; after the winner commits, the loser must re-read the checkout it created
      // instead of incorrectly reporting that the now-payment_pending approval has expired.
      const racedPrior = await findPrior();
      if (racedPrior) return racedPrior;
      if (!a) { const err = new Error("Active approval or its offer was not found."); err.code = "APPROVAL_NOT_FOUND"; throw err; }
      if (a.status !== "active" || new Date(a.expires_at) <= new Date()) {
        const err = new Error("Approval is no longer active. Review the current offer and approve it again."); err.code = "APPROVAL_EXPIRED"; throw err;
      }
      if (!a.traveler_id) { const err = new Error("Choose a traveller for this trip before checkout."); err.code = "TRAVELLER_REQUIRED"; throw err; }
      if (a.kind !== "flight") { const err = new Error("Prepayment checkout currently supports flight bookings only."); err.code = "PREPAYMENT_KIND_UNSUPPORTED"; throw err; }
      if (a.item_offer_id !== a.offer_id || Number(a.live_offer_price) > Number(a.approved_price) * (1 + Number(a.tolerance_pct || 0) / 100) + 1e-9 || a.live_offer_currency !== a.currency) {
        const err = new Error("The supplier offer no longer matches the approved offer and price. Request a fresh approval."); err.code = "OFFER_REVALIDATION_REQUIRED"; throw err;
      }
      if (!a.offer_expires_at || new Date(a.offer_expires_at) <= new Date()) {
        const err = new Error("The supplier offer has expired. Search again before payment."); err.code = "OFFER_EXPIRED"; throw err;
      }
      const amountMinor = Number(a.approved_customer_total_minor);
      if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0 || a.approved_customer_currency !== "NGN") {
        const err = new Error("An exact approved NGN customer total is required before checkout."); err.code = "NGN_CUSTOMER_APPROVAL_REQUIRED"; throw err;
      }
      if (a.item_status !== "approved") { const err = new Error("Trip item is not in an approved state for checkout."); err.code = "ITEM_NOT_APPROVED"; throw err; }

      const bookingKey = `prepayment:${approvalId}`;
      const requestHash = crypto.createHash("sha256").update(`${agencyId}:${tripId}:${tripItemId}:${approvalId}:${a.offer_id}:${amountMinor}`).digest("hex");
      const { rows: bookingRows } = await tx.query(
        `INSERT INTO bookings (agency_id, offer_id, type, idempotency_key, supplier_code, traveler_ids,
                              status, request_hash, requires_prepayment, awaiting_payment_until)
         VALUES ($1,$2,$3,$4,$5,ARRAY[$6]::uuid[],'created',$7,true,
                 now() + ($8 || ' minutes')::interval)
         RETURNING *`,
        [agencyId, a.offer_id, a.kind, bookingKey, a.supplier_code, a.traveler_id, requestHash, String(paymentWindowMinutes)]
      );
      const booking = bookingRows[0];
      await tx.query(
        `INSERT INTO booking_state_transitions (booking_id, from_status, to_status, actor, reason)
         VALUES ($1,NULL,'created','system','reserved pending customer prepayment')`, [booking.id]
      );

      const amount = fromMinor(amountMinor, "NGN");
      const orderKey = `prepayment-order:${approvalId}`;
      const { rows: orderRows } = await tx.query(
        `INSERT INTO orders (agency_id, customer_id, status, total_price, currency, supplier_cost,
                             markup_amount, service_fee, tax_amount, idempotency_key)
         VALUES ($1,NULL,'open',$2,'NGN',NULL,0,0,0,$3) RETURNING *`,
        [agencyId, amount, orderKey]
      );
      const order = orderRows[0];
      await tx.query(`UPDATE bookings SET order_id=$2 WHERE id=$1`, [booking.id, order.id]);

      const paymentKey = `prepayment-payment:${approvalId}`;
      const { rows: paymentRows } = await tx.query(
        `INSERT INTO payments (agency_id, order_id, provider, status, amount, currency, idempotency_key)
         VALUES ($1,$2,'paystack','pending',$3,'NGN',$4) RETURNING *`,
        [agencyId, order.id, amount, paymentKey]
      );
      const payment = paymentRows[0];
      const { rows: checkoutRows } = await tx.query(
        `INSERT INTO prepayment_checkouts
           (agency_id, trip_id, trip_item_id, approval_id, booking_id, order_id, payment_id,
            idempotency_key, amount_minor, currency, status, payment_due_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'NGN','initializing',
                 now() + ($10 || ' minutes')::interval) RETURNING *`,
        [agencyId, tripId, tripItemId, approvalId, booking.id, order.id, payment.id, idempotencyKey, amountMinor, String(paymentWindowMinutes)]
      );
      await tx.query(
        `UPDATE bookings SET prepaid_payment_id=$2 WHERE id=$1`, [booking.id, payment.id]
      );
      await tx.query(
        `UPDATE agent_trip_approvals SET status='payment_pending', payment_due_at=$3, payment_id=$4
          WHERE id=$1 AND agency_id=$2 AND status='active'`,
        [approvalId, agencyId, checkoutRows[0].payment_due_at, payment.id]
      );
      await tx.query(
        `UPDATE agent_trip_items SET status='awaiting_payment', booking_id=$3, updated_at=now()
          WHERE id=$1 AND agency_id=$2`, [tripItemId, agencyId, booking.id]
      );
      return { ...checkoutRows[0], booking_status: booking.status, order_status: order.status,
        payment_status: payment.status, payment_amount: payment.amount, payment_currency: payment.currency,
        provider_ref: null, checkout_url: null, isNew: true };
    });
  },

  async updateProviderCheckout(paymentId, { providerRef, checkoutUrl }) {
    return db.withTransaction(async (tx) => {
      const { rows } = await tx.query(
        `UPDATE payments SET provider_ref=COALESCE(provider_ref,$2), checkout_url=COALESCE($3,checkout_url)
          WHERE id=$1 AND status='pending' RETURNING *`, [paymentId, providerRef || null, checkoutUrl || null]
      );
      if (!rows[0]) return null;
      await tx.query(`UPDATE prepayment_checkouts SET status='pending', updated_at=now() WHERE payment_id=$1 AND status='initializing'`, [paymentId]);
      return rows[0];
    });
  },
};

module.exports = { PrepaymentCheckouts };
