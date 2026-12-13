#!/usr/bin/env node
// Retention job. Dry run by default:   npm run retention            (counts only)
//                                      npm run retention -- --apply (deletes; schedule this daily)
require("dotenv").config();
const db = require("../db");
const { createRetentionService } = require("../services/retention");
(async () => {
  const apply = process.argv.includes("--apply");
  const report = await createRetentionService({ db }).run({ apply });
  for (const r of report) console.log(`${apply ? "removed" : "would remove"} ${String(r.rows).padStart(6)}  ${r.label}`);
  await db.pool.end();
})().catch((e) => { console.error("[retention] failed:", e.message); process.exit(1); });
