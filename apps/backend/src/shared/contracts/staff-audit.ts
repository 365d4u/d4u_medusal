// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
export const auditChannels = ['cli','admin_web','crm','unknown'] as const
export const auditOutcomes = ['success','denied','error'] as const
export interface StaffAuditLog {
  id: string
  occurred_at: string
  request_id: string
  actor_type: 'staff' | 'cli_staff' | 'crm_integration' | 'anonymous' | 'unknown'
  actor_id: string | null
  actor_open_id: string | null
  actor_name: string | null
  source_channel: typeof auditChannels[number]
  cli_version: string | null
  cli_command: string | null
  http_method: string
  route_template: string
  action: string
  resource_type: string | null
  resource_id: string | null
  status_code: number
  outcome: typeof auditOutcomes[number]
  duration_ms: number
  safe_summary_json: {
    body_keys: string[], query_keys: string[], error_code?: string
    scope?:string, previous_revision?:number, placement?:string, previous_version?:number|null, version?:number|null, revision?:number
    count?:number, summary?:string
    product_id?: string, before_status?: string, after_status?: string
  }
  ip_hash: string | null
  user_agent: string | null
}
export interface StaffAuditQuery extends Partial<Pick<StaffAuditLog,'source_channel'|'outcome'|'http_method'>> {
  actor_id?: string
  q?: string
  from?: string
  to?: string
  limit?: number
  offset?: number
}
export interface StaffAuditPage { logs: StaffAuditLog[], count: number, limit: number, offset: number }
