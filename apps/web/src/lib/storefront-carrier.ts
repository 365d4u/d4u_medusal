// Normalize only for display. Order records retain the carrier supplied by fulfillment.
export function formatStorefrontCarrier(raw?: string | null): string | null {
  const name = raw?.trim().replace(/\s+/g, ' ')
  if (!name || /^(?:false|none|null|n\/a|-|—)$/i.test(name)) return null

  if (/dhl/i.test(name)) return 'DHL Express'
  if (/fedex/i.test(name)) return 'FedEx'
  if (/顺丰|sf express/i.test(name)) return 'SF Express'
  if (/\bups\b/i.test(name)) return 'UPS'
  if (/usps/i.test(name)) return 'USPS'
  if (/ems/i.test(name)) return 'EMS'
  if (/[\u3400-\u9FFF\uF900-\uFAFF]/.test(name)) return 'International Express'
  return name
}
