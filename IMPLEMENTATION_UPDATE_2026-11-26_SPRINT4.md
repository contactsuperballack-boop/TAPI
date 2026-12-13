# Implementation update — Sprint 4

Sprint 4 adds development-only NGN FX quoting, exact quote-bound trip approvals, supplier-side ledger records, a supplier float register and an opt-in pre-booking float guard. The traveller approval sheet now obtains and displays the NGN customer total for foreign-currency offers before the traveller can approve.

The build intentionally does not select a PSP or production FX source. Customer checkout remains on the existing mock provider and is not enabled for real collections. Production FX quoting fails closed. Duffel's live mode remains disabled.

See `docs/SPRINT4_NGN_FX_TREASURY_IMPLEMENTATION.md` for endpoints, configuration, acceptance boundaries and outstanding external validation.

Validation: `npm run ci` passed — 216 source syntax checks and 353 unit tests. PostgreSQL migration 031 and the web bundle still require external environment validation.
