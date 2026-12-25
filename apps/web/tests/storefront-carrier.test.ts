import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatStorefrontCarrier } from '../src/lib/storefront-carrier.ts'

const productionCases = [
  ['false', null],
  ['DHL官方', 'DHL Express'],
  ['官方Fedex', 'FedEx'],
  ['顺丰港澳台', 'SF Express'],
  ['捷飞物流', 'International Express'],
  ['急速物流', 'International Express'],
  ['安硕供应链', 'International Express'],
] as const

for (const [raw, expected] of productionCases) {
  test(`storefront carrier for ${raw}`, () => {
    assert.equal(formatStorefrontCarrier(raw), expected)
  })
}

test('empty and placeholder values cannot make a shipping card visible', () => {
  for (const raw of [undefined, null, '', '  \n', ' FaLsE ', 'NONE', 'Null', ' n/A ', '-', ' — ']) {
    assert.equal(formatStorefrontCarrier(raw), null, String(raw))
  }
})

test('known carriers take precedence over the CJK fallback', () => {
  for (const [raw, expected] of [
    ['DHL', 'DHL Express'],
    [' DHL Express ', 'DHL Express'],
    ['国际dHl快递', 'DHL Express'],
    ['fEdEx Priority', 'FedEx'],
    ['顺丰速运', 'SF Express'],
    ['香港 sf\t EXPRESS', 'SF Express'],
    ['官方uPs-国际', 'UPS'],
    ['美国usps', 'USPS'],
    ['邮政eMs国际', 'EMS'],
    ['Local物流 42', 'International Express'],
    ['\u3400', 'International Express'],
    ['\uFAFF', 'International Express'],
  ]) {
    assert.equal(formatStorefrontCarrier(raw), expected, raw)
  }
})

test('preserves unknown names and requires standalone UPS', () => {
  for (const name of ['GROUPS', 'UPS2', '1UPS', 'None Express', '123', 'Royal Mail']) {
    assert.equal(formatStorefrontCarrier(name), name)
  }
  assert.equal(formatStorefrontCarrier('  Blue\t Dart   24  '), 'Blue Dart 24')
})
