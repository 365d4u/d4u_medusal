// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
// Read-only orders placed with an advisor. Monetary values are USD cents.
export interface StudioOrder {
  order_no: string
  title: string
  status: string
  preview_url: string | null
  total_cents: number | null
  paid_cents: number | null
}

export const studioOrderNumber = /^[A-Z0-9][A-Z0-9 _/-]{0,79}$/
export const studioStages = ['sketch', 'cad', 'production', 'ready', 'shipping', 'delivered'] as const
export type StudioStage = typeof studioStages[number]

export interface StudioMedia {
  type: 'image' | 'video'
  url: string
}

export interface StudioOrderDetail extends StudioOrder {
  current_stage: StudioStage | null
  stage_updates: Partial<Record<StudioStage, string>>
  galleries: {
    kind: 'sketch' | 'cad' | 'wax' | 'casting' | 'polish' | 'finished' | 'additional'
    media: StudioMedia[]
  }[]
  balance_cents: number | null
  payments: { paid_at: string; amount_cents: number }[]
  shipment: {
    carrier: string | null
    tracking_number: string | null
    shipped_at: string | null
    estimated_delivery: string | null
  } | null
}
