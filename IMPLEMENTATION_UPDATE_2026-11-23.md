# TAPI implementation update — 23 November 2026

## Scope completed in this update

### LetsFG PFS/MCP flight search
- Integrated the supplied `letsfgMcpResults.js`, `letsfgMcpResults.test.js`, and `letsfgMcpFlightAdapter.js` into this build.
- Added strict parsing for the explicit numbered-offer text report format, including offer IDs, prices, currency, route, legs, stops, cabin, baggage and LetsFG offer links.
- Kept structured JSON/`structuredContent` parsing and fail-closed behaviour when results cannot be recognised.
- Changed MCP result polling to `wait_for_all: false`; TAPI remains responsible for polling the persisted search until it settles.
- Changed fallback offer expiry from 20 to 15 minutes, matching the documented PFS offer window. Invalid supplier expiry timestamps are rejected rather than crashing normalisation.
- Preserved the strict search-only MCP allowlist. Booking, payment, stop and cancellation tools remain unreachable through this adapter.

### AI assistant
- Corrected the default Anthropic model ID to `claude-haiku-5-5` and updated the environment template.
- Increased the default model output budget to 4096 tokens for tool-using turns.
- Added explicit server-side setup instructions for the Anthropic key; no key is included in this archive.
- Added a dynamic tool-spec filter: hotel search is not exposed on the default PFS/MCP lane, and remains blocked in sandbox even if the legacy Developer API flag is enabled. Hotel search is only exposed for an explicitly enabled non-sandbox legacy lane with its key configured.
- Updated the agent prompt so it does not imply live hotel search when that tool is unavailable.

## Verification
- `npm run ci`: PASS
- Syntax check: 197 files, 0 failures
- Unit tests: 321 passed, 0 failed
- Tests include the supplied text-result parser fixtures, 15-minute expiry, search-only tool restrictions, model configuration and hotel-tool sandbox gating.

## Not verified in this environment
- No Anthropic API key was supplied/configured, so no live Claude request was made.
- No live LetsFG MCP OAuth connection or supplier tool call was made.
- No PostgreSQL integration/migration run was performed.
- Frontend build/tests were not run because the web dependencies are not installed in this extracted workspace.
- No supplier booking, payment, cancellation, stop or environment switch was attempted.

## Required operator step to enable AI
Set `AGENT_MODEL_PROVIDER=anthropic`, `ANTHROPIC_API_KEY` (server secret only), `AGENT_MODEL=claude-haiku-5-5`, `AGENT_MAX_TOKENS=4096`, and the timeout values shown in `.env.example`, then restart the API. Do not put the key in frontend variables or chat. Open a trip's Assistant panel and send a simple travel-planning prompt. A connected traveller's LetsFG OAuth account is additionally required for live flight search.

## Remaining integration work
1. Capture and retain actual MCP `tools/list` and result samples from an authorised connected account.
2. Verify flight search input/result schemas and real expiry semantics against those samples.
3. Verify passenger field requirements and the actual approval/payment sequence before implementing booking.
4. Confirm whether PFS MCP exposes flight stop/cancel operations; do not infer them from the legacy Developer API.
5. Implement the MCP hotel adapter only after tool schemas and a safe hotel test environment are confirmed.
6. Keep booking scopes disabled until payment ownership, idempotency, approval and reconciliation are signed off.


## Model selection correction

The intended cost-efficient default is Anthropic Claude Haiku 5.5 (`claude-haiku-5-5`), not Sonnet. The Anthropic model adapter default, `.env.example`, README setup instructions, and this update now use the Haiku model ID. The model remains configurable through `AGENT_MODEL`.
