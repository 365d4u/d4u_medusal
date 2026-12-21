export const isOceanInstallment = (provider: string): provider is 'klarna' | 'afterpay' =>
  provider === 'klarna' || provider === 'afterpay'

// V3 restricts intent providers to the original four rails. V4 uses the same
// codes to enforce refund uniqueness. Keep the exact method on the intent.
export const storedProvider = (provider: string) => isOceanInstallment(provider) ? 'ocean_card' : provider
export const intentProviderSql = `CASE WHEN payment_provider='ocean_card' AND payment_method IN ('klarna','afterpay')
  THEN payment_method ELSE payment_provider END`
