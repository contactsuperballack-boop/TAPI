// Provider-neutral model factory. A provider and its server-side key must be configured;
// unknown providers and unacknowledged Gemini free-tier data use stay disabled.
const cache = new Map();
const crypto = require("crypto");
const fingerprint = (value) => crypto.createHash("sha256").update(String(value || "")).digest("hex");

function getModel(env = process.env) {
  const provider = env.AGENT_MODEL_PROVIDER;
  if (!provider) return null;

  if (provider === "anthropic") {
    const key = `${env.ANTHROPIC_API_KEY ? "k" : "-"}|${env.AGENT_MODEL || ""}|${env.AGENT_MAX_TOKENS || ""}|${env.AGENT_HTTP_TIMEOUT_MS || ""}`;
    if (env === process.env) {
      if (!cache.has(key)) cache.set(key, require("./models/anthropic").create(env));
      return cache.get(key);
    }
    return require("./models/anthropic").create(env);
  }

  if (provider === "gemini") {
    if (env.GEMINI_FREE_TIER_DATA_USE_ACKNOWLEDGED !== "true") return null;
    const key = `${fingerprint(env.GEMINI_API_KEY)}|${env.GEMINI_MODEL || ""}|${env.AGENT_MAX_TOKENS || ""}|${env.AGENT_HTTP_TIMEOUT_MS || ""}`;
    if (env === process.env) {
      if (!cache.has(key)) cache.set(key, require("./models/gemini").create(env));
      return cache.get(key);
    }
    return require("./models/gemini").create(env);
  }

  return null;
}
module.exports = { getModel };
