# 2. Login rules

Who signs in, how long they stay signed in, and what each person can see.

## 2.1 Who signs in

| Who | How | Gets |
|---|---|---|
| **Traveller** | email and password; self sign-up into the built-in "TAPI Direct" agency | their own trips and details only |
| **Agent** (staff) | invited by an admin by email, sets their own password | everything operational in their agency |
| **Admin** (staff) | same, with the admin role | agent access plus team, API keys and treasury |
| **Agency API key** | `Bearer tapi_...` for developers and back-office tools | **admin-level** access to one agency |
| **Internal service** | `Bearer svc_...` from the server to itself, loopback only | admin-level, for the AI agent's own calls |

Passwords need 10 to 128 characters, not a common password, and must not contain the person's email name or surname. Length is preferred over composition tricks (NIST direction). Email must be verified before a traveller can approve spending.

## 2.2 How long they stay signed in

| Thing | Lifetime |
|---|---|
| Session (all users) | 7 days from sign-in, then must sign in again |
| Session, staff | also ends after **12 hours without activity** (`SESSION_STAFF_IDLE_HOURS`) |
| Sign out | ends that session immediately |
| Password reset or change | **all** sessions for that account end |
| Disabled user, membership or agency | takes effect on the next request |
| Verify-email link | 24 hours, single use |
| Password-reset link | 1 hour, single use |
| Staff invitation link | 7 days, single use |

Session tokens are random, only a hash is stored, and each session records the IP and browser it began from. Tokens are held in the browser's `sessionStorage`, so closing the tab signs the person out.

## 2.3 What each person can see and do

| Area | Traveller | Agent | Admin | API key |
|---|---|---|---|---|
| Own trips, own details, flight and hotel search | yes | yes (all agency trips) | yes | yes |
| Other travellers' trips and details | **no** | yes | yes | yes |
| Orders, raw bookings, operators | **no** | yes | yes | yes |
| Booking requests, attention cases, support desk | no | yes | yes | yes |
| Team (invite, disable), API keys, treasury | no | no | **yes** | yes |
| Approve spending | own trip, verified email, if the agency allows self-booking | for a client, must attest the client's consent | same | no consent step |

How this is enforced: travellers are **deny-by-default**, allowed only the listed endpoints (`src/domain/access.js`, with a guard against `..` and encoded paths); staff-only areas carry a role gate; every query is also filtered by the agency taken from the verified credential, never from the request. The static test `routeAccess.test.js` fails the build if a route is added without authentication, a role gate where required, a rate limit or audit logging.

## 2.4 Account lockout

See `05_LOCKOUT_AND_RATE_LIMITING.md`.

## 2.5 Open items

1. **No second factor.** Admin and agent accounts can change money-moving settings with a password alone. Add TOTP or passkeys for staff first.
2. **API keys are admin-equivalent and unscoped.** A leaked key can do anything an admin can. Add scopes (read-only, search-only, booking) and an expiry default.
3. **No "sign out everywhere" button** for a person who suspects a stolen session (the capability exists server-side).
4. No cap on simultaneous sessions per user; no alert email on a sign-in from a new device.
5. Password breach checking (against a known-leaked list) is not wired in; only a short common-password list is.
