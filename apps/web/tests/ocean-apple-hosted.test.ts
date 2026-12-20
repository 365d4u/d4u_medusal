import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseStorefrontCheckoutAttemptView as parseApi } from '../../../packages/contracts/src/storefront.ts'
import { parseStorefrontCheckoutAttemptView as parseBff } from '../src/lib/cart-checkout-bff.ts'
import { submitHostedApplePay } from '../src/lib/store-api.ts'

const fields = { methods: 'ApplePay', order_number: 'payses_fixture', signValue: 'fixture',
  backUrl: 'https://store.example.test/checkout/callback?target=storefront&ref=chk_fixture' }
const action = { kind: 'ocean_hosted', method: 'ApplePay', fields, sandbox: false }
const attempt = { state: 'awaiting_provider', action, provider_id: 'pp_oceanpayment-applepay_oceanpayment',
  cart_id: 'cart_fixture', cart_revision: '1', attempt_ref: 'chk_fixture', amount: '12.30',
  currency_code: 'usd', safe_to_retry: false, expires_at: '2030-12-31T00:00:00Z' }

test('both checkout parsers accept hosted Apple Pay and reject arbitrary destinations or hosted cards', () => {
  for (const parse of [parseApi, parseBff]) {
    assert.deepEqual(parse(attempt).action, action)
    assert.throws(() => parse({ ...attempt, action: { ...action, method: 'Credit Card' } }))
    assert.throws(() => parse({ ...attempt, action: { ...action, action_url: 'https://other.example' } }))
  }
})

test('Ocean Apple Pay uses a form POST to the pinned gateway without running the embedded SDK', t => {
  const old = Object.getOwnPropertyDescriptor(globalThis, 'document')
  t.after(() => {
    if (old) Object.defineProperty(globalThis, 'document', old)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  const sent: Record<string, string> = {}
  let submits = 0
  const form = { action: '', method: '', style: {},
    appendChild: (x: {name: string, value: string}) => { sent[x.name] = x.value },
    submit: () => { submits++ } }
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement: (tag: string) => tag === 'form' ? form : {}, body: { appendChild: () => {} },
  } })
  assert.throws(() => submitHostedApplePay(fields, undefined))
  assert.throws(() => submitHostedApplePay({ ...fields, methods: 'Credit Card' }, false))
  submitHostedApplePay(fields, false)
  assert.equal(form.action, 'https://secure.oceanpayment.com/gateway/service/pay')
  assert.equal(form.method, 'POST')
  assert.deepEqual(sent, fields)
  assert.equal(submits, 1)
  submitHostedApplePay(fields, true)
  assert.equal(form.action, 'https://test-secure.oceanpayment.com/gateway/service/pay')
})
