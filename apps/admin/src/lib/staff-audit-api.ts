import {
  auditChannels,
  auditOutcomes,
  type StaffAuditLog,
  type StaffAuditPage,
  type StaffAuditQuery,
} from '@d4u/contracts'
import { stripBasePath, withBasePath } from './base-path'
import type { AdminLocale } from './i18n'
import { notifyStaffAccessUnauthorized } from './staff-access-api'

export { auditChannels, auditOutcomes }
export type { StaffAuditLog, StaffAuditPage, StaffAuditQuery }

export type StaffAuditSourceChannel = (typeof auditChannels)[number]
export type StaffAuditOutcome = (typeof auditOutcomes)[number]

export const STAFF_AUDIT_PAGE_LIMIT = 50
export const STAFF_AUDIT_MAX_LIMIT = 100
export const STAFF_AUDIT_MAX_QUERY_LENGTH = 100

/** Filter options exposed in the compact toolbar (table rows still render `unknown`). */
export const STAFF_AUDIT_SOURCE_FILTERS = ['cli', 'admin_web', 'crm'] as const
export const STAFF_AUDIT_OUTCOME_FILTERS = ['success', 'denied', 'error'] as const

const ALLOWED_HTTP_METHODS = new Set([
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
])

export class StaffAuditApiError extends Error {
  readonly status: number
  readonly code?: string

  constructor(status: number, message: string, code?: string) {
    super(message)
    this.name = 'StaffAuditApiError'
    this.status = status
    this.code = code
  }
}

/** Fail-closed visibility check: only explicit super administrators see the Audit tab. */
export function canViewStaffAuditTab(isSuperAdmin: boolean | null | undefined): boolean {
  return isSuperAdmin === true
}

/**
 * Builds query parameters strictly matching Step 1 backend Zod `.strict()` schema for
 * `GET /admin/staff/audit-logs`. Never emits empty strings, `'all'`, or unknown keys.
 */
export function buildStaffAuditQueryParams(query: StaffAuditQuery = {}): URLSearchParams {
  const params = new URLSearchParams()

  if (typeof query.q === 'string') {
    const trimmed = query.q.trim().slice(0, STAFF_AUDIT_MAX_QUERY_LENGTH)
    if (trimmed) params.set('q', trimmed)
  }

  if (typeof query.actor_id === 'string') {
    const trimmed = query.actor_id.trim().slice(0, 128)
    if (trimmed) params.set('actor_id', trimmed)
  }

  if (
    typeof query.source_channel === 'string' &&
    (auditChannels as readonly string[]).includes(query.source_channel)
  ) {
    params.set('source_channel', query.source_channel)
  }

  if (
    typeof query.outcome === 'string' &&
    (auditOutcomes as readonly string[]).includes(query.outcome)
  ) {
    params.set('outcome', query.outcome)
  }

  if (typeof query.http_method === 'string') {
    const upper = query.http_method.trim().toUpperCase()
    if (ALLOWED_HTTP_METHODS.has(upper)) {
      params.set('http_method', upper)
    }
  }

  if (typeof query.from === 'string' && query.from.trim()) {
    params.set('from', query.from.trim())
  }

  if (typeof query.to === 'string' && query.to.trim()) {
    params.set('to', query.to.trim())
  }

  if (typeof query.limit === 'number' && Number.isFinite(query.limit)) {
    const clamped = Math.min(STAFF_AUDIT_MAX_LIMIT, Math.max(1, Math.trunc(query.limit)))
    params.set('limit', String(clamped))
  }

  if (typeof query.offset === 'number' && Number.isFinite(query.offset)) {
    const clamped = Math.min(2147483647, Math.max(0, Math.trunc(query.offset)))
    params.set('offset', String(clamped))
  }

  return params
}

export async function listStaffAuditLogs(
  query: StaffAuditQuery = {},
  signal?: AbortSignal
): Promise<StaffAuditPage> {
  const params = buildStaffAuditQueryParams(query)
  const qs = params.toString()
  const url = withBasePath(`/api/admin/staff/audit-logs${qs ? `?${qs}` : ''}`)

  const res = await fetch(url, {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    headers: { Accept: 'application/json' },
  })

  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  if (text) {
    try {
      const raw = JSON.parse(text)
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        parsed = raw as Record<string, unknown>
      }
    } catch {
      parsed = {}
    }
  }

  if (!res.ok) {
    const code = typeof parsed.code === 'string' ? parsed.code : undefined
    if (res.status === 401 && stripBasePath(url).startsWith('/api/admin/')) {
      notifyStaffAccessUnauthorized()
    }
    throw new StaffAuditApiError(res.status, `HTTP ${res.status}`, code)
  }

  const logs = Array.isArray(parsed.logs) ? (parsed.logs as StaffAuditLog[]) : []
  const count =
    typeof parsed.count === 'number' && Number.isFinite(parsed.count) && parsed.count >= 0
      ? Math.trunc(parsed.count)
      : logs.length
  const limit =
    typeof parsed.limit === 'number' && Number.isFinite(parsed.limit) && parsed.limit > 0
      ? Math.trunc(parsed.limit)
      : query.limit ?? STAFF_AUDIT_PAGE_LIMIT
  const offset =
    typeof parsed.offset === 'number' && Number.isFinite(parsed.offset) && parsed.offset >= 0
      ? Math.trunc(parsed.offset)
      : query.offset ?? 0

  return { logs, count, limit, offset }
}

/** Local timestamp precise to seconds: YYYY-MM-DD HH:mm:ss */
export function formatAuditTimestamp(iso: string | null | undefined): string {
  if (!iso || typeof iso !== 'string') return '—'
  const trimmed = iso.trim()
  if (!trimmed) return '—'
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed
  const ms = Date.parse(normalized)
  if (!Number.isFinite(ms)) return trimmed
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export function formatAuditActor(
  log: Pick<StaffAuditLog, 'actor_name' | 'actor_id' | 'actor_open_id' | 'actor_type'>,
  locale: AdminLocale = 'zh-CN'
): { primary: string; secondary: string | null } {
  const isEn = locale === 'en'
  const name = typeof log.actor_name === 'string' ? log.actor_name.trim() : ''
  const actorId = typeof log.actor_id === 'string' ? log.actor_id.trim() : ''
  const openId = typeof log.actor_open_id === 'string' ? log.actor_open_id.trim() : ''

  if (name) {
    const secondary =
      actorId && actorId !== name
        ? actorId
        : openId && openId !== name
          ? openId
          : null
    return { primary: name, secondary }
  }
  if (actorId) {
    return {
      primary: actorId,
      secondary: openId && openId !== actorId ? openId : null,
    }
  }
  if (openId) {
    return { primary: openId, secondary: null }
  }
  if (log.actor_type === 'anonymous') {
    return { primary: isEn ? 'Anonymous' : '匿名', secondary: null }
  }
  return { primary: isEn ? 'Unknown' : '未知', secondary: null }
}

export function formatAuditSourceLabel(
  sourceChannel: StaffAuditSourceChannel | string | null | undefined,
  cliVersion: string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  const isEn = locale === 'en'
  if (sourceChannel === 'cli') {
    const ver = typeof cliVersion === 'string' ? cliVersion.trim().replace(/^v/i, '') : ''
    const source = isEn ? 'Publishing tool' : '发布工具'
    return ver ? `${source} v${ver}` : source
  }
  if (sourceChannel === 'admin_web') {
    return isEn ? 'Admin' : '后台'
  }
  if (sourceChannel === 'marketing_hub') return isEn ? 'Marketing Hub' : '营销中台'
  if (sourceChannel === 'crm') {
    return 'CRM'
  }
  return isEn ? 'Unknown' : '未知'
}

export function formatAuditOutcomeLabel(
  outcome: StaffAuditOutcome | string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  const isEn = locale === 'en'
  switch (outcome) {
    case 'success':
      return isEn ? 'Success' : '成功'
    case 'denied':
      return isEn ? 'Denied' : '已拒绝'
    case 'error':
      return isEn ? 'Error' : '异常'
    default:
      return isEn ? 'Unknown' : '未知'
  }
}

export function getAuditOutcomeBadgeVariant(
  outcome: StaffAuditOutcome | string | null | undefined
): 'success' | 'warning' | 'destructive' | 'muted' {
  switch (outcome) {
    case 'success':
      return 'success'
    case 'denied':
      return 'warning'
    case 'error':
      return 'destructive'
    default:
      return 'muted'
  }
}

export function formatAuditResource(
  resourceType: string | null | undefined,
  resourceId: string | null | undefined
): string | null {
  const type = typeof resourceType === 'string' ? resourceType.trim() : ''
  const id = typeof resourceId === 'string' ? resourceId.trim() : ''
  if (type && id) return `${type} / ${id}`
  if (type) return type
  if (id) return id
  return null
}

export function formatAuditDurationMs(durationMs: number | null | undefined): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return '—'
  }
  return `${Math.round(durationMs)} ms`
}

export interface SafeSummaryView {
  bodyKeys: string[]
  queryKeys: string[]
  errorCode: string | null
  hasContent: boolean
  formattedJson: string
}

export function formatSafeSummary(
  summary: StaffAuditLog['safe_summary_json'] | null | undefined
): SafeSummaryView {
  const bodyKeys = Array.isArray(summary?.body_keys)
    ? summary.body_keys.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
    : []
  const queryKeys = Array.isArray(summary?.query_keys)
    ? summary.query_keys.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
    : []
  const errorCode =
    typeof summary?.error_code === 'string' && summary.error_code.trim()
      ? summary.error_code.trim()
      : null

  const normalized: Record<string, unknown> = {
    body_keys: bodyKeys,
    query_keys: queryKeys,
    ...(errorCode ? { error_code: errorCode } : {}),
  }
  const hasContent = bodyKeys.length > 0 || queryKeys.length > 0 || errorCode !== null

  return {
    bodyKeys,
    queryKeys,
    errorCode,
    hasContent,
    formattedJson: JSON.stringify(normalized, null, 2),
  }
}

export function formatStaffAuditError(err: unknown, locale: AdminLocale = 'zh-CN'): string {
  const isEn = locale === 'en'
  if (err instanceof StaffAuditApiError) {
    if (err.status === 401) {
      return isEn ? 'Session expired. Please sign in again.' : '登录会话已失效，请重新登录。'
    }
    if (err.status === 403) {
      return isEn ? 'Only super administrators can view audit logs.' : '仅超级管理员可查看操作审计。'
    }
    if (err.status === 400 || err.code === 'INVALID_AUDIT_FILTER') {
      return isEn ? 'Invalid filter parameters.' : '筛选条件无效，请检查后重试。'
    }
    if (err.status === 503) {
      return isEn ? 'Service temporarily unavailable. Please retry.' : '服务暂不可用，请稍后重试。'
    }
    if (err.status >= 500) {
      return isEn ? 'Unable to load records. Please retry.' : '加载失败，请稍后重试。'
    }
    return isEn ? 'Request failed. Please retry.' : '请求未能完成，请稍后重试。'
  }
  return isEn
    ? 'Network request failed. Please check your connection and retry.'
    : '网络请求失败，请检查连接后重试。'
}

const storyActions = {
  list: ['查看展示位置', 'View placements'],
  get: ['查看短视频', 'View videos'],
  validate: ['检查短视频', 'Check videos'],
  diff: ['对比变更', 'Compare changes'],
  history: ['查看历史版本', 'View version history'],
  draft: ['保存草稿', 'Save draft'],
  revoke: ['撤销草稿', 'Discard draft'],
  prepend: ['置顶短视频', 'Add videos at the top'],
  publish: ['发布短视频', 'Publish videos'],
  rollback: ['恢复历史版本', 'Restore a previous version'],
  prepare: ['准备上传素材', 'Prepare media upload'],
  complete: ['完成素材上传', 'Complete media upload'],
  media: ['上传素材', 'Upload media'],
} as const

export function formatStoriesAudit(
  log: Pick<StaffAuditLog, 'resource_type' | 'resource_id' | 'http_method' | 'route_template' |
    'cli_command' | 'action' | 'safe_summary_json'>,
  locale: AdminLocale
) {
  if (log.resource_type !== 'stories') return null
  const en = locale === 'en'
  const details = log.safe_summary_json
  const placement = log.resource_id ?? details?.placement
  const page = placement === 'homepage' ? (en ? 'Homepage' : '首页')
    : placement === 'high-custom' ? (en ? 'High Custom' : '高级定制') : null
  const resource = [en ? 'Story Videos' : '故事短视频', page].filter(Boolean).join(' / ')

  // Prefer the actual route over the optional, client-supplied command.
  const path = log.route_template.replace(/\/+$/, '')
  const last = path.split('/').pop() ?? ''
  let key = Object.hasOwn(storyActions, last) ? last
    : log.cli_command?.match(/^stories (\w+)/)?.[1] ?? log.action
  if (key === 'draft' && log.http_method === 'DELETE') key = 'revoke'
  if (log.http_method === 'GET' && !Object.hasOwn(storyActions, last)) {
    key = last === 'stories' ? 'list' : 'get'
  }
  let action: string = Object.hasOwn(storyActions, key)
    ? storyActions[key as keyof typeof storyActions][en ? 1 : 0]
    : en ? 'Manage story videos' : '管理故事短视频'
  const summary = details?.summary ?? ''
  if (key === 'prepend' && /^Prepend \d+ and publish$/.test(summary)) {
    action = en ? 'Add videos at the top and publish' : '置顶并发布短视频'
  }
  if (key === 'complete' && summary.startsWith('Complete video ')) action = en ? 'Upload video' : '上传视频'
  if (key === 'complete' && summary.startsWith('Complete poster ')) action = en ? 'Upload cover' : '上传封面'

  // Only display known fields. The original summary may contain file names.
  const parts: string[] = []
  const target = /^Rollback to version (\d+)$/.exec(summary)
  if (key === 'rollback' && target) parts.push(en ? 'Restored version ' + target[1] : '恢复版本 ' + target[1])
  if (Number.isInteger(details?.version)) {
    const before = Number.isInteger(details.previous_version) && details.previous_version !== details.version
      ? details.previous_version + ' → ' : ''
    parts.push((en ? 'Live version ' : '线上版本 ') + before + details.version)
  }
  if (Number.isInteger(details?.revision)) parts.push((en ? 'Draft revision ' : '草稿版本 ') + details.revision)
  if (Number.isInteger(details?.count)) parts.push((en ? 'Count ' : '数量 ') + details.count)
  return { action, resource, summary: parts.join(' · ') || '—' }
}

const pinActions: Record<string, [string, string]> = {
  list: ['查看置顶分类', 'View pinned categories'], get: ['查看置顶内容', 'View pinned items'],
  validate: ['检查置顶内容', 'Check pinned items'], draft: ['保存置顶草稿', 'Save draft'],
  revoke: ['撤销置顶草稿', 'Discard draft'], prepend: ['添加置顶内容', 'Pin items'],
  diff: ['对比置顶变更', 'Compare changes'], history: ['查看置顶历史', 'View version history'],
  publish: ['发布置顶内容', 'Publish pinned items'], reset: ['清空置顶并恢复默认排序', 'Restore default order'],
  rollback: ['恢复历史版本', 'Restore a previous version'],
}
const pinCategories: Record<string, [string, string]> = {
  all: ['全部', 'All'], pendant: ['吊坠', 'Pendants'], chain: ['项链', 'Chains'],
  ring: ['戒指', 'Rings'], bracelet: ['手链', 'Bracelets'], earrings: ['耳饰', 'Earrings'],
  grillz: ['牙饰', 'Grillz'], watch: ['手表', 'Watches'], glasses: ['眼镜', 'Glasses'],
  'group-product': ['组合商品', 'Sets'],
}

export function formatContentAudit(log: Parameters<typeof formatStoriesAudit>[0], locale: AdminLocale) {
  if (log.resource_type !== 'high-custom-pins' && log.resource_type !== 'high_custom_pins') return formatStoriesAudit(log, locale)
  const en = locale === 'en'
  const lang = en ? 1 : 0
  const details = log.safe_summary_json
  const last = log.route_template.replace(/\/+$/, '').split('/').pop() ?? ''
  const key = last === 'draft' && log.http_method === 'DELETE' ? 'revoke'
    : last === 'high-custom-pins' ? 'list' : Object.hasOwn(pinActions, last) ? last : 'get'
  const action = key === 'prepend' && (details.action_kind === 'prepend_publish' || details.summary?.endsWith('and publish'))
    ? (en ? 'Pin and publish items' : '置顶并发布') : pinActions[key][lang]
  const scope = log.resource_id ?? ''
  const category = Object.hasOwn(pinCategories, scope) ? pinCategories[scope][lang] : ''
  const resource = [en ? 'High Custom pins' : '高级定制置顶', category].filter(Boolean).join(' / ')
  const parts: string[] = []
  if (Number.isInteger(details.version)) parts.push((en ? 'Live version ' : '线上版本 ') + details.version)
  if (Number.isInteger(details.revision)) parts.push((en ? 'Draft revision ' : '草稿版本 ') + details.revision)
  if (Number.isInteger(details.count)) parts.push((en ? 'Count ' : '数量 ') + details.count)
  return { action, resource, summary: parts.join(' · ') || '—' }
}
