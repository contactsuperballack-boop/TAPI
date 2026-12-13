# TAPI — Setup and Walkthrough

> **Current-source notice (21 November 2026):** this walkthrough is a historical guide from the earlier MVP/Developer API implementation and is not authoritative for current supplier setup or release readiness. Use `README.md` and `GO_LIVE_CHECKLIST.md` for the current PFS OAuth + MCP connection, migrations 001–027, WhatsApp configuration and test status. In particular, do not follow the old Developer API, API-key, unlock, hotel-pay-link or old test-count instructions below. The legacy Developer API adapter is disabled by default.

This guide takes you from the zip file to a running system, then walks one flight booking through the whole lifecycle, including the failure paths this package was built to handle.

> **Read this first: what is and is not proven.**
> Everything below is written from the source code. The 196 backend unit tests and 9 frontend tests passed in the environment this package was built in, and every source file passes a syntax check. **The database-backed test suites, the CI workflows, the migrations (001–021), the HTTP routes and the live LetsFG sandbox have never been executed by the authors** because that environment had no Postgres, no network and no installed dependencies. Treat your first run as the first real test: if something fails, that is information, not a surprise. The honest status per area is in `audits/sprint10-0-gap-matrix.md` and `audits/sprint10-r01-r16-qualification.md`.
>
> **This is not production-ready.** No real payment provider is chosen, hotels are not verified, Tiqwa is a scaffold, and the Sprint 10 release gates are not passed.

---

## 1. What you have

| Piece | What it is |
|---|---|
| API (`src/server.js`) | Node/Express service: flights, hotels, buses, trips, orders, payments (mock provider), accounts, staff fulfilment |
| Workers | `poll:bookings` (resolves async supplier bookings), `outbox:dispatch` (delivers events, triggers settlement), `settle:sweep` (re-drives money actions), `reconcile` (one-shot reconciliation) |
| Web app (`web/`) | React app served at `/app` from `web/dist` (the shipped `dist` is **stale**: rebuild it, see §9) |
| Staff console (`console/`) | Static back-office page served at `/console` |
| CLI (`npm run cli`) | Command-line client for the API |
| MCP server (`npm run mcp`) | Tool interface for AI agents (`src/mcp/`) |
| Database | PostgreSQL, 21 migrations in `src/db/migrations/` |

Suppliers: **LetsFG** (sandbox works without a key), **Tiqwa** (scaffold, every method throws; off by default), a Nigerian domestic scaffold (off). Payments: **mock provider only**.

---

## 2. Prerequisites

- **Node.js 18 or newer** (CI uses 20 and 22). Check: `node -v`
- **PostgreSQL 14+** (CI uses 16), **or** Docker with Compose to run one for you
- `git` (optional), `curl`, `psql` (optional)
- Network access to `https://letsfg.co` for the sandbox smoke test and sandbox flights (the unit tests need no network)

> The zip does **not** contain installed dependencies. In the archives you were given earlier, the `node_modules` folders were empty shells; this package leaves them out entirely. Run `npm ci` (§4).

---

## 3. Unpack

```bash
unzip tapi-mvp-sprint10-7-failure-scenarios.zip
cd tapi-mvp
```

Orientation (the files you will touch most):

```
src/                 API, domain logic, services, workers, migrations
tests/unit/          fast tests, no database needed
tests/*.test.js      Jest suites that need a real Postgres
web/                 React front end (own package.json)
scripts/             check-syntax, passport encryption, LetsFG sandbox smoke
audits/              gap matrix and the R01–R16 qualification report
RUNBOOK.md           operating procedures
GO_LIVE_CHECKLIST.md everything to verify before real money
openapi.yaml         API contract
```

---

## 4. Install and check the code (no database yet)

```bash
npm ci
npm run ci          # syntax check + 216 unit tests; needs no database or network
```

Expected: `syntax: checked ~147 files, 0 failure(s)` then `# pass 216`, `# fail 0`.
If this fails, stop and fix it before going further: it means your Node version or install is off.

---

## 5. Configure

```bash
cp .env.example .env
```

For **local development** the defaults mostly work. Minimum edits:

| Variable | Dev value | Notes |
|---|---|---|
| `DATABASE_URL` | `postgres://tapi:tapi@localhost:5432/tapi` | must match your Postgres (§6) |
| `LETSFG_ENVIRONMENT` | `sandbox` | keep it. Sandbox uses fake data; production is opt-in only |
| `LETSFG_API_KEY` | empty | sandbox search/booking work without one; if you set one it must be valid |
| `TAPI_TOKEN_SECRET` | any long random string | the example value says `change-me-before-prod` |
| `FLIGHT_SUPPLIER_CODE` | `letsfg` | leave as is |
| `TIQWA_ENABLED` | `false` | leave false: the adapter is a scaffold |
| `FX_STATIC_RATES` | optional, e.g. `USD:NGN=1500` | dev/sandbox only; the app refuses it in production |

**Never** set `DISABLE_RATE_LIMIT=true` anywhere that is not a test environment.

**Production** additionally *requires* (the app refuses to start without them): `FIELD_ENCRYPTION_KEYS` and `INTERNAL_SERVICE_TOKEN`. Generate keys with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```

Format for the keys variable: `id:base64key[,olderid:base64key]`; the first is used for new data. In development these are not required.

---

## 6. Start Postgres

**Option A: Docker Compose (simplest, whole stack).** This builds an image and runs Postgres, the migration, the API and three workers:

```bash
docker compose up --build
```

It reads your `.env` and overrides `DATABASE_URL` to point at the compose database. API on `http://localhost:3000`. You can skip §7 (the `migrate` service runs it). The compose file is for local development, not production.

> The `Dockerfile` copies `web/dist`, which is the **stale** build. Rebuild the web app first (§9) if you want the current UI in the container.

**Option B: Postgres only, run Node yourself** (better for learning and debugging):

```bash
docker run -d --name tapi-pg -e POSTGRES_USER=tapi -e POSTGRES_PASSWORD=tapi -e POSTGRES_DB=tapi -p 5432:5432 postgres:16
```

(or point `DATABASE_URL` at any Postgres you already have, **an empty disposable database**).

---

## 7. Migrate and seed

```bash
npm run migrate     # prints "apply <file>" for each of the 21 migrations; a re-run prints "skip ..." for all
npm run seed        # creates a dev agency and prints a dev API key
```

Copy the printed key:

```bash
export TAPI_API_KEY=tapi_test_xxxxxxxx
```

The key is shown **once** and is not recoverable. The seed script is a dev convenience only: do not use it to seed production.

If `migrate` fails, read the error before retrying. Migration 021 (one live booking per offer) fails if your database already holds duplicate live bookings for one offer; that only happens with pre-existing data, not a fresh database.

---

## 8. Run the API and check it

```bash
npm run dev         # auto-restarts on change; or: npm start
```

In another terminal:

```bash
curl -s localhost:3000/healthz      # {"status":"ok"}                 the process is up
curl -s localhost:3000/readyz       # ok only if the database is reachable
```

All business endpoints are under `/v1/...` and need `Authorization: Bearer <token>`. There are three token types: an **agency API key** (`tapi_<env>_…`, acts as admin; this is what `seed` gave you), a **user session** (`tps_…`, from email and password sign-in), and an **internal service token** (`svc_…`, TAPI calling itself).

---

## 9. Optional: build the web app and open the UIs

```bash
cd web && npm ci && npm run build && npm test && cd ..
```

Then with the API running: web app at `http://localhost:3000/app`, staff console at `http://localhost:3000/console`.

`web/` has no lockfile yet, so `npm ci` will fail there; use `npm install` instead and commit the generated `web/package-lock.json`. The shipped `web/dist` was not rebuilt from the current source, so rebuild before judging the UI.

---

## 10. Walkthrough: one flight, end to end (LetsFG sandbox)

You need the API running (§8) and `TAPI_API_KEY` exported. The sandbox returns fake flights; **no real booking or payment is possible**.

### 10.1 Search (asynchronous)

```bash
curl -s -X POST localhost:3000/v1/flights/search \
  -H "Authorization: Bearer $TAPI_API_KEY" -H "Content-Type: application/json" \
  -d '{"origin":"LOS","destination":"LHR","departDate":"2026-12-15","passengers":{"adults":1},"currency":"USD"}'
```

You get `202` with a `searchId` and a `pollUrl`. The search records **which supplier ran it**.

### 10.2 Poll for offers

```bash
curl -s localhost:3000/v1/flights/search/<searchId> -H "Authorization: Bearer $TAPI_API_KEY"
```

Repeat until `"status":"completed"`. Each offer carries an `offerId` (a UUID); copy one.

### 10.3 Book (idempotent)

Every booking needs an `Idempotency-Key` header. Use a fresh value for each *new* booking and the **same** value when retrying.

```bash
curl -s -i -X POST localhost:3000/v1/flights/bookings \
  -H "Authorization: Bearer $TAPI_API_KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: walkthrough-001" \
  -d '{
    "offerId": "<offerId>",
    "passengers": [{"firstName":"Ada","lastName":"Okafor","dateOfBirth":"1990-02-03",
                    "passportNumber":"A12345678","passportCountry":"NG","passportExpiry":"2031-01-01",
                    "nationality":"NG","gender":"f","email":"ada@example.com"}],
    "contact": {"email":"ada@example.com"},
    "sandboxScenario": "success"
  }'
```

What to expect, and why it matters:

- **HTTP 202**, `"status":"processing"`, `"async":true`. The supplier only **accepted** the booking. It is **not ticketed** and there is no PNR yet. TAPI must never tell a traveller "booked" at this point.
- `sandboxScenario` is only accepted because the supplier is in sandbox mode. Against a non-sandbox supplier the request is rejected with a 400 *before* any booking is created.
- **Repeat the exact same request** (same key, same body): you get **HTTP 200** with the existing booking and the supplier is **not** called again. Same key with a *different* body returns an idempotency error.
- **Send a different key for the same offer** while this booking is open: **HTTP 409** `BOOKING_IN_PROGRESS_FOR_OFFER`. One live booking per offer, enforced in code and by the database.

### 10.4 Watch it resolve

```bash
curl -s localhost:3000/v1/flights/bookings/<bookingId> -H "Authorization: Bearer $TAPI_API_KEY"
```

Each `GET` refreshes from the supplier while the booking is open. The booking becomes `confirmed` **only** when the supplier reports completion **and** returns a PNR. If the supplier is unreachable during the refresh you still get the stored state, with `"refreshFailed":true`.

Now start the background worker, which does the same job without any client polling:

```bash
npm run poll:bookings -- --once     # one pass; omit --once to loop every 15 s
```

Output is one JSON line per booking (`booking_polled … action: resolved_confirmed`). A second poller exits immediately (only one may hold the database lock).

### 10.5 Try the other sandbox scenarios

Book again with a **new** offer and a **new** idempotency key, changing `sandboxScenario`. Expected behaviour from the adapter's mapping (verify against the live sandbox, which has not been run):

| Scenario | Expected result |
|---|---|
| `success` | `processing` then `confirmed` with a PNR |
| `needs_attention` | `reconciliation_required`: **never** confirmed, a human owns it |
| `seller_failed`, `payment_declined` | `failed` |
| `price_change`, `extra` | supplier asks a question; answer with `POST /v1/flights/bookings/<id>/answer` |
| `temporarily_unavailable` | ambiguous: `reconciliation_required` |

`POST /v1/flights/bookings/<id>/stop` asks the supplier to stop a booking in progress (LetsFG supports it; other suppliers will return 501 "not supported").

### 10.6 Check what happened in the database

```bash
psql "$DATABASE_URL" -c "select id,status,supplier_booking_id,supplier_reference,submission_key from bookings order by created_at desc limit 5;"
psql "$DATABASE_URL" -c "select booking_id,from_status,to_status,actor,reason from booking_state_transitions order by created_at desc limit 12;"
psql "$DATABASE_URL" -c "select booking_id,event_type,delivered_at,attempts from booking_outbox order by created_at desc limit 10;"
```

Things worth noticing:

- `supplier_booking_id` is the supplier's own id; `supplier_reference` stays **empty until a PNR exists** (it means *evidence*).
- `submission_key` (`tapi-bk-<id>`) was saved **before** the supplier was called; that is what makes a crash recoverable.
- `booking_outbox` rows are written **in the same transaction** as the state change, so no event is lost between "state changed" and "tell someone".

### 10.7 Run the other workers

```bash
npm run outbox:dispatch -- --once    # delivers outbox events; also runs settlement for booking events
npm run settle:sweep -- --once       # re-drives in-doubt money actions, watches authorisations about to lapse
npm run reconcile                    # one-shot reconciliation of ambiguous bookings
```

Each worker takes its own advisory lock (reconcile 875309001, poller 875309002, outbox 875309003, settlement 875309004), so running two copies is safe; the second exits.

---

## 11. Walkthrough: the failure paths (what this package is for)

These are the scenarios the design exists to survive. The **logic** is tested in `tests/unit/failureScenarios.test.js`; the steps below let you see the **real system** do it. Do them against a disposable database and the sandbox.

**A. Duplicate clicks.** Run the booking `curl` from §10.3 five times in parallel with the same key (e.g. `for i in 1 2 3 4 5; do curl … & done; wait`). Expect one `202` and four `200`, and exactly one supplier booking.

**B. The API dies after the supplier accepted (the crash window).**
1. Start the API, post a booking, and kill the process (`kill -9`) in the moment between supplier acceptance and the response (easiest with a breakpoint or a deliberately slow sandbox, `sandboxSpeed: "realistic"`).
2. Restart. The booking is `pending` with a `submission_key` and no `supplier_booking_id`.
3. Wait `SUBMISSION_ORPHAN_AFTER_MINUTES` (default 3), then run `npm run poll:bookings -- --once`.
4. Expect: `submission_orphan … action: escalated` and the booking in `reconciliation_required` with the key in the transition metadata. **The supplier is never asked to book again.** (LetsFG has no verified lookup by key, so a human checks the supplier for that key; see RUNBOOK.md.)

**C. Supplier timeout / DNS failure.** Block the supplier's hostname (e.g. via `/etc/hosts` or a firewall rule) and book. Expect `reconciliation_required`, and a retry with the same key replays instead of booking again.

**D. A booking the supplier says is "completed" but gives no PNR.** It goes to `reconciliation_required`, never `confirmed`. (Covered by unit tests; hard to trigger on demand in the sandbox.)

**E. Money (mock provider only).** Settlement turns booking outcomes into money movement: hold while anything is unresolved; capture only confirmed bookings; void or refund the rest; escalate when a provider cannot do what a mixed outcome needs. The mock provider can inject faults (`injectFault('capture', { definitive: false })` in code) to model timeouts. See `tests/unit/settlement.test.js` for the full table, and RUNBOOK.md ("Money: ledger and settlement") for operations. There is no real payment provider; nothing here moves real money.

---

## 12. Running the tests

| Command | Needs | What it runs |
|---|---|---|
| `npm run ci` | nothing | syntax check + 216 unit tests |
| `npm run test:unit` | nothing | unit tests only |
| `cd web && npm test` | `npm install` in `web/` | 9 frontend tests |
| `TEST_DATABASE_URL=postgres://… npm test` | Postgres | the Jest suites incl. `tests/crashRecovery.db.test.js` and `tests/ledger.db.test.js` |
| `npm run letsfg:sandbox-smoke` | network | live LetsFG sandbox smoke (fake passengers only) |

> **Warning:** the Jest suites **drop and recreate the public schema** of `TEST_DATABASE_URL`. Point it only at a throwaway database, never at anything you care about.

`tests/crashRecovery.db.test.js` and `tests/ledger.db.test.js` were written but **never run**. The other Jest suites predate this work and were also never run by the authors. If some of them fail on your first run, that is expected and valuable: send the failures.

For GitHub CI, push the repo: `.github/workflows/ci.yml` runs unit tests (Node 20/22), a Postgres job (migrate from zero, migrate again must apply nothing, full Jest) and the web build. `sandbox-smoke.yml` is manual and needs a `LETSFG_API_KEY` repository secret.

---

## 13. Command cheat sheet

```bash
npm run migrate                 # apply migrations
npm run seed                    # dev agency + API key (dev only)
npm run dev | npm start         # API
npm run cli -- <command>        # e.g. smoke-test, keys-create, keys-list, order-create
npm run mcp                     # MCP tool server
npm run poll:bookings           # resolve async bookings (lock 875309002)
npm run outbox:dispatch         # deliver events + run settlement (lock 875309003)
npm run settle:sweep            # money re-drive + authorisation expiry watch (lock 875309004)
npm run reconcile               # one-shot reconciliation (lock 875309001)
npm run passports:encrypt       # encrypt/rotate stored passport numbers
npm run check:syntax | ci       # static + unit checks
```

CLI example: `npm run cli -- smoke-test --origin LOS --destination LHR --depart 2026-12-15`.

---

## 14. Troubleshooting

| Symptom | Likely cause |
|---|---|
| `Cannot find module 'express'` (or pg, zod, uuid) | dependencies not installed: run `npm ci` |
| `ECONNREFUSED 5432` / `/readyz` fails | Postgres not running or wrong `DATABASE_URL` |
| Migration fails on 021 | existing duplicate live bookings for an offer; resolve them first |
| App exits at start in production | `FIELD_ENCRYPTION_KEYS` or `INTERNAL_SERVICE_TOKEN` missing |
| `StaticFxProvider … disabled in production` | `FX_STATIC_RATES` set with `NODE_ENV=production`; unset it |
| Search stays `processing` | sandbox slow or network blocked; poll again; check `letsfg.co` is reachable |
| `400 sandboxScenario … only accepted when … sandbox` | supplier is not in sandbox mode; remove the field |
| `409 BOOKING_IN_PROGRESS_FOR_OFFER` | a live booking exists for that offer: wait for it, or use its booking id |
| Poller prints `another poller holds the lock` | another instance is running; that is correct |
| Booking stuck in `reconciliation_required` | a human decision is needed: RUNBOOK.md, "Interrupted submissions" |
| Web UI looks old | `web/dist` is stale: rebuild (§9) |
| Jest suites return 503 on every flight search | a `.env` with `LETSFG_ENVIRONMENT=sandbox` leaking into PFS-mode tests; fixed in `tests/setup.js` (pull the latest package) |
| `429` from the API | per-IP/per-tenant rate limits; `DISABLE_RATE_LIMIT` is for tests only |

---

## 15. Before real money: do not skip

- Run `GO_LIVE_CHECKLIST.md` end to end; the Sprint 10 sections list the manual kill tests, sandbox scenarios and decisions still open.
- The open decisions that block go-live: who pays the supplier; payment provider (and its verified authorise/capture/void/partial-refund capabilities); FX source and buffer; whether an *authorised* payment counts as secured; fee allocation on partial failure; ownership of `capture_failed`; written LetsFG answers on MCP commercial use and on `idempotency_key` replay / lookup.
- Hotels and buses still use the older, **unsafe-by-default** failure classifier; flights use the fail-safe one. Fix before enabling those verticals.
- Gate 1 (resilience qualification) is **not passed**. Required: a green CI run including the database suites, the manual kill tests, a real sandbox run, a load test, supplier-side ledger entries.
- Never commit `.env`; never put real credentials in `docker-compose.yml`.

---

## 16. Where to read more

| Document | Purpose |
|---|---|
| `audits/sprint10-0-gap-matrix.md` | what exists, what is verified, what is missing, by work package |
| `audits/sprint10-r01-r16-qualification.md` | the 16 failure scenarios, tests, honest evidence level, defects found |
| `SPRINT10_0_SUPPLIER_ABSTRACTION.md` | the Sprint 10 changes and how to add a supplier (e.g. Tiqwa) |
| `RUNBOOK.md` | operating the workers, interrupted submissions, ledger, outbox |
| `GO_LIVE_CHECKLIST.md` | verification list before live traffic |
| `openapi.yaml` | API contract (note: 201 vs 202 on booking creation) |
| `README.md` | original MVP scaffold notes and earlier sprint history |

---

## 17. Windows notes

The commands above use bash. On Windows 10/11:

| Task | bash | Windows |
|---|---|---|
| Set the API key | `export TAPI_API_KEY=...` | cmd: `set TAPI_API_KEY=...`; PowerShell: `$env:TAPI_API_KEY="..."` |
| Run curl | `curl ...` | use `curl.exe` in PowerShell (plain `curl` is an alias for something else); JSON needs escaped quotes in cmd, so put the body in a file and use `-d @body.json` |
| Line continuation | `\` | cmd `^`; PowerShell `` ` `` |
| Test database URL | `TEST_DATABASE_URL=... npm test` | cmd: `set TEST_DATABASE_URL=... && npm test`; PowerShell: `$env:TEST_DATABASE_URL="..."; npm test` |
| Kill the API (drill B) | `kill -9 <pid>` | `taskkill /F /PID <pid>` |
| Schedule workers | cron | Task Scheduler running e.g. `npm run poll:bookings -- --once` every minute (production should be Linux) |

- Docker is optional: a native PostgreSQL install (as in your run) works. Docker Desktop is needed only for `docker compose`.
- CI targets Node 20 and 22 and PostgreSQL 16; Node 24 and PostgreSQL 18 are not in the CI matrix. They have worked in a real run, but a surprise there is not impossible.
- Paths in `.env` must use forward slashes or be absolute; do not wrap values in quotes unless you mean them.

---

## 18. Turn on the assistant (Gemini Free tier)

The chat route (`POST /v1/trips/:tripId/messages`) and the Assistant tab already existed and answered 503 until a model was configured. The provider-neutral adapter now supports Google Gemini, selected as the default TAPI assistant provider.

1. Create a Gemini API key in [Google AI Studio](https://aistudio.google.com/api-keys) and add to `.env` (server-side only):
   ```
   AGENT_MODEL_PROVIDER=gemini
   GEMINI_API_KEY=...
   GEMINI_MODEL=gemini-3.8-flash
   GEMINI_FREE_TIER_DATA_USE_ACKNOWLEDGED=true
   ```
   Google states that Free-tier content may be used to improve Google products. This flag is only an operator acknowledgement; complete the customer privacy notice and consent work before real customer conversations. Use synthetic data for integration testing and do not send passports, contact/payment details or other sensitive identifiers.
2. Restart the API. In the web app, open a trip, then the **Assistant** tab: the "not switched on" banner disappears.
3. Or from the command line (create a trip, then talk to it):
   ```bash
   curl -s -X POST localhost:3000/v1/trips -H "Authorization: Bearer $TAPI_API_KEY" -H "Content-Type: application/json" -d '{"title":"Lagos summit"}'
   curl -s -X POST localhost:3000/v1/trips/<tripId>/messages -H "Authorization: Bearer $TAPI_API_KEY" -H "Content-Type: application/json" \
     -d '{"message":"Find me a flight from ABV to LOS on 2026-11-30 and a comfortable hotel near the venue"}'
   ```
   Flight and hotel results need the LetsFG sandbox working (§10). With no supplier, the assistant's searches fail and it will say so.

What it can and cannot do (enforced in code, tested in `tests/unit/assistant.test.js`):

| It can | It cannot |
|---|---|
| search flights and hotels, read saved preferences, **propose** an item to the trip | book, pay, approve, cancel: those tools do not exist, and an unknown tool name is refused |
| propose only offers it was actually shown (this turn or an earlier turn of the same trip) | see passport, date of birth, phone, email, surname, customer identifiers or loyalty account numbers |
| quote prices (always labelled as estimates) | change a price: a proposal takes the price from the search result, and the traveller approves the price in the app |

Guardrails in the route: free text is redacted before it is stored or sent (emails, phone/card-like numbers, passport-like tokens); supplier text is clamped to 200 characters; one assistant turn per trip at a time (409 `AGENT_BUSY` otherwise); daily message limits per trip and per agency (429 `AGENT_LIMIT_REACHED`); usage is logged as counts only (`agent_turn` events with token numbers, never message content).

What is **not** done: no token or money budget (only message-count limits), no streaming, the busy-lock is in-process (needs a shared lock with more than one API instance), redaction is data minimisation not a guarantee, and nothing has been run against the live Gemini API: the first synthetic-data conversation is the real provider smoke test. Google states that Free-tier content may be used to improve Google products. TAPI minimizes model context and redacts obvious identifiers, but redaction is not a guarantee; complete the customer-facing privacy notice, consent/legal-basis and data-processing review before real users (GO_LIVE_CHECKLIST.md).
