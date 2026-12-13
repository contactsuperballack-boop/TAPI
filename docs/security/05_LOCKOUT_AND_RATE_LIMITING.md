# 5. Account lockout together with IP rate limiting

## How the two layers work together

```
request -> [1] global per-IP bucket (60 burst, 2/s)  -> [2] sign-in per-IP bucket (10 burst, 0.1/s)
        -> [3] per-email bucket (20 burst, 20 per 10 min)  -> [4] LOCKOUT GUARD (counts failures, remembers across restarts and instances)
        -> password check -> success clears the counters / failure adds to them
```

Layers 1 to 3 smooth bursts and cost almost nothing. Layer 4 is new: it counts **failed** sign-ins in the database and locks.

## Lockout rules (`src/services/loginGuard.js`)

| Counter | What it watches | Locks after | Lock lasts | Stops |
|---|---|---|---|---|
| email + IP | one email from one address | 5 failures in 15 min | 15 min | guessing from one machine |
| email, any IP | one email from everywhere | 15 failures in 60 min | 30 min | a spread-out guess at one account |
| IP, any email | one address across emails | 30 failures in 15 min | 15 min | credential stuffing |

- **Repeat offenders wait longer**: each new lock doubles, up to 24 hours; a day of quiet forgets earlier locks.
- **No account enumeration**: unknown emails are counted and locked exactly like real ones, the response is identical, and the guard runs *before* any password work. (The previous per-user lock answered "too many attempts" only for real accounts, which revealed which emails exist. That is fixed.)
- **Limits lockout abuse**: an attacker typing wrong passwords for someone else's email only locks *their own* address pair. The all-IP lock does not apply to an address that signed in successfully to that account in the last 30 days, so the real owner still gets in. A password reset by email clears the account lock.
- **Privacy**: counters are keyed by SHA-256 of the email and IP (optionally peppered with `LOGIN_GUARD_PEPPER`), so neither is stored readable.
- **Responses**: `429` with `Retry-After`, in the standard error format.
- **Per-email limits on email-sending routes**: 3 sign-up and 3 reset emails per hour per address, so the endpoints cannot flood someone's inbox from many IPs.
- **Persistent**: state is in Postgres (`auth_throttles`, migration 038), so it survives restarts and works across instances. The in-memory IP buckets are per instance until a shared store is configured.

## Operating it

- **Unlock an account** after verifying the owner by another channel: `npm run auth:unlock -- person@example.com` (clears the all-IP lock; single-IP counters expire within the hour).
- **Tune** the numbers in `DEFAULT_POLICY` (one place). Production refuses to start with `LOGIN_GUARD_DISABLED=true`.
- **Cleanup**: the retention job removes idle counters after 7 days.

## Not covered / open

- API-key and session-token guessing is limited only by the global per-IP bucket; those secrets are 256-bit random values, so guessing is not practical, but a failure-based IP block there would add depth.
- The guard has unit tests against an in-memory store. The Postgres store (`src/repositories/authThrottles.js`) has **not** been run against a real database here; add it to the PostgreSQL CI run and watch the first concurrent-failure test.
- Behind a load balancer, set `TRUST_PROXY` correctly: if it is wrong, an attacker can fake the IP the limiter and lockout see.
- Lockout can still inconvenience a person on a shared network (office, mobile carrier). The trusted-address rule and password reset are the escape routes; consider a CAPTCHA step after 3 failures if support sees this often.
