# Sprint 9.1 — LetsFG Contract Alignment

## Implemented
- Added explicit `LETSFG_ENVIRONMENT=sandbox|production` configuration.
- Updated Developer API flight search to the documented `/developers/api/v1/sandbox/flights/search` endpoint in sandbox and `/developers/api/v1/flights/search/async` in production.
- Sandbox search is synchronous; its normalized result snapshot is stored in `searches.supplier_search_ref`, so TAPI's existing poll endpoint can retrieve results after a process restart.
- Updated location lookup to the documented `/flights/locations/{query}` endpoint.
- Added a fail-closed booking gate: booking is not yet enabled because the existing TAPI traveller model omits several supplier-required fields and the UI does not yet handle booking questions. The current TAPI booking state machine must be extended before wiring the documented sandbox booking/status/answer/stop lifecycle. Production booking is disabled.
- Hotel calls fail closed when `LETSFG_ENVIRONMENT=sandbox`; the current LetsFG documentation does not define a hotel sandbox.
- Added the supplied TAPI logo to the frontend shell, sign-in screen and favicon.

## Important limitations
- This is a contract-alignment code slice, not proof of live connectivity. No API key was supplied to the runtime, and no request was sent to LetsFG.
- Sandbox flight search is implemented; end-to-end booking remains gated because the current TAPI traveller schema does not yet collect all supplier-required passenger fields (passport issue/expiry, phone country, address, etc.) and booking questions need an interaction workflow.
- The adapter currently maps core offer fields conservatively and retains the raw supplier offer in the persisted payload for later field-level reconciliation.
- Production flight search remains opt-in and requires a current key/account state. Do not set `LETSFG_ENVIRONMENT=production` until the sandbox suite and payment readiness checks are complete.
- Hotel API remains unverified and is intentionally blocked in sandbox to avoid accidental live hotel search/booking calls.

## Configuration
Copy `.env.example` to `.env`, set `LETSFG_API_KEY` locally, and retain `LETSFG_ENVIRONMENT=sandbox`. Do not paste the key into chat or commit `.env`. The sandbox accepts no key, but rejects an invalid key if one is supplied.

## Next acceptance gate
1. Run unit and full test suites.
2. Start the API with sandbox config and perform a real sandbox search.
3. Inspect actual returned offer fields and reconcile normalization.
4. Expand traveller data and implement booking questions before enabling sandbox booking from the UI.
5. Confirm hotel API behaviour separately; no hotel sandbox is currently documented.
