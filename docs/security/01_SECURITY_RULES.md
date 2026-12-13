# 1. Security rules

Three rules: nothing typed in is trusted, passwords and keys stay out of the code, passports are encrypted.
Each rule says what the code does today, what enforces it, and what is still open.

## 1.1 What people type in

**Rule: every value from a browser, phone, webhook or supplier is untrusted until checked.**

| What | How it is handled | Enforced by |
|---|---|---|
| Size | JSON bodies capped at 100 KB; webhook bodies at 1 MB | `src/app.js` |
| Length and type | each route accepts a string only if it is within a set length (passwords 128, names 80, email 200, tokens 200); anything else becomes empty and fails validation | `str()` helpers in `src/routes/*.js`, `src/validation/schemas.js` |
| Database | every query uses numbered placeholders (`$1`), never string joining | tripwire test `routeAccess.test.js` ("no route file builds SQL by concatenating request data") |
| Output in the browser | React escapes everything; there is no `innerHTML`, `dangerouslySetInnerHTML` or `eval` in `web/src` | checked by search during the 2026-12-07 audit |
| Errors | one error format; no stack traces, no raw supplier messages; malformed JSON answers 400, oversize 413, bad id format 400 | `src/middleware/errorHandler.js` |
| Webhooks | the sender's signature is verified over the exact bytes before anything is read (WhatsApp, Duffel, payments) | tripwire test `routeAccess.test.js` |
| The AI assistant | text from travellers or suppliers cannot make it book, pay, cancel or refund: those tools are not in its allowlist, and it receives no personal data | `src/agent/`, `piiBoundary.js` |
| Money values | prices and amounts are computed on the server from stored offers, never taken from the browser | pay-first booking code |

**Open:** a schema check for every route's body (today each route validates by hand; the central `schemas.js` covers part). Worth doing before the penetration test.

## 1.2 Passwords and keys stay out of the code

**Rule: no secret in the repository, in a log, or in an error message.**

- Secrets live in environment variables set from the host's secret manager. `.env` and `.env.*` are git-ignored (`.env.example` is the only exception and contains no real values).
- `npm run security:check` scans every source file for key shapes (Paystack, Duffel, AWS, Google, Slack, TAPI keys, private keys, database URLs with passwords) and **fails the build** on a hit. It never prints the secret it found. It found nothing in this tree.
- **In production the server refuses to start** on an unsafe setup (`src/config/productionChecks.js`): missing database URL, missing or malformed field-encryption key, service token under 32 characters, non-https public URL, wildcard CORS, test switches left on (`DISABLE_RATE_LIMIT`, `LOGIN_GUARD_DISABLED`), payment or supplier tokens without their webhook secrets, a Paystack test key with live payments. Warnings cover proxy hops, mail and per-instance rate limits. Messages name the setting, never the value.
- API keys and sessions are stored only as hashes. Users' passwords are scrypt hashes (N=2^15, per-user salt).
- Rotation: field-encryption keys rotate through a key ring (see 1.3). Other secrets: set the new value, redeploy, revoke the old one at the provider.

**Open:** add `security:check` to the CI pipeline and the deploy step; add a pre-commit hook; decide who owns secret rotation and how often.

## 1.3 Passports are encrypted

**Rule: a passport number is unreadable in the database, in backups, in logs and in the admin screens.**

- **Encryption:** AES-256-GCM, a fresh random IV per value (`src/services/fieldCrypto.js`).
- **Bound to its owner:** the traveller's id is part of what GCM authenticates, so a ciphertext copied to another row or altered fails to decrypt.
- **Key ring:** `FIELD_ENCRYPTION_KEYS="2026a:<key>,2025b:<key>"`. Add a key, make it current, re-encrypt (`npm run passports:encrypt -- --rotate`), retire the old one. Keys are 32 random bytes and never committed.
- **Where it is opened:** only when a booking needs the full number. Lists and profile pages show `••••••567` from a stored last-four field and never decrypt.
- **Never sent to the AI assistant.** The pay-first and webhook payloads that contain personal data are encrypted too.
- **Retention:** removed 180 days after the last trip ends (see data rules).

**Open (do before launch):**
1. A legacy plaintext column `travelers.passport_number` still exists. The app no longer writes it, but old rows may hold plaintext until `npm run passports:encrypt` has run. Run it, confirm no plaintext remains, then drop the column in a new migration.
2. Keys come from environment variables. For stronger protection, hold them in a managed key service so the application never sees a raw key at rest.
3. Database and backup disk encryption must be switched on at the host.
