require("dotenv").config();
const { createWhatsAppInboxWorker } = require("../services/whatsappInboxWorker");


// --loop keeps the worker running (used by docker-compose); without it, one batch is processed and the process exits (cron).
const loop = process.argv.includes("--loop");
const intervalMs = Number(process.env.WHATSAPP_WORKER_INTERVAL_MS) || 3000;
let stopping = false;
process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const worker = createWhatsAppInboxWorker();
  do {
    const result = await worker.processBatch(Number(process.env.WHATSAPP_INBOX_BATCH_SIZE) || 25);
    process.stdout.write(`${JSON.stringify({ claimed: result.claimed, processed: result.processed, failed: result.failed })}\n`);
    if (!loop) { if (result.failed) process.exitCode = 1; break; }
    await sleep(intervalMs);
  } while (!stopping);
})().catch((error) => {
  process.stderr.write(`[whatsapp-inbox] ${String(error.message || "Worker failed")}\n`);
  process.exitCode = 1;
});
