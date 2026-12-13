# TAPI Offer Selection & Booking Preparation — 21 November 2026

## Scope delivered

- Added a dedicated booking-review sheet for proposed and reselected trip items.
- The review shows the exact stored trip quote, currency and price-provenance label before the approval step.
- Added defensive, allowlisted offer detail summaries for flight and hotel offers. Only fields actually present in the stored offer payload are shown; unknown supplier fields are ignored.
- Added traveller-readiness feedback using the existing traveller profile response. It identifies missing booking fields without exposing passport numbers or other sensitive profile values.
- The review leads to the existing approval sheet. The existing approval route still requires the exact quoted price and currency, and the existing separate Book now action remains unchanged.
- Added a comparison shortlist (up to three offers) to the trip's Find tab. It compares price/currency, the summary, and only available offer-backed detail fields. Offers in different currencies are not converted or totalled.
- Added frontend helper tests for flight/hotel detail summaries.

## Existing controls retained

- No supplier call is made by opening a review or comparison.
- No reservation, booking, payment, cancellation or refund is initiated by selection or review.
- The server's existing approval flow checks the acknowledged quote against the stored trip item.
- The existing booking executor revalidates the offer with the supplier immediately before booking and blocks on a price or availability change. A changed price does not silently proceed; the user must review and approve the new quote.
- Booking still requires a separate explicit action and retains the existing idempotency and ambiguous-outcome safeguards.
- Traveller passport values are never displayed in the new review UI.

## Verification

- Backend syntax check: 150 files, 0 failures.
- Backend unit suite: 216 passed, 0 failed.
- Frontend API/helper suite: 11 passed, 0 failed.
- JSX parser: 15 files, 0 diagnostics (TypeScript JSX parser; not a production bundle).

## Limitations / not verified

- No standalone supplier repricing preview was added. The existing supported revalidation remains at the booking executor boundary; there is no new customer-facing route to reprice and mutate a trip item independently.
- Availability and expiry indicators are only as reliable as explicit fields present in the stored offer payload. The review does not invent an availability guarantee or an expiry time.
- Traveller assignment remains the existing single-traveller trip model; multi-passenger selection is not introduced because the current trip booking contract books one profile party.
- The frontend production bundle was not built: `esbuild` is absent and dependencies were not installed. A `npm test` Jest invocation is also unavailable because Jest is absent in this isolated source package; the backend unit tests were run directly with Node's test runner instead.
- Browser E2E, PostgreSQL integration, supplier sandbox calls and live supplier verification were not run.
- No migrations, production deployments, live bookings or payments were performed.
