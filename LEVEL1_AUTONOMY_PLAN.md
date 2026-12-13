# TAPI — Level 1 Autonomous Engineering Plan

## Authority
Level 1 authorises ordinary, reversible engineering work within the approved TAPI architecture: inspect, implement, refactor, test, document and package source changes without requesting approval for each small decision.

## Guardrails
- Work only in isolated source copies until changes are reviewed and packaged.
- Never expose or request production secrets in chat or source files.
- Use synthetic data and sandbox integrations by default.
- Do not execute real bookings, payments, cancellations, refunds or production deployments.
- Do not apply destructive database tests to a non-disposable database.
- Keep supplier and payment capabilities fail-closed when unverified.

## Workstreams
1. Customer experience: brand system, public site, dashboard, search, checkout UX, trips and responsive mobile UI.
2. Travel infrastructure: supplier adapters, orchestration, offer normalisation and contract tests.
3. Transactions: booking intent, idempotency, outbox, payment/FX abstractions and recovery tests.
4. Intelligence and communications: TAPI Agent, channel abstraction, WhatsApp integration code and human support desk.
5. Operations: CI, reproducible builds, Docker, observability, security checks and release documentation.

## First implementation slice
- Replace the legacy blue UI tokens with the approved TAPI teal/mint palette.
- Add scalable SVG brand mark and wordmark while preserving the supplied raster logo.
- Update app/auth brand references and browser metadata.
- Verify backend syntax/unit suite and frontend API tests.
- Resolve frontend dependency installation and production bundle reproducibility as the next build task.

## Baseline evidence
- Backend syntax: 150 files, 0 failures.
- Backend unit tests: 216 passed.
- Frontend API tests: 9 passed.
- Database integration tests: not run; require an explicitly disposable PostgreSQL database.
- Frontend production bundle: not rebuilt; `web/` has no lockfile and dependency installation was blocked/timed out in this environment.
