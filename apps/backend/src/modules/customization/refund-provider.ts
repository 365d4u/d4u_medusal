export function refundProviderFamily(provider: string) {
  if (provider === 'paypal_ppcp' || provider === 'paypal_pay_in_4') return 'paypal'
  if (provider === 'ocean_card' || provider === 'ocean_applepay') return 'ocean'
  return provider
}

export const refundFamilyExpression = `CASE
  WHEN provider IN ('paypal_ppcp','paypal_pay_in_4') THEN 'paypal'
  WHEN provider IN ('ocean_card','ocean_applepay') THEN 'ocean'
  ELSE provider END`
