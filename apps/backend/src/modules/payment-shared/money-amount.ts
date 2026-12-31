import { storefrontAmount } from '../../shared/contracts/storefront'

// Medusa serializes BigNumber with precision padding. Only insignificant
// trailing zeroes may follow the second decimal digit. Never round a PSP value.
export function decimal(input: unknown): string {
  const raw =
    input && typeof input === 'object' && 'raw' in input && (input as { raw?: unknown }).raw !== undefined
      ? (input as { raw: unknown }).raw
      : input
  const value = raw && typeof raw === 'object' && Object.hasOwn(raw,'value')
    ? (raw as {value: unknown}).value : raw
  if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isFinite(value) ||
      value > Number.MAX_SAFE_INTEGER / 100)) throw new Error('Invalid payment amount')
  const result = storefrontAmount(value)
  if (result === '0.00') throw new Error('Invalid payment amount')
  return result
}

export function paymentCurrency(value: unknown, expected = 'USD') {
  if (typeof value !== 'string' || !/^[a-z]{3}$/i.test(value) || value.toUpperCase() !== expected.toUpperCase())
    throw new Error('Invalid payment currency')
  return value.toUpperCase()
}

export function minorUnits(value: unknown) {
  return BigInt(decimal(value).replace('.', ''))
}
