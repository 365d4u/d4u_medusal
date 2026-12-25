// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
export type CustomerProfileStatus = 'active' | 'hold' | 'merged'
export type CustomerIdentityStatus = 'pending' | 'active' | 'conflict' | 'hold' | 'revoked'

export interface AdminCustomerProfileSummary {
  customer_no: string
  crm_id: string | null
  primary_medusa_customer_id: string | null
  /** Active Medusa customer ID usable for Storefront Customer View (falls back to active non-primary identity when primary has none). */
  preview_medusa_customer_id: string | null
  primary_email: string | null
  merged_into_customer_no: string | null
  status: CustomerProfileStatus
  display_name: string | null
  phone: string | null
  contact_channel: string | null
  audit_status: string
  source: 'website' | 'legacy_flow_migration' | 'admin_manual'
  /** Active d4u_order count including recursively merged descendants on roots. Null without order access. */
  order_count: number | null
  version: number
  created_at: string
  updated_at: string
}

export interface AdminCustomerIdentity {
  id: string
  customer_no: string
  email_normalized: string
  medusa_customer_id: string | null
  is_primary: boolean
  status: CustomerIdentityStatus
  readonly conflict_peer_customer_nos?: string[]
  verified_at: string | null
  source: string
  source_id: string | null
  snapshot_at: string | null
  created_at: string
  updated_at: string
}

export interface AdminCustomerProfileQuery {
  q?: string
  status?: CustomerProfileStatus
  limit?: number
  offset?: number
}
export interface AdminCustomerProfileListResponse {
  profiles: AdminCustomerProfileSummary[]
  count: number
  limit: number
  offset: number
}

export interface AdminCustomerMergeRequest {
  request_id: string
  from_customer_no: string
  to_customer_no: string
  from_version: number
  to_version: number
  reason: string
  evidence_ref?: string | null
}
export interface AdminCustomerMergeResponse {
  request_id: string
  from_customer_no: string
  to_customer_no: string
  from_version: number
  to_version: number
  moved_identities_count: number
  merge_id: string
}
export interface AdminCustomerMergeLog {
  id: string
  request_id: string
  from_customer_no: string
  to_customer_no: string
  actor_id: string
  reason: string
  evidence_ref: string | null
  moved_identities_count: number
  created_at: string
}
export interface AdminCustomerProfileDetail extends AdminCustomerProfileSummary {
  root_customer_no: string | null
  identities: AdminCustomerIdentity[]
  merged_from_customer_nos: string[]
  merge_logs: AdminCustomerMergeLog[]
  /** Unified bespoke and standard counts respectively. Legacy keys retained for clients. */
  order_stats: { flow_count: number | null, native_count: number | null }
}
export interface AdminCustomerProfileDetailResponse { profile: AdminCustomerProfileDetail }
export interface AdminCustomerIdentityAddRequest {
  email: string
  version: number
  is_primary?: boolean
}
export interface AdminCustomerIdentityRevokeRequest { version: number }
export interface AdminCustomerIdentityResponse {
  identity: AdminCustomerIdentity
  version: number
}

export interface AdminCustomerProfileFields {
  display_name?: string | null
  phone?: string | null
  contact_channel?: string | null
}
export interface AdminCustomerProfileCreateRequest extends AdminCustomerProfileFields {
  email?: string
}
export interface AdminCustomerProfileUpdateRequest extends AdminCustomerProfileFields {
  version: number
}
export type AdminCustomerMergePreviewRequest = Pick<AdminCustomerMergeRequest,
  'from_customer_no' | 'to_customer_no' | 'from_version' | 'to_version'>
export interface AdminCustomerMergePreviewResponse extends AdminCustomerMergePreviewRequest {
  moved_identities_count: number
  affected_accounts_count: number
}
export interface AdminCustomerProfileMutationResponse {
  customer_no: string
  version: number
}
