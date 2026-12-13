const test = require('node:test');
const assert = require('node:assert/strict');
const {
  configuredPrepaymentSuppliers, requiresPrepayment, paymentWindowMinutes,
  classifyPrepaymentOutcome, isPaymentWindowExpired, assertCapturedAmount,
} = require('../../src/domain/prepayment');

test('prepayment is opt-in per supplier and empty by default', () => {
  assert.equal(requiresPrepayment('duffel', {}), false);
  assert.deepEqual([...configuredPrepaymentSuppliers({ PAY_FIRST_SUPPLIERS: 'Duffel, other' })], ['duffel', 'other']);
  assert.equal(requiresPrepayment('DUFFEL', { PAY_FIRST_SUPPLIERS: 'duffel' }), true);
  assert.equal(requiresPrepayment('letsfg_mcp', { PAY_FIRST_SUPPLIERS: 'duffel' }), false);
});

test('payment window is bounded and defaults to 20 minutes', () => {
  assert.equal(paymentWindowMinutes({}), 20);
  assert.equal(paymentWindowMinutes({ PAY_FIRST_WINDOW_MINUTES: '15' }), 15);
  assert.equal(paymentWindowMinutes({ PAY_FIRST_WINDOW_MINUTES: '2' }), 20);
  assert.equal(paymentWindowMinutes({ PAY_FIRST_WINDOW_MINUTES: 'not-a-number' }), 20);
});

test('outcome classification keeps captured payment distinct from booking confirmation', () => {
  assert.equal(classifyPrepaymentOutcome({ paymentStatus: 'captured', bookingStatus: 'created' }), 'captured');
  assert.equal(classifyPrepaymentOutcome({ paymentStatus: 'captured', bookingStatus: 'ticketing_pending' }), 'ticketing_pending');
  assert.equal(classifyPrepaymentOutcome({ paymentStatus: 'captured', bookingStatus: 'confirmed' }), 'confirmed');
  assert.equal(classifyPrepaymentOutcome({ paymentStatus: 'captured', bookingStatus: 'reconciliation_required' }), 'reconciliation_required');
  assert.equal(classifyPrepaymentOutcome({ paymentStatus: 'captured', bookingStatus: 'failed' }), 'refund_pending');
});

test('checkout expiry and exact NGN capture checks fail closed', () => {
  const now = new Date('2026-11-29T12:00:00Z');
  assert.equal(isPaymentWindowExpired('2026-11-29T11:59:59Z', now), true);
  assert.equal(isPaymentWindowExpired('2026-11-29T12:01:00Z', now), false);
  assert.equal(assertCapturedAmount({ capturedMinor: 12345, approvedMinor: 12345 }), true);
  assert.throws(() => assertCapturedAmount({ capturedMinor: 12344, approvedMinor: 12345 }), { code: 'PREPAYMENT_AMOUNT_MISMATCH' });
  assert.throws(() => assertCapturedAmount({ capturedMinor: 12345, approvedMinor: 12345, currency: 'USD' }), { code: 'PREPAYMENT_AMOUNT_MISMATCH' });
});
