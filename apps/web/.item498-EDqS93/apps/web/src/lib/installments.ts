export const installmentIds = [
  'pp_oceanpayment-klarna_oceanpayment',
  'pp_oceanpayment-afterpay_oceanpayment',
] as const

export function installmentMethod(provider?: string | null) {
  if (provider === installmentIds[0]) return 'Klarna'
  if (provider === installmentIds[1]) return 'Afterpay'
  return null
}

export function installmentMarket(country: string, currency?: string) {
  return country.toUpperCase() === 'US' && currency?.toLowerCase() === 'usd'
}

export function installmentUrl(value: unknown, sandbox: unknown): value is string {
  if (typeof value !== 'string' || typeof sandbox !== 'boolean') return false
  try {
    const url = new URL(value)
    return !url.username && !url.password && url.origin === (sandbox
      ? 'https://test-secure.oceanpayment.com' : 'https://secure.oceanpayment.com')
      && url.protocol === 'https:'
  } catch { return false }
}
