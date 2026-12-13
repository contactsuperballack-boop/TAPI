# TAPI Customer Discovery Sprint — 21 November 2026

## Scope delivered

- Added an authenticated `#/discover` workspace for flight and hotel discovery.
- Added Discover navigation for traveller and staff workspaces without removing existing navigation.
- Flight search captures origin/destination IATA codes, departure/optional return dates and adult count.
- Hotel search captures destination, check-in/check-out, rooms and adult count.
- Uses the existing `createApi().searchFlights()` and `searchHotels()` methods and existing polling endpoints. No new backend search contract was invented.
- Results can be sorted by price or supplier name and show the offer details exposed by the current normalized offer payload.
- Users can add an offer to an existing trip through the existing `POST /v1/trips/:tripId/items` contract.
- Adding an offer is clearly distinguished from booking. The existing explicit approval and booking lifecycle remains unchanged.
- Added loading, empty, error and add-to-trip states; handles session expiry by returning through the existing sign-out handler.
- Added hotel search request coverage to the frontend API tests.
- Corrected a false-negative source-checkout test: `web/dist` is a generated artifact created by the web build job, not a committed source directory.

## Verification

- Backend syntax: 150 files checked, 0 failures.
- Backend unit tests: 216 passed, 0 failed.
- Frontend API tests: 10 passed, 0 failed.
- JSX parser: 15 files parsed, 0 diagnostics (TypeScript compiler JSX parser; not a production bundle).

## Not verified / not performed

- Production frontend bundle: not built; `esbuild` is not installed and package registry access was not available in this execution environment.
- Browser end-to-end tests: not run.
- PostgreSQL integration tests or migrations: not run.
- No supplier calls, live bookings, payments, cancellations, or production deployments were made.

## Known product / supplier limitations

- The search UI only exposes fields supported by the current TAPI search API contract. Advanced cabin, child/infant, hotel amenities and map filters are not added because the current customer API wrapper does not expose them.
- Hotel adapter documentation in the codebase marks several LetsFG hotel endpoints as unverified and blocks hotel use in sandbox. This UI does not change that integration status; real results depend on an enabled and verified supplier configuration.
- Supplier labels are shown only when the offer payload supplies one; no supplier identity is fabricated.
- Search prices are indicative. A selected offer is only proposed to a trip; the existing recheck/approval workflow remains required before booking.
