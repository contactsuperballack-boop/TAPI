require("dotenv").config();
const { createDuffelWebhookWorker } = require("../services/duffelWebhookWorker");
const loop = process.argv.includes("--loop");
const intervalMs = Number(process.env.DUFFEL_WEBHOOK_WORKER_INTERVAL_MS) || 3000;
let stopping = false;
process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
(async () => {
  const worker = createDuffelWebhookWorker();
  do {
    const result = await worker.processBatch(Number(process.env.DUFFEL_WEBHOOK_BATCH_SIZE) || 25);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (!loop) { if (result.failed) process.exitCode = 1; break; }
    await sleep(intervalMs);
  } while (!stopping);
})().catch((error) => { process.stderr.write(`[duffel-webhook-inbox] ${String(error.message || "Worker failed")}\n`); process.exitCode = 1; });
