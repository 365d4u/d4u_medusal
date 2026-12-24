// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import type { OrderKind } from './order-center'
import type { NativeProductOrder, StudioOrder, StudioOrderDetail } from './studio-order'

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

export interface StorefrontPreviewPermissions {
  authorized_order_kinds: OrderKind[]
  /** Flow Products require customer access and the custom order grant. */
  allowed_studio_orders: boolean
  /** Only a newly authorized customer preview may read conversations. */
  allowed_chat_history: boolean
}

export function canPreviewUnifiedOrders(kinds: readonly OrderKind[], allowedStudioOrders?: boolean): boolean {
  return kinds.includes('standard') || (kinds.includes('custom') && allowedStudioOrders === true)
}

export interface CustomerSearchResponse extends StorefrontPreviewPermissions {
  customers: CustomerSearchItem[]
  count: number
  limit: number
  offset: number
  can_preview_orders: boolean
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

export interface StorefrontPreviewCodeResponse extends StorefrontPreviewPermissions {
  customer_summary: PreviewCustomerSummary
  code: string
  expires_in_seconds: typeof PREVIEW_CODE_TTL_SECONDS
}

/** Browser-safe exchange metadata. The opaque session belongs only in an HttpOnly cookie. */
export interface StorefrontPreviewSession {
  customer_summary: PreviewCustomerSummary
  authorized_order_kinds: OrderKind[]
  /** Older browser metadata omits this flag. Only explicit true grants access. */
  allowed_studio_orders?: boolean
  allowed_chat_history?: boolean
  view_id: string
  expires_at: string // UTC ISO 8601, absolute and non-renewable
}

/** Internal server-to-server response. Never serialize preview_token to a browser. */
export interface StorefrontPreviewExchangeResponse extends StorefrontPreviewSession {
  allowed_studio_orders: boolean
  allowed_chat_history: boolean
  preview_token: string
}

/** Public business labels only. No sender IDs, customer contacts or provider profiles. */
export const CHAT_ACCOUNT_LABELS = {
  whatsapp: { line7363: '+1 (617) 309-7363', line7891: '+1 (617) 309-7891' },
  imessage: { line9329: '•••• 9329', line9325: '•••• 9325', line7151: '•••• 7151' },
  facebook: { custom: 'Custom365d', women: '365d4u women', store: '365d4u' },
  email: { custom: 'support@custom365d.com', support: 'support@365d4u.com', reply: 'reply@365d4u.com' },
} as const

export function isChatAccountLabel(channel: string, value: unknown): value is string {
  if (typeof value !== 'string' || !Object.prototype.hasOwnProperty.call(CHAT_ACCOUNT_LABELS, channel)) return false
  const labels: Record<string, string> = CHAT_ACCOUNT_LABELS[channel as keyof typeof CHAT_ACCOUNT_LABELS]
  return Object.values(labels).includes(value)
}

/** The same customer-visible projection as /store/account/chat-history. */
export interface ChatHistoryPage {
  threads: {
    key: string
    channel: 'instagram' | 'whatsapp' | 'imessage' | 'facebook' | 'email' | 'apple_messages'
    instagram_handle: string | null
    account_label?: string
    last_at: string
  }[]
  selected: string | null
  messages: {
    side: 'customer' | 'support'
    at: string
    text: string | null
    attachment: 'image' | 'video' | 'audio' | 'file' | 'share' | null
    media: { key: string; type: 'image' | 'video' }[]
  }[]
  earlier: string | null
}

export interface PreviewChatHistoryResponse extends ChatHistoryPage {
  empty_reason?: 'missing_customer_email'
}

export interface PreviewStudioOrdersResponse {
  orders: StudioOrder[]
  native_orders?: NativeProductOrder[]
  count: number
  empty_reason?: 'missing_customer_email'
}

export interface PreviewStudioOrderDetailResponse {
  order: StudioOrderDetail
}

export interface PreviewCustomOrdersMeta {
  pending_approvals_count: number
}
