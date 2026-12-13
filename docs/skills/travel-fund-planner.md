# Travel Fund Planner

Plans a trip budget and a savings schedule, and models locked-savings interest, so a traveller can fund a future trip.
It is **planning only**: it cannot move, lock, save or pay money, and it recommends no bank, fund or app.

## Where it lives
| Piece | File |
| --- | --- |
| Calculators (budget, schedule, buckets, yield, check-in) | `src/domain/travelFund.js` |
| Model tool `plan_travel_fund` (read-only) | `src/agent/tools.js` |
| Prompt guidance | `SYSTEM_PROMPT` in `src/agent/agentLoop.js` |
| Tests | `tests/unit/travelFund.test.js` |

## Design rules
1. The model supplies cost **estimates**; code does every total, contribution and interest figure.
2. Budget buffer 10-15% (12% default, 15% when the destination currency differs). Goal is fully funded 14 days before departure.
3. Contributions round **up** so the goal is met. Bucket A matures 6-12 weeks before departure (flights, visas, deposits) and never after the first payment is due; Bucket B matures 7-14 days before departure.
4. Interest uses the APY the traveller gives. With no rate, USD/EUR get a labelled 4-5% illustrative range; any other currency gets no invented rate, the tool asks for one.
5. Output always carries disclaimers: estimates, not advice; verify rate, early-withdrawal penalties and deposit insurance; no product endorsed.
6. The tool name must never contain a money verb (`tests/unit/agentLoop.test.js` enforces this).

## Not built yet (needs product decisions)
- Saving the plan to the trip and the check-in flow in the web app (the `milestoneCheck` calculator is ready; it needs a stored plan: start date, start balance, bucket dates).
- Reminders for Bucket A maturity (use the Phase 4 job queue).
- Any real savings or wallet product: that needs a licensed provider and legal review.

## Original skill text (Claude skill `travel-fund-planner`)
Invoke with `/travel-fund-planner`, or it triggers when the user plans a trip budget, a savings schedule or locked-savings returns. Workflow: (1) gather trip and savings baseline, (2) itemised budget with 10-15% contingency split into upfront and on-trip costs, (3) reverse savings schedule with two locked buckets and a yield projection, (4) follow-up milestone tracking. Guardrails: no product endorsement, FX awareness, never lock funds past the date they are needed.
