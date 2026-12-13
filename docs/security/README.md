# Security, login, data and quality rules

| # | Document | Question it answers |
|---|---|---|
| 1 | [Security rules](01_SECURITY_RULES.md) | What may people type in, where do secrets live, how are passports protected? |
| 2 | [Login rules](02_LOGIN_RULES.md) | Who signs in, for how long, and what can each person see? |
| 3 | [Data rules](03_DATA_RULES.md) | What client data do we keep, why, for how long, and what changes by country? |
| 4 | [Threat map and penetration test](04_THREAT_MAP_AND_PENTEST.md) | Where could someone break in, and how do we test it? |
| 5 | [Lockout and rate limiting](05_LOCKOUT_AND_RATE_LIMITING.md) | How do account lockout and IP limits work together? |
| 6 | [Performance, links and design audit](06_PERFORMANCE_LINKS_DESIGN_AUDIT.md) | What was slow, broken or dated, and what was fixed? |
| 7 | [Checklist status (18 items)](07_CHECKLIST_STATUS.md) | API keys, SQL injection, RLS, logs, IDOR, tampering, git secrets, admin routes, responses, rate limits, sessions, storage, inputs, dependencies, isolation, record access: where does each stand? |

## Commands

| Command | Does |
|---|---|
| `npm run ci` | syntax check plus all unit tests (includes the access, config, lockout, retention and probe tests) |
| `npm run security:check` | scans for committed secrets; with `NODE_ENV=production` also checks the environment |
| `npm run retention` / `-- --apply` | shows / performs deletion of data past its retention period |
| `npm run auth:unlock -- email` | lifts the all-IP lock on one account |
| `npm run pentest:probe -- <url> --i-own-this` | automated black-box security checks against staging |
| `PROBE_A_TOKEN=.. PROBE_B_TOKEN=.. npm run idor:probe -- <url> --i-own-this` | tries to read agency A's records as agency B (add `PROBE_T1_TOKEN`/`PROBE_T2_TOKEN` for two travellers) |
| `npm run security:history` | scans every commit on every branch for secrets |
| `npm run hooks:install` | installs the pre-commit secret scan |
| `npm run deps:check` | offline lockfile checks (registry source, integrity, install scripts); run `npm audit` for vulnerabilities |

## Must do before real customers (P1)

1. Run migrations 001 to 039 and the pay-first, lockout and row-level-security database tests on PostgreSQL 16.
2. Staff second factor; scoped API keys.
3. Run `passports:encrypt`, then drop the legacy plaintext passport column; turn on disk and backup encryption.
4. Decide the AI provider tier (no real traveller data on a free tier) and publish a privacy notice.
5. Run the probe on staging, run `npm audit`, then commission an independent penetration test.
6. Counsel review of retention periods and country rules for each market.
