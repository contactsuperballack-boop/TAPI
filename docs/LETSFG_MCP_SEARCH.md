# Flight search through LetsFG's MCP service (search-only)

**Status:** built and unit-tested against ASSUMED result shapes. Never run against the real LetsFG service. The first real search is the real test.

## What it does
- Find flights screen -> `POST /v1/flights/search` -> the `letsfg_mcp` supplier -> MCP tool `search_flights` (returns a `search_id`) -> the screen polls -> MCP tool `get_flight_results` (offers) -> offers are normalised into TAPI's offer shape and stored like any other supplier's.
- It uses **the signed-in person's own LetsFG connection** (My details -> Connect LetsFG). A traveller searches with their account; a consultant connects theirs to search for travellers. An agency API key has no person behind it and cannot search through MCP.
- Offers carry LetsFG's own `link` for the offer (kept only if it is an https letsfg.co page) so a consultant can book through the supplier's page in the concierge pilot.

## What it deliberately cannot do
- Book, hold, pay, cancel, or answer supplier questions. The adapter only ever calls `search_flights`, `get_flight_results` and `find_airports`; any other tool name is refused in code, and the source never names a booking or payment tool. The booking route refuses search-only suppliers **before** creating any record. Booking scopes are not requested.
- Hotels are not wired (hotel search needs a payment method on the LetsFG account).

## First run (about 5 minutes)
1. Pull this package, set nothing new (the default supplier is `letsfg_mcp`), restart the API.
2. My details -> **Capture sample search** (a read-only LOS->LHR search 45 days out on your own connection; nothing is booked or charged). Copy the JSON box and send it to the developers.
3. Find flights: search LOS -> LHR. Either offers appear, or you get `MCP_RESULT_UNRECOGNISED` ("TAPI could not read the result"). The second outcome is expected if LetsFG's real result shape differs from the assumed ones; the captured sample lets the parser be corrected in one step. Nothing is ever booked in either case.

## Known limits
- Result shape is assumed (inputs are documented, outputs are not). See `src/services/letsfgMcpResults.js`.
- A poll waits up to ~20 s inside one request (`wait_for_all`); fine for a pilot, revisit under load.
- Each MCP call opens a fresh connection; no result caching.
- Search results belong to the person who started the search (the reference embeds the user id); another user polling it is refused.
- Prices are estimates until a consultant confirms with the supplier; no revalidation call exists on this connection.
