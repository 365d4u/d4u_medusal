import assert from 'node:assert/strict'
import { test } from 'node:test'
import { invoiceReceiptPayment } from '../src/lib/invoice-receipt'

test('Receipt date and method come from the capture that completed the balance', () => {
  const collections = [{ payments: [
    { id: 'failed', provider_id: 'pp_paypal_paypal', amount: '0.30' },
    { id: 'legacy', provider_id: 'pp_oceanpayment_oceanpayment', amount: '0.10', captured_at: '2026-12-09T00:00:00Z' },
    { id: 'apple', provider_id: 'pp_oceanpayment-applepay_oceanpayment', amount: '0.20', captured_at: '2026-12-09T00:00:01Z',
      captures: [{ id: 'final', amount: '0.20', created_at: '2026-12-09T00:00:02Z' }] },
  ] }]
  assert.deepEqual(invoiceReceiptPayment(collections, '0.30'), {
    provider_id: 'pp_oceanpayment-applepay_oceanpayment', paid_at: '2026-12-09T00:00:02.000Z',
  })
  assert.equal(invoiceReceiptPayment(collections, '0.31'), null)
})
