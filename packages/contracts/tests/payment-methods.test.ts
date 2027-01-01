import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  STORE_PAYMENT_METHODS,
  STORE_PAYMENT_METHOD_IDS,
  defaultStorePaymentLabel,
  isStorePaymentMethodId,
  storePaymentMethodByCardProvider,
  storePaymentMethodByChannel,
  storePaymentMethodById,
  unifiedChannelLabelsSchema,
  unifiedResolveResponseSchema,
} from '../src'

test('STORE_PAYMENT_METHODS defines all 5 authoritative storefront payment methods in canonical order', () => {
  assert.equal(STORE_PAYMENT_METHODS.length, 5)
  assert.deepEqual(STORE_PAYMENT_METHOD_IDS, [
    'pp_paypal_paypal',
    'pp_oceanpayment_oceanpayment',
    'pp_oceanpayment-applepay_oceanpayment',
    'pp_oceanpayment-klarna_oceanpayment',
    'pp_oceanpayment-afterpay_oceanpayment',
  ])

  assert.equal(storePaymentMethodById('pp_paypal_paypal')?.channel, 'paypal')
  assert.equal(storePaymentMethodById('pp_paypal_paypal')?.cardProvider, 'paypal_ppcp')
  assert.equal(storePaymentMethodByChannel('klarna')?.id, 'pp_oceanpayment-klarna_oceanpayment')
  assert.equal(storePaymentMethodByChannel('afterpay')?.marketScope, 'us_usd')
  assert.equal(storePaymentMethodByCardProvider('ocean_applepay')?.channel, 'applepay_hosted')
  assert.equal(defaultStorePaymentLabel('pp_oceanpayment-klarna_oceanpayment'), 'Pay with Klarna')
  assert.equal(defaultStorePaymentLabel('pp_oceanpayment-afterpay_oceanpayment'), 'Afterpay')
  assert.equal(isStorePaymentMethodId('pp_oceanpayment-klarna_oceanpayment'), true)
  assert.equal(isStorePaymentMethodId('pp_unknown'), false)
})

test('unifiedResolveResponseSchema supports backward-compatible optional channel_labels', () => {
  const base = {
    version: 1 as const,
    target_type: 'invoice' as const,
    target_revision: 'a'.repeat(64),
    display_ref: '100001',
    amount_cents: 12500,
    currency_code: 'usd',
    channels: ['afterpay', 'paypal'] as const,
    current: null,
  }

  // Omitted channel_labels remains valid for older servers
  const withoutLabels = unifiedResolveResponseSchema.parse(base)
  assert.equal(withoutLabels.channel_labels, undefined)

  // Partial channel_labels is valid
  const withPartialLabels = unifiedResolveResponseSchema.parse({
    ...base,
    channel_labels: {
      afterpay: 'Afterpay 4x',
      paypal: 'PayPal Express',
    },
  })
  assert.deepEqual(withPartialLabels.channel_labels, {
    afterpay: 'Afterpay 4x',
    paypal: 'PayPal Express',
  })

  // Unknown channel or overlong label is rejected
  assert.equal(
    unifiedChannelLabelsSchema.safeParse({ unknown_channel: 'Bad' }).success,
    false
  )
  assert.equal(
    unifiedChannelLabelsSchema.safeParse({ paypal: 'A'.repeat(81) }).success,
    false
  )
  assert.equal(
    unifiedChannelLabelsSchema.safeParse({ paypal: '' }).success,
    false
  )
})
