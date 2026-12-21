export interface ShippingRateRow {
  orderValue: string
  service: string
  carrier: string
  fee: string
  transitTime: string
  signature: string
  notes: string
  recommended?: boolean
  advisory?: boolean
}

const UPS_FREE_SHIPPING = {
  service: 'Free Shipping',
  carrier: 'UPS',
  fee: 'Free',
  transitTime: '9–15 business days',
  notes:
    'Currently experiencing significant delays (several weeks) due to limited flight availability and customs clearance issues. Upgraded shipping strongly recommended.',
  advisory: true,
} as const

export const US_SHIPPING_RATES: readonly ShippingRateRow[] = [
  {
    ...UPS_FREE_SHIPPING,
    orderValue: '$300–$500',
    signature: 'Available if requested',
  },
  {
    ...UPS_FREE_SHIPPING,
    orderValue: 'Over $500',
    signature: 'Required upon delivery',
  },
  {
    orderValue: 'Over $300',
    service: 'Standard Upgraded',
    carrier: 'FedEx',
    fee: '$25',
    transitTime: '7–9 business days',
    signature: 'Available if requested',
    notes: 'May sometimes experience customs clearance delays. Follow our customs instructions only.',
    recommended: true,
  },
  {
    orderValue: 'Over $300',
    service: 'Express Priority',
    carrier: 'DHL',
    fee: '$28',
    transitTime: '3–5 business days',
    signature: 'Available if requested',
    notes: 'Fastest option; may sometimes experience customs clearance delays. Follow our customs instructions only.',
    recommended: true,
  },
  {
    orderValue: '$0–$300',
    service: 'Standard Courier',
    carrier: 'FedEx',
    fee: '$35',
    transitTime: '7–9 business days',
    signature: 'Optional',
    notes: 'Possible customs delay. Follow our customs instructions only.',
  },
  {
    orderValue: '$0–$300',
    service: 'Express Courier',
    carrier: 'DHL',
    fee: '$60',
    transitTime: '3–5 business days',
    signature: 'Optional',
    notes: 'Possible customs delay. Follow our customs instructions only.',
  },
] as const

export const NON_US_SHIPPING_RATES: readonly ShippingRateRow[] = [
  {
    orderValue: 'Over $300',
    service: 'Free Express',
    carrier: 'FedEx or DHL',
    fee: 'Free',
    transitTime: '4–6 business days',
    signature: 'Optional',
    notes: 'Insured international courier delivery. Street addresses only.',
    recommended: true,
  },
  {
    orderValue: '$0–$300',
    service: 'Standard Express',
    carrier: 'FedEx or DHL',
    fee: '$35',
    transitTime: '4–6 business days',
    signature: 'Optional',
    notes: 'Insured international courier delivery. Street addresses only.',
  },
] as const

export const SHIPPING_CUSTOMS_BULLETS: readonly string[] = [
  'Applies to deliveries to all countries (including the US, Canada, Australia, and EU member states).',
  'Customers are responsible for any duties & taxes incurred once your parcel reaches the destination country.',
  'Rates vary by destination and item value; please check with your local customs office.',
  'Couriers may require payment of duties/taxes prior to final delivery.',
] as const

export const SHIPPING_TOC = [
  { id: 'production-time', label: 'Production Time' },
  { id: 'us-shipping', label: 'United States Shipping Rates' },
  { id: 'international-shipping', label: 'Non-US Shipping Rates' },
  { id: 'customs-duties', label: 'Customs, Duties & Taxes' },
  { id: 'additional-notes', label: 'Additional Notes' },
] as const
