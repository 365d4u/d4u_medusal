import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  PAY_CLI_CONFIRM_THRESHOLD_CENTS,
  PAY_CLI_MAX_TOTAL_CENTS,
  formatPayCliUsdFromCents,
  isValidPayCliUuid,
  maskPayCliEmail,
  maskPayCliTransactionId,
  normalizePayCliCreateInput,
  normalizePayCliInvoiceNumber,
  normalizePayCliUuid,
  parsePayCliListQuery,
  parsePayCliUsdCents,
  requiresPayCliCreateConfirmation,
  PayCliLinkRequestSchema,
  PayCliResendRequestSchema,
  PayCliVoidRequestSchema,
} from '../src'

test('parsePayCliUsdCents parses exact USD decimal strings and rejects invalid formats', () => {
  assert.equal(parsePayCliUsdCents('100'), 10000)
  assert.equal(parsePayCliUsdCents('100.00'), 10000)
  assert.equal(parsePayCliUsdCents('100.5'), 10050)
  assert.equal(parsePayCliUsdCents('0.01'), 1)
  assert.equal(parsePayCliUsdCents('2000.00'), 200000)
  assert.equal(parsePayCliUsdCents('2000.01'), 200001)
  assert.equal(parsePayCliUsdCents('1000000.00'), PAY_CLI_MAX_TOTAL_CENTS)
  assert.equal(formatPayCliUsdFromCents(10000), '100.00')
  assert.equal(formatPayCliUsdFromCents(200001), '2000.01')

  for (const bad of [
    0,
    100,
    '0',
    '0.00',
    '-1',
    '-100.00',
    '+100',
    '1,000',
    '1,000.00',
    '1e2',
    '1E2',
    '100.001',
    '100.',
    '.50',
    '010',
    ' 100',
    '100 ',
    '1000000.01',
    'NaN',
    'Infinity',
    '',
    null,
    undefined,
  ]) {
    assert.equal(parsePayCliUsdCents(bad), null, `Expected rejection for ${String(bad)}`)
  }
})

test('confirmation threshold triggers strictly above USD 2,000.00', () => {
  assert.equal(PAY_CLI_CONFIRM_THRESHOLD_CENTS, 200_000)
  assert.equal(requiresPayCliCreateConfirmation(200_000), false)
  assert.equal(requiresPayCliCreateConfirmation(200_001), true)
})

test('normalizePayCliCreateInput calculates multi-line totals in integer cents and rejects forbidden/unknown fields', () => {
  const ok = normalizePayCliCreateInput({
    items: [
      { title: '  Pendant  ', unit_price: '80.00', quantity: 1 },
      { title: 'Engraving', unit_price: '10.00', quantity: 2 },
    ],
    email: '  Alice@Example.COM ',
    note: 'Line 1\r\nLine 2',
    short: true,
    dry_run: true,
  })
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.data.total_cents, 10000)
    assert.equal(ok.data.amount, '100.00')
    assert.equal(ok.data.email, 'alice@example.com')
    assert.equal(ok.data.note, 'Line 1\nLine 2')
    assert.equal(ok.data.items[0].title, 'Pendant')
    assert.equal(ok.data.items[1].total_cents, 2000)
  }

  // Exact max boundary and overflow
  assert.equal(
    normalizePayCliCreateInput({ items: [{ title: 'Max', unit_price: '1000000.00', quantity: 1 }] }).ok,
    true,
  )
  assert.equal(
    normalizePayCliCreateInput({
      items: [
        { title: 'Max', unit_price: '1000000.00', quantity: 1 },
        { title: 'Penny', unit_price: '0.01', quantity: 1 },
      ],
    }).ok,
    false,
  )

  // Forbidden fields
  const base = { items: [{ title: 'Ring', unit_price: '100', quantity: 1 }] }
  for (const field of [
    'target_order_id',
    'metadata',
    'no_ocean_limit',
    'request_ocean_limit_exemption',
    'provider',
    'custom_code',
    'ttl_days',
    'target_url',
    'url',
    'domain',
  ]) {
    const res = normalizePayCliCreateInput({ ...base, [field]: 'x' })
    assert.equal(res.ok, false, `Expected rejection for ${field}`)
    if (!res.ok) assert.equal(res.code, 'FORBIDDEN_FIELD')
  }

  // Unknown field
  const unknown = normalizePayCliCreateInput({ ...base, unexpected: 1 })
  assert.equal(unknown.ok, false)
  if (!unknown.ok) assert.equal(unknown.code, 'INVALID_INPUT')

  // Unknown item field
  const unknownItem = normalizePayCliCreateInput({
    items: [{ title: 'Ring', unit_price: '100', quantity: 1, thumbnail: 'https://img.example/a.png' }],
  })
  assert.equal(unknownItem.ok, false)
})

test('UUID, invoice number, link/resend/void schemas, list query, and masking helpers', () => {
  assert.equal(isValidPayCliUuid('123e4567-e89b-42d3-a456-426614174000'), true)
  assert.equal(normalizePayCliUuid('123E4567-E89B-42D3-A456-426614174000'), '123e4567-e89b-42d3-a456-426614174000')
  for (const bad of ['', 'not-a-uuid', '12345678-1234-0234-8234-1234567890ab', '00000000-0000-0000-0000-000000000000']) {
    assert.equal(isValidPayCliUuid(bad), false)
  }

  assert.deepEqual(normalizePayCliInvoiceNumber('123456'), { number: '123456', bill_no: 'INV-123456' })
  assert.deepEqual(normalizePayCliInvoiceNumber('INV-123456'), { number: '123456', bill_no: 'INV-123456' })
  assert.deepEqual(normalizePayCliInvoiceNumber('inv-42'), { number: '42', bill_no: 'INV-42' })
  for (const bad of ['', '0', 'INV-0', '0123', 'INV-0123', '123*', 'INV-123 ', 'abc']) {
    assert.equal(normalizePayCliInvoiceNumber(bad), null)
  }

  assert.equal(PayCliLinkRequestSchema.safeParse({ short: true }).success, true)
  assert.equal(PayCliLinkRequestSchema.safeParse({ short: true, custom_code: 'abc' }).success, false)
  assert.equal(PayCliLinkRequestSchema.safeParse({ short: true, ttl_days: 7 }).success, false)
  assert.equal(PayCliLinkRequestSchema.safeParse({ target_url: 'https://evil.test' }).success, false)

  assert.equal(PayCliResendRequestSchema.safeParse({}).success, true)
  assert.equal(PayCliResendRequestSchema.safeParse({ email: 'new@example.com' }).success, false)

  assert.equal(PayCliVoidRequestSchema.safeParse({ confirmed: true }).success, true)
  assert.equal(PayCliVoidRequestSchema.safeParse({ confirmed: true, extra: 1 }).success, false)

  const qOk = parsePayCliListQuery({ status: 'void', email: 'Alice@Example.COM', q: 'Pendant', limit: '25', offset: '5' })
  assert.equal(qOk.ok, true)
  if (qOk.ok) {
    assert.deepEqual(qOk.data, { status: 'void', email: 'alice@example.com', q: 'Pendant', limit: 25, offset: 5 })
  }
  assert.equal(parsePayCliListQuery({ sources: 'woo_legacy' }).ok, false)
  assert.equal(parsePayCliListQuery({ created_by: 'other' }).ok, false)
  assert.equal(parsePayCliListQuery({ limit: '101' }).ok, false)
  assert.equal(parsePayCliListQuery({ status: 'canceled' }).ok, false)

  assert.equal(maskPayCliEmail('alice@example.com'), 'al***@example.com')
  assert.equal(maskPayCliEmail('a@b.com'), 'a***@b.com')
  assert.equal(maskPayCliEmail(null), null)
  assert.equal(maskPayCliTransactionId('TXN_1234567890'), 'TXN_***7890')
  assert.equal(maskPayCliTransactionId('12345'), '***2345')
  assert.equal(maskPayCliTransactionId('123'), '***')
})
