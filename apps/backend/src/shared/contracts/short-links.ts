// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
export const shortLinkNamespaces = ['p', 'pay', 'g'] as const
export const shortLinkStatuses = ['active', 'expired', 'revoked'] as const
export const shortLinkCode = /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,31}$/
export type ShortLinkNamespace = typeof shortLinkNamespaces[number]
export type ShortLinkStatus = typeof shortLinkStatuses[number]

export interface AdminShortLinkCreateRequest {
  namespace?: 'pay' | 'g'
  target_url: string
  title?: string
  custom_code?: string
  ttl_days?: number
  entity_type?: string
  entity_ref?: string
  idempotency_key?: string
}
export interface AdminShortLinkCreateResponse {
  id: string
  namespace: ShortLinkNamespace
  code: string
  title: string | null
  short_url: string
  target_url: string
  expires_at: string
}
export interface AdminShortLinkListRequest {
  namespace?: ShortLinkNamespace
  status?: ShortLinkStatus
  q?: string
  limit?: number
  offset?: number
}
export interface AdminShortLink extends AdminShortLinkCreateResponse {
  status: ShortLinkStatus
  created_by: string | null
  created_at: string
  revoked_at: string | null
  entity_type: string | null
  entity_ref: string | null
  click_count: number
  bot_click_count: number
  last_clicked_at: string | null
}
export interface AdminShortLinkListResponse {
  links: AdminShortLink[]
  count: number
  limit: number
  offset: number
}
export interface AdminShortLinkRevokeRequest { namespace: ShortLinkNamespace; code: string }
export interface AdminShortLinkRevokeResponse { id: string; revoked_at: string }
