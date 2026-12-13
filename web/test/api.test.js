import test from "node:test";
import assert from "node:assert/strict";
import { createApi, ApiError } from "../src/api.js";
import { formatMoney, totalsByCurrency, budgetState, describeLeg, describeItem, priceLabelMeta, itemStatusMeta, minutesLeft, dateRange, bookingDetailRows, journeyGuidance, journeyProgress } from "../src/format.js";

function fakeFetch(routes) {
  const calls = [];
  const f = async (url, opts) => {
    calls.push({ url, opts });
    const key = `${opts.method} ${url}`;
    const r = typeof routes[key] === "function" ? routes[key](calls.filter((c) => c.url === url).length) : routes[key];
    if (!r) return { ok: false, status: 404, json: async () => ({ code: "NOT_FOUND", title: "Not found" }) };
    return { ok: r.status ? r.status < 400 : true, status: r.status || 200, json: async () => r.body };
  };
  return { f, calls };
}

test("api: bearer key on every call; non-2xx becomes ApiError with TAPI's code and detail", async () => {
  const { f, calls } = fakeFetch({ "GET /v1/trips": { body: { trips: [{ id: "t1" }] } }, "POST /v1/trips": { status: 400, body: { code: "VALIDATION_ERROR", title: "Invalid request", detail: "title is required" } } });
  const api = createApi({ apiKey: "k1", fetchImpl: f });
  assert.deepEqual(await api.listTrips(), [{ id: "t1" }]);
  assert.equal(calls[0].opts.headers.Authorization, "Bearer k1");
  await assert.rejects(api.createTrip({}), (e) => e instanceof ApiError && e.status === 400 && e.code === "VALIDATION_ERROR" && /title is required/.test(e.message));
});

test("api: network failure is a friendly error, not a raw TypeError", async () => {
  const api = createApi({ apiKey: "k", fetchImpl: async () => { throw new TypeError("fetch failed"); } });
  await assert.rejects(api.listTrips(), (e) => e.code === "NETWORK" && /Could not reach/.test(e.message));
});

test("api: approve sends exactly the price on screen; book carries a stable idempotency key per approval", async () => {
  const { f, calls } = fakeFetch({ "POST /v1/trips/t1/items/i1/approve": { status: 201, body: { approvalId: "a1" } }, "POST /v1/trips/t1/items/i1/book": { status: 202, body: { bookingId: "b1" } } });
  const api = createApi({ apiKey: "k", fetchImpl: f });
  await api.approve("t1", { id: "i1", quoted_price: "500.00", currency: "USD" });
  assert.deepEqual(JSON.parse(calls[0].opts.body), { confirm: true, acknowledgedPrice: 500, currency: "USD" });
  await api.book("t1", "i1", "a1"); await api.book("t1", "i1", "a1");
  assert.equal(calls[1].opts.headers["Idempotency-Key"], "ui-book-a1");
  assert.equal(calls[2].opts.headers["Idempotency-Key"], "ui-book-a1");
});

test("api: multi-supplier flight search polls group results and preserves supplier statuses", async () => {
  const mk = (statuses) => { let n = 0; return fakeFetch({
    "POST /v1/flights/search/multi": { status: 202, body: { groupId: "g1", status: "processing" } },
    "GET /v1/flights/search/multi/g1": () => ({ body: { status: statuses[Math.min(n++, statuses.length - 1)], offers: [{ offerId: "o1", supplierCode: "duffel" }], suppliers: [{ supplier: "letsfg_mcp", status: "completed" }, { supplier: "duffel", status: "failed" }] } }),
  }); };
  const p = { origin: "abv", destination: "lhr", departDate: "2026-12-10", adults: 1 };
  let { f, calls } = mk(["processing", "completed"]);
  const r = await createApi({ apiKey: "k", fetchImpl: f, sleep: async () => {} }).searchFlights(p);
  assert.equal(r.offers[0].offerId, "o1");
  assert.equal(r.suppliers[1].status, "failed");
  assert.equal(JSON.parse(calls[0].opts.body).origin, "ABV");
  ({ f } = fakeFetch({
    "POST /v1/flights/search/multi": { status: 202, body: { groupId: "g1" } },
    "GET /v1/flights/search/multi/g1": { body: { status: "failed", offers: [], suppliers: [] } },
  }));
  await assert.rejects(createApi({ apiKey: "k", fetchImpl: f, sleep: async () => {} }).searchFlights(p), (e) => e.code === "ALL_SUPPLIERS_FAILED");
  ({ f } = mk(["processing"]));
  await assert.rejects(createApi({ apiKey: "k", fetchImpl: f, sleep: async () => {}, maxPolls: 3 }).searchFlights(p), (e) => e.code === "SEARCH_TIMEOUT");
});

test("totals never mix currencies and skip cancelled/failed items", () => {
  const t = totalsByCurrency([{ quoted_price: "500", currency: "USD", status: "approved" }, { quoted_price: "200", currency: "USD", status: "proposed" }, { quoted_price: "999", currency: "USD", status: "cancelled" }, { quoted_price: "100", currency: "EUR", status: "proposed" }]);
  assert.deepEqual(t, { USD: 700, EUR: 100 });
  const b = budgetState({ budget: "600", currency: "USD" }, t);
  assert.equal(b.over, true); assert.equal(b.mixedCurrency, true); assert.equal(b.left, -100);
  assert.equal(budgetState({ budget: null, currency: null }, t), null);
});

test("unknown price labels and statuses fail safe (unverified / neutral), never 'confirmed'", () => {
  assert.equal(priceLabelMeta("made-up").text, "Unverified price");
  assert.equal(priceLabelMeta(undefined).tone, "muted");
  assert.equal(itemStatusMeta("weird").text, "weird");
  assert.notEqual(itemStatusMeta("reconciliation_required").tone, "ok");
});

test("describeLeg copes with unknown supplier shapes without throwing", () => {
  assert.equal(describeLeg(null), null);
  assert.equal(describeLeg({ foo: 1 }), null);
  assert.match(describeLeg({ origin: "ABV", destination: "LHR", departure: "2026-12-10T08:00:00Z", duration: 405 }).summary, /ABV → LHR.*6h 45m/);
  assert.match(describeLeg([{ from: "ABV", to: "CDG" }, { from: "CDG", to: "LHR" }]).summary, /ABV → LHR/);
  assert.equal(describeLeg("ABV-LHR 08:00").summary, "ABV-LHR 08:00");
  const it = describeItem({ kind: "flight", details: { airline: "BA", stops: 0, outbound: 12 } });
  assert.equal(it.title, "BA flight"); assert.ok(it.lines.includes("Direct"));
});

test("formatting helpers", () => {
  assert.equal(formatMoney(500, "USD"), "$500");
  assert.equal(formatMoney(499.5, "USD"), "$499.50");
  assert.equal(formatMoney("x", "USD"), "—");
  assert.equal(dateRange("2026-12-10", "2026-12-17"), "10 Dec – 17 Dec 2026");
  assert.equal(minutesLeft("2026-11-13T10:30:00Z", new Date("2026-11-13T10:00:00Z")), 30);
  assert.equal(minutesLeft("2026-11-13T09:00:00Z", new Date("2026-11-13T10:00:00Z")), 0);
});

import { approvalLeft, timeAgo } from "../src/format.js";
test("agent statuses read clearly, and approval/age helpers never show negative or misleading times", () => {
  assert.equal(itemStatusMeta("agent_requested").text, "Waiting for an agent"); assert.equal(itemStatusMeta("agent_working").text, "Agent is booking");
  const now = new Date("2026-11-14T10:00:00Z");
  assert.deepEqual(approvalLeft("2026-11-14T09:59:00Z", now), { text: "Approval expired", expired: true });
  assert.equal(approvalLeft("2026-11-14T10:30:00Z", now).text, "30 min left"); assert.equal(approvalLeft("2026-11-14T11:20:00Z", now).text, "1h 20m left"); assert.equal(approvalLeft("2026-11-16T10:00:00Z", now).text, "48h left");
  assert.equal(approvalLeft(null, now), null);
  assert.equal(timeAgo("2026-11-14T10:00:00Z", now), "just now"); assert.equal(timeAgo("2026-11-14T08:00:00Z", now), "2h ago"); assert.equal(timeAgo("2026-11-10T10:00:00Z", now), "4d ago"); assert.equal(timeAgo("2026-11-14T10:05:00Z", now), "just now");
});


test("api: hotel discovery sends the normalized guest and room request", async () => {
  const { f, calls } = fakeFetch({
    "POST /v1/hotels/search": { status: 202, body: { searchId: "h1" } },
    "GET /v1/hotels/search/h1": { body: { status: "completed", offers: [{ offerId: "hotel-offer-1" }] } },
  });
  const api = createApi({ apiKey: "k", fetchImpl: f, sleep: async () => {} });
  const result = await api.searchHotels({ destination: "Lagos, Nigeria", checkIn: "2026-12-10", checkOut: "2026-12-12", adults: "2", rooms: "1" });
  assert.equal(result.offers[0].offerId, "hotel-offer-1");
  assert.deepEqual(JSON.parse(calls[0].opts.body), { destination: "Lagos, Nigeria", checkIn: "2026-12-10", checkOut: "2026-12-12", guests: { adults: 2 }, rooms: 1 });
});


test("booking review shows only offer-backed flight and hotel detail fields", () => {
  const flight = bookingDetailRows({ kind: "flight", details: { airline: "Example Air", outbound: { origin: "ABV", destination: "LOS", departure: "2026-12-10T08:00:00Z" }, stops: 0, baggage: "1 checked bag", secretInternal: "do not show" } });
  assert.ok(flight.some(([k, v]) => k === "Airline" && v === "Example Air"));
  assert.ok(flight.some(([k, v]) => k === "Outbound" && v.includes("ABV → LOS")));
  assert.ok(flight.some(([k, v]) => k === "Stops" && v === "Direct"));
  assert.ok(!flight.some(([k]) => k === "secretInternal"));
  const hotel = bookingDetailRows({ kind: "hotel", details: { hotelName: "Test Hotel", checkIn: "2026-12-10", checkOut: "2026-12-12", roomType: "Deluxe", cancellationPolicy: "Free cancellation" } });
  assert.ok(hotel.some(([k, v]) => k === "Hotel" && v === "Test Hotel"));
  assert.ok(hotel.some(([k, v]) => k === "Cancellation" && v === "Free cancellation"));
});


test("journey guidance keeps pending ticket issuance separate from confirmed booking", () => {
  assert.deepEqual(journeyGuidance({ status: "ticketing_pending" }), { title: "Reservation held · ticket pending", detail: "A reservation or PNR may exist, but the ticket has not been confirmed as issued." });
  assert.match(journeyGuidance({ status: "confirmed" }).detail, /supplier confirmation reference/);
  assert.match(journeyGuidance({ status: "reconciliation_required" }).detail, /Do not submit another booking/);
  assert.deepEqual(journeyProgress({ status: "ticketing_pending" }).map((x) => [x.done, x.current]), [[true, false], [true, false], [false, true], [false, false]]);
  assert.equal(journeyProgress({ status: "confirmed" })[3].done, true);
  assert.equal(journeyProgress({ status: "cancelled" }), null);
});


test("api: trip document listing, PDF upload and authenticated download use private trip endpoints", async () => {
  const calls = [];
  const pdf = new Blob(["%PDF-1.7 fixture"], { type: "application/pdf" });
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    if (opts.method === "GET" && url.endsWith("/documents")) return { ok: true, status: 200, json: async () => ({ documents: [{ id: "doc-1" }] }) };
    if (opts.method === "POST") return { ok: true, status: 201, json: async () => ({ document: { id: "doc-1" } }) };
    return { ok: true, status: 200, blob: async () => pdf };
  };
  const api = createApi({ apiKey: "session-token", fetchImpl });
  assert.deepEqual(await api.listTripDocuments("trip-1"), [{ id: "doc-1" }]);
  const file = new Blob(["%PDF-1.7 fixture"], { type: "application/pdf" });
  Object.defineProperty(file, "name", { value: "ticket copy.pdf" });
  assert.equal((await api.uploadTripDocument("trip-1", "item-1", file, "ticket")).id, "doc-1");
  assert.equal(calls[1].opts.headers.Authorization, "Bearer session-token");
  assert.equal(calls[1].opts.headers["Content-Type"], "application/pdf");
  assert.equal(calls[1].opts.headers["X-Document-Kind"], "ticket");
  assert.equal(calls[1].opts.body, file);
  assert.equal(await api.downloadTripDocument("trip-1", "doc-1"), pdf);
  assert.equal(calls[2].opts.headers.Authorization, "Bearer session-token");
});

test("api: checkout creates one idempotent order, starts Paystack with callback and retrieves payment state", async () => {
  const { f, calls } = fakeFetch({
    "POST /v1/orders": { status: 201, body: { orderId: "ord-1", status: "open" } },
    "POST /v1/orders/ord-1/pay": { status: 201, body: { paymentId: "pay-1", orderId: "ord-1", status: "pending", checkoutUrl: "https://checkout.paystack.com/example" } },
    "GET /v1/orders/ord-1": { body: { orderId: "ord-1", status: "paid", payment: { status: "captured", currency: "NGN" } } },
  });
  const api = createApi({ apiKey: "k", fetchImpl: f });
  const order = await api.createOrder(["booking-1"]);
  assert.equal(order.orderId, "ord-1");
  assert.equal(calls[0].opts.headers["Idempotency-Key"], "ui-order-booking-1");
  const payment = await api.payOrder("ord-1", "traveller@example.com", "https://tapi.example/app/#/trips/trip-1");
  assert.equal(payment.checkoutUrl, "https://checkout.paystack.com/example");
  assert.equal(calls[1].opts.headers["Idempotency-Key"], "ui-pay-ord-1");
  assert.deepEqual(JSON.parse(calls[1].opts.body), { customerEmail: "traveller@example.com", callbackUrl: "https://tapi.example/app/#/trips/trip-1" });
  const latest = await api.getOrder("ord-1");
  assert.equal(latest.payment.status, "captured");
});


test("api: pay-first checkout uses one stable idempotency key per approval", async () => {
  const calls = [];
  const api = createApi({ apiKey: "test", fetchImpl: async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 201, json: async () => ({ status: "pending", checkoutUrl: "https://checkout.example" }) };
  } });
  const a = await api.startPrepaymentCheckout("trip-1", "item-1", "approval-1");
  const b = await api.startPrepaymentCheckout("trip-1", "item-1", "approval-1");
  assert.equal(a.status, "pending");
  assert.equal(b.status, "pending");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, "/v1/trips/trip-1/items/item-1/checkout");
  assert.equal(calls[0].init.headers["Idempotency-Key"], "ui-prepayment-approval-1");
  assert.equal(calls[1].init.headers["Idempotency-Key"], "ui-prepayment-approval-1");
});

test("api: flight search sends explicit child and infant ages, and omits them when none", async () => {
  const { buildPassengers } = await import("../src/api.js");
  assert.deepEqual(buildPassengers({ adults: 2 }), { adults: 2 });
  assert.deepEqual(buildPassengers({ adults: "2", childrenAges: ["5", "12"], infantAges: ["0"] }),
    { adults: 2, children: 2, childrenAges: [5, 12], infants: 1, infantAges: [0] });
});
