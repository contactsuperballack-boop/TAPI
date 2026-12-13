require("dotenv").config();
const { createWhatsAppMessageWorker } = require("../services/whatsappMessageWorker");
const { createHumanSupportService } = require("../services/humanSupportService");
const { createConversationRouter } = require("../services/conversationRouter");
const { createWhatsAppOutbound } = require("../services/whatsappOutbound");
const { createWhatsAppAgentAdapter } = require("../services/whatsappAgentAdapter");


// --loop keeps the worker running (used by docker-compose); without it, one batch is processed and the process exits (cron).
const loop = process.argv.includes("--loop");
const intervalMs = Number(process.env.WHATSAPP_WORKER_INTERVAL_MS) || 3000;
let stopping = false;
process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const support = createHumanSupportService();
  const outbound = createWhatsAppOutbound();
  const agent = createWhatsAppAgentAdapter({ outbound });
  const router = createConversationRouter({ supportService: support, invokeAgent: agent.invokeAgent });
  const worker = createWhatsAppMessageWorker({ conversationRouter: router });
  do {
    const result = await worker.processBatch(Number(process.env.WHATSAPP_MESSAGE_BATCH_SIZE) || 25);
    process.stdout.write(`${JSON.stringify({ claimed: result.claimed, processed: result.processed, deferred: result.deferred, failed: result.failed })}\n`);
    if (!loop) { if (result.failed) process.exitCode = 1; break; }
    await sleep(intervalMs);
  } while (!stopping);
})().catch((error) => {
  process.stderr.write(`[whatsapp-message-worker] ${String(error.message || "Worker failed").slice(0, 180)}\n`);
  process.exitCode = 1;
});
