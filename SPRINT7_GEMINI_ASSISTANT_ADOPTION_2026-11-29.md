# Sprint 7 — Gemini assistant adoption (2026-11-29)

## Decision

TAPI's default assistant provider is Google Gemini Developer API Free tier, model `gemini-3.8-flash`. The adapter is provider-neutral and the older Anthropic adapter remains available only when explicitly configured. The Gemini key is server-side only.

Google's current model documentation lists Gemini 3.8 Flash as supporting function calling, structured outputs, and agentic workflows. Google's pricing page lists Free-tier input/output tokens as free, but also states that Free-tier content may be used to improve Google products. Quotas are limited and may vary by project/account.

## Implementation

- Added `src/agent/models/gemini.js`, using the Gemini `generateContent` REST endpoint.
- Implemented provider-neutral history conversion for user, model/function-call, and function-response messages.
- Implemented function declaration conversion, token usage extraction, request timeout, bounded retry for short `Retry-After`, safe error classification, and truncated-function-call rejection.
- Added `AGENT_MODEL_PROVIDER=gemini`, `GEMINI_API_KEY`, and `GEMINI_MODEL` support to `src/agent/modelFactory.js`.
- Default model is `gemini-3.8-flash`.
- Model factory requires `GEMINI_FREE_TIER_DATA_USE_ACKNOWLEDGED=true` before enabling the Free-tier provider. This is an operator acknowledgement only, not customer consent.
- Reduced model-visible traveller profile to home airport and approved travel preferences only. Identity, first name, traveller ID, nationality and loyalty programme details are no longer sent as profile context.
- Preserved the existing free-text identifier redaction, tool allowlist, offer provenance checks and no-money-movement boundary.
- Updated README, setup walkthrough and runbook.

## Privacy and launch conditions

Google's Gemini Developer API pricing page says Free-tier content may be used to improve Google products. The TAPI model adapter therefore must not receive passports, DOB, phone, email, payment data or other sensitive identifiers. The existing free-text redactor is best-effort and does not guarantee removal of every identifier. Before real customer use, add an accurate customer-facing notice and consent/legal basis covering Google/Gemini and Free-tier data use, and complete the privacy review. Use synthetic data during initial provider testing.

## Configuration

```env
AGENT_MODEL_PROVIDER=gemini
GEMINI_API_KEY=<server-side-secret>
GEMINI_MODEL=gemini-3.8-flash
GEMINI_FREE_TIER_DATA_USE_ACKNOWLEDGED=true
AGENT_MAX_TOKENS=4096
AGENT_HTTP_TIMEOUT_MS=25000
AGENT_MODEL_TIMEOUT_MS=45000
```

No key is committed. If the acknowledgement or API key is missing, the assistant remains disabled and the existing route returns its safe unavailable response.

## Validation boundary

Gemini adapter behavior is tested with a scripted fetch; no live API request or key was used. Model quality, account-specific quotas, latency and live function-calling behavior still require a Google AI Studio key and controlled synthetic-data smoke test. PostgreSQL migration execution remains unavailable in the current workspace because neither Docker nor PostgreSQL client/server tools are installed.
