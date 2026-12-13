#!/usr/bin/env node
// Lift the all-IP lock on one account (support use, after the owner is verified out of band):
//   npm run auth:unlock -- someone@example.com
// Per-IP counters are not touched: they expire by themselves within the hour and are keyed to an address we cannot guess.
require("dotenv").config();
const db = require("../db");
const { createLoginGuard } = require("../services/loginGuard");
const { AuthThrottles } = require("../repositories/authThrottles");
(async () => {
  const email = process.argv[2];
  if (!email || !email.includes("@")) { console.error("Usage: npm run auth:unlock -- <email>"); process.exit(2); }
  await createLoginGuard({ store: AuthThrottles }).clearAccount({ email });
  console.log("Account lock cleared. Counters for individual IP addresses expire on their own.");
  await db.pool.end();
})().catch((e) => { console.error("[unlock] failed:", e.message); process.exit(1); });
