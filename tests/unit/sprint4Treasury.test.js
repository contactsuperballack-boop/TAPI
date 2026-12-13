const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { toMinor, fromMinor } = require("../../src/domain/money");
const { buildQuote, convertUp, assertQuoteUsable } = require("../../src/domain/fx");
const { StaticFxProvider } = require("../../src/services/fxProvider.interface");
const { priceForCustomer } = require("../../src/domain/fxPricing");

const migration = fs.readFileSync(path.join(__dirname, "../../src/db/migrations/031_ngn_fx_supplier_treasury.sql"), "utf8");

test("Sprint 4 FX: exact supplier amount produces a buffered NGN customer total", async () => {
  const provider = new StaticFxProvider({ env: "test", rates: "USD:NGN=1500.25" });
  const rate = await provider.getRate("USD", "NGN");
  const quote = buildQuote({ baseCurrency: "USD", quoteCurrency: "NGN", midRate: rate.rate, asOf: rate.asOf, source: rate.source, bufferBps: 100 });
  const baseMinor = toMinor("100.00", "USD");
  const customerMinor = convertUp(quote, baseMinor);
  assert.equal(customerMinor, 15152525); // ₦151,525.25, rounded up and includes 1% buffer
  assert.equal(fromMinor(customerMinor, "NGN"), "151525.25");
  assert.equal(quote.source, "static-dev");
});

test("Sprint 4 pricing: markup and service fee are included before buffered FX conversion", () => {
  const now = new Date();
  const quote = buildQuote({ baseCurrency: "USD", quoteCurrency: "NGN", midRate: "1500", bufferBps: 100, source: "test", asOf: now, now });
  const priced = priceForCustomer({ quote, supplierAmountMinor: 10000, markupBps: 500, serviceFeeMinor: 250 });
  assert.equal(priced.markupMinor, 500);
  assert.equal(priced.pricedBaseMinor, 10750);
  assert.equal(priced.customerTotalMinor, 16286250); // $107.50 * 1,500 * 1.01 = ₦162,712.50
  assert.throws(() => priceForCustomer({ quote, supplierAmountMinor: 10000, markupBps: 10001 }), /markupBps/);
});

test("Sprint 4 FX approval: exact offer amount, pair, expiry and single-use are enforceable", () => {
  const now = new Date("2026-11-26T00:00:00Z");
  const q = buildQuote({ baseCurrency: "USD", quoteCurrency: "NGN", midRate: "1500", bufferBps: 100, source: "test", asOf: now, now });
  assert.equal(assertQuoteUsable(q, { now: new Date(now.getTime() + 1000), baseCurrency: "USD", quoteCurrency: "NGN" }), true);
  assert.throws(() => assertQuoteUsable(q, { now, baseCurrency: "EUR", quoteCurrency: "NGN" }), (e) => e.code === "FX_QUOTE_MISMATCH");
  assert.throws(() => assertQuoteUsable({ ...q, expiresAt: new Date(now.getTime() - 1) }, { now }), (e) => e.code === "FX_QUOTE_EXPIRED");
  assert.throws(() => assertQuoteUsable({ ...q, consumedAt: now }, { now }), (e) => e.code === "FX_QUOTE_CONSUMED");
});

test("Sprint 4 migration: approval FX binding and append-only supplier ledger/float register exist", () => {
  assert.match(migration, /ADD COLUMN fx_quote_id UUID REFERENCES fx_quotes\(id\)/);
  assert.match(migration, /approved_customer_total_minor BIGINT/);
  assert.match(migration, /CREATE TABLE supplier_ledger_entries/);
  assert.match(migration, /supplier_charge.*supplier_refund.*supplier_fee.*fx_adjustment/s);
  assert.match(migration, /BEFORE UPDATE OR DELETE ON supplier_ledger_entries/);
  assert.match(migration, /CREATE TABLE supplier_float_movements/);
  assert.match(migration, /direction SMALLINT NOT NULL DEFAULT 1 CHECK \(direction IN \(-1,1\)\)/);
  assert.match(migration, /BEFORE UPDATE OR DELETE ON supplier_float_movements/);
});
