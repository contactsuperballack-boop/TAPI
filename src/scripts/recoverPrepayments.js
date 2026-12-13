#!/usr/bin/env node
// Verify uncertain Paystack prepayment transactions and expire unpaid checkout reservations.
// Run with: node src/scripts/recoverPrepayments.js --once
require("dotenv").config();
const db = require("../db");
const { Payments } = require("../repositories");
const { getPaymentProvider } = require("../services/paymentProviderRegistry");
const { findCandidates, recoverOne } = require("../services/prepaymentRecovery");
const { configuredPrepaymentSuppliers } = require("../domain/prepayment");

const LOCK_KEY = 875309006;
const INTERVAL_MS = Number(process.env.PREPAYMENT_RECOVERY_INTERVAL_MS) || 30_000;
const BATCH = Number(process.env.PREPAYMENT_RECOVERY_BATCH) || 50;
const STALE_MINUTES = Number(process.env.PREPAYMENT_RECOVERY_STALE_MINUTES) || 2;
const once = process.argv.includes("--once");
let stopping = false;

async function pass() {
  const provider = getPaymentProvider();
  if (provider.code !== "paystack") throw new Error("Prepayment recovery requires PAYMENT_PROVIDER=paystack.");
  const candidates = await findCandidates({ limit: BATCH, staleMinutes: STALE_MINUTES });
  const summary = {};
  for (const candidate of candidates) {
    if (stopping) break;
    const result = await recoverOne(candidate, { provider, Payments });
    if (["still_pending", "verification_retry", "waiting_for_initialization"].includes(result.action)) {
      await db.query(`UPDATE prepayment_checkouts SET updated_at=now() WHERE id=$1 AND status IN ('initializing','pending')`, [candidate.checkout_id]);
    }
    summary[result.action] = (summary[result.action] || 0) + 1;
    console.log(JSON.stringify({ event: "prepayment_recovery", checkoutId: candidate.checkout_id, bookingId: candidate.booking_id, action: result.action, errorCode: result.errorCode }));
  }
  console.log(JSON.stringify({ event: "prepayment_recovery_pass", candidates: candidates.length, summary }));
}

async function main() {
  if (configuredPrepaymentSuppliers().size === 0) {
    console.log("[prepayment-recovery] disabled: PAY_FIRST_SUPPLIERS is empty");
    await db.pool.end();
    return;
  }
  const lock = await db.pool.connect();
  const { rows } = await lock.query("SELECT pg_try_advisory_lock($1) AS acquired", [LOCK_KEY]);
  if (!rows[0].acquired) { console.log("[prepayment-recovery] another worker holds the lock — exiting"); lock.release(); await db.pool.end(); return; }
  process.on("SIGTERM", () => { stopping = true; });
  process.on("SIGINT", () => { stopping = true; });
  try {
    do {
      await pass();
      if (once || stopping) break;
      await new Promise((resolve) => setTimeout(resolve, INTERVAL_MS));
    } while (!stopping);
  } finally {
    await lock.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => {});
    lock.release();
    await db.pool.end();
  }
}
main().catch((err) => { console.error("[prepayment-recovery] fatal:", err); process.exit(1); });
