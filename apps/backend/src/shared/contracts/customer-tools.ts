// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import type { OrderKind } from './order-center'

export interface PreviewCustomerSummary {
  id: string
  email: string | null
  first_name: string | null
  last_name: string | null
}

export interface CustomerSearchItem extends PreviewCustomerSummary {
  company_name: string | null
  phone: string | null
  has_account: boolean
  created_at: string
  updated_at: string
  /** null means no order permission. Zero means no visible orders. */
  order_count: number | null
}

export interface CustomerSearchQuery {
  q?: string
  limit?: number
  offset?: number
}

export interface CustomerSearchResponse {
  customers: CustomerSearchItem[]
  count: number
  limit: number
  offset: number
  can_preview_orders: boolean
  authorized_order_kinds: OrderKind[]
}

export const STOREFRONT_PREVIEW_SCOPE = 'storefront_orders:read_only' as const
export const PREVIEW_CODE_TTL_SECONDS = 60
export const PREVIEW_SESSION_TTL_SECONDS = 300
export const PREVIEW_HEADERS = {
  internal: 'X-D4U-Preview-Internal-Secret',
  session: 'X-D4U-Preview-Session',
  view: 'X-D4U-Preview-View',
} as const

export interface StorefrontPreviewCodeRequest { customer_id: string }
export interface StorefrontPreviewExchangeRequest { code: string }

interface PreviewAccess {
  customer_summary: PreviewCustomerSummary
  authorized_order_kinds: OrderKind[]
}

export interface StorefrontPreviewCodeResponse extends PreviewAccess {
  code: string
  expires_in_seconds: typeof PREVIEW_CODE_TTL_SECONDS
}

/** Browser-safe exchange metadata. The opaque session belongs only in an HttpOnly cookie. */
export interface StorefrontPreviewSession extends PreviewAccess {
  view_id: string
  expires_at: string // UTC ISO 8601, absolute and non-renewable
}

/** Internal server-to-server response. Never serialize preview_token to a browser. */
export interface StorefrontPreviewExchangeResponse extends StorefrontPreviewSession {
  preview_token: string
}

export interface PreviewCustomOrdersMeta {
  pending_approvals_count: number
}
