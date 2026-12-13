# TAPI Sprint 7 working copy: pilot-readiness gap matrix (2026-11-30)

Basis: static inspection plus `npm run ci` (403/403 unit tests incl. 3 new) and 16/16 web API tests.
Not runnable in the inspection workspace: PostgreSQL, Jest, esbuild/web build, any live provider call.

Legend: DONE = code present and unit-tested | CODE = code present, unproven externally | OPEN = not done / business gate

| # | Area | State | Evidence / gap | Needed to close |
|---|------|-------|----------------|-----------------|
| 1 | Migrations 001-037 on clean PostgreSQL 16 | CODE | Static chain checks pass; 037 merges the overlapping status CHECKs; new test confirms every status the code writes is allowed | Run `npm run migrate` twice on PG16 (CI job exists); confirm second run applies nothing |
| 2 | Pay-first DB tests (idempotency, rollback on expired offer, cross-item key reuse) | CODE | `*.db.test.js` exist; lock-order fix present in `prepaymentCheckouts.js` | Green run in PG16 CI on the release commit |
| 3 | Checkout concurrency | CODE | Idempotency lookup repeated under row lock | Concurrent-request test passing on real DB |
| 4 | Gemini assistant (`gemini-3.8-flash`) | CODE | Scripted-fetch tests only; PII boundary limits model-visible profile to homeAirport + preferences; tool allowlist excludes approve/book/pay/refund/cancel | Live smoke test with synthetic data; measure latency, quota, function-call behaviour |
| 5 | Gemini Free-tier data use | OPEN (legal) | Operator flag is not customer consent | Customer-facing privacy notice, legal-basis review, or move to a paid/no-training tier before real traveller data |
| 6 | Paystack NGN collection | CODE | Verify + webhook + async refunds implemented | Test keys, whsec secret, rehearse checkout, webhook replay, refund lifecycle |
| 7 | FX production rate source | OPEN | Static rates refused in production; no source chosen | Select source; define freshness, outage behaviour, reconciliation |
| 8 | Duffel test-mode booking + webhooks | CODE | Adapters, signature checks, cancellation quote/confirm built | Real test-token search/order, sanitised fixtures, webhook redelivery/out-of-order rehearsal |
| 9 | Duffel live | OPEN (business) | Locked in registry | Nigerian entity eligibility, Balance funding route, route coverage, commercial terms, idempotency semantics |
| 10 | Supplier treasury / float | CODE | Append-only registers; no assumed Duffel balance API | Float thresholds, top-up approvers, per-booking reconciliation |
| 11 | Commercial policy | OPEN | Markup, service fee, FX buffer default to zero | Approve policy; decide charge-first vs hold-then-pay |
| 12 | Multi-supplier discovery | CODE | Fan-out, partial failure isolation, per-supplier provenance | Concurrent LetsFG MCP + Duffel run with real credentials |
| 13 | Web UI | CODE | Child/infant age inputs added to search form 2026-11-30, not yet built or browser-tested | Run production build; browser/device and accessibility pass |
| 14 | WhatsApp channel + support desk | CODE | Signature, durable inbox, routing, no-resend tests | Meta sandbox rehearsal; template approval; opt-in/consent copy |
| 15 | Ops hardening | OPEN | Runbook exists | TLS, CORS allowlist, trusted proxy, rate-limit store, monitoring, backup/restore rehearsal, secret rotation |
| 16 | Release flags | DONE | `PAY_FIRST_SUPPLIERS` empty by default; Duffel live locked | Keep until items 1, 2, 5, 8, 9 are evidenced |
| 17 | Docs accuracy | DONE | Launch-sprint doc corrected to 001-037 | Keep in step with future migrations |

## Suggested order
1. PG16 CI green on release commit (items 1-3). Everything else depends on it.
2. Install deps, web build, run the 16 + unit suites in CI (items 13 partial).
3. Synthetic-data Gemini smoke test (4) in parallel with legal review (5).
4. Paystack and Duffel test rehearsals (6, 8, 12).
5. Business gates (7, 9, 10, 11) in parallel; none are code work.
6. Add child/infant age UI, then browser/device acceptance (13).
7. Ops rehearsal and monitoring (15), then controlled pilot.
