import { stripBasePath, withBasePath } from './base-path'

export const MEDIA_SYNC_PAGE_LIMIT = 30
export const MEDIA_SYNC_MAX_LIMIT = 100
export const MEDIA_SYNC_MAX_QUERY_LENGTH = 100

export const MEDIA_SYNC_STATUS_FILTERS = [
  'all',
  'needs_review',
  'failed',
  'skipped',
  'committed',
] as const
export type MediaSyncStatusFilter = (typeof MEDIA_SYNC_STATUS_FILTERS)[number]

export const MEDIA_SYNC_RANGE_FILTERS = ['today', '7d', '30d', 'all'] as const
export type MediaSyncRangeFilter = (typeof MEDIA_SYNC_RANGE_FILTERS)[number]

export const MEDIA_SYNC_DRIVE_FILTERS = ['all', '1070', '1040'] as const
export type MediaSyncDriveFilter = (typeof MEDIA_SYNC_DRIVE_FILTERS)[number]

export const MEDIA_SYNC_STAGES = ['sketch', 'cad', 'wax', 'casting', 'finished'] as const
export type MediaSyncStage = (typeof MEDIA_SYNC_STAGES)[number]

export const MEDIA_SYNC_STAGE_FILTERS = ['all', ...MEDIA_SYNC_STAGES] as const
export type MediaSyncStageFilter = (typeof MEDIA_SYNC_STAGE_FILTERS)[number]

export const MEDIA_SYNC_REASON_CODES = [
  'recycle_bin',
  'same_order_duplicate',
  'shared_content',
  'capacity_limit',
  'hidden_stage',
  'admin_protected',
  'legacy_shipping_media',
  'source_moved',
  'stage_guard',
  'remote_failed',
  'download_forbidden',
  'version_conflict',
  'rework',
  'receipt_changed',
  'invalid_media',
  'processing_failed',
  'poll_timeout',
  'busy_exhausted',
  'output_too_large',
  'incomplete_replacement',
  'unknown',
] as const
export type MediaSyncReasonCode = (typeof MEDIA_SYNC_REASON_CODES)[number]

export type MediaSyncDriveId = '1070' | '1040'

export interface MediaSyncDriveHeartbeat {
  driveId: MediaSyncDriveId | string
  status: 'idle' | 'scanning' | 'capped' | 'failed' | 'unknown'
  lastScannedAt: string | null
  scannedCount: number
  committedCount: number
  hasError: boolean
  updatedAt: string | null
}

export interface MediaSyncSummary {
  needsReview: number
  failed: number
  skipped: number
  committedToday: number
  committedInRange: number
  total: number
}

export interface MediaSyncLogItem {
  id: string
  driveId: MediaSyncDriveId | string
  orderNo: string | null
  orderId: string | null
  stage: MediaSyncStage | string
  fileName: string
  mediaKind: 'image' | 'video' | string
  bytes: number | null
  width: number | null
  height: number | null
  durationMs: number | null
  status:
    | 'pending'
    | 'processing'
    | 'processed'
    | 'committed'
    | 'skipped_protected'
    | 'skipped_ineligible'
    | 'needs_review'
    | 'failed'
    | string
  reasonCode: MediaSyncReasonCode | string
  versionHint: string | null
  retries: number
  sourceCreatedAt: string | null
  sourceUpdatedAt: string | null
  updatedAt: string
}

export interface MediaSyncLogsQuery {
  status?: MediaSyncStatusFilter
  range?: MediaSyncRangeFilter
  driveId?: MediaSyncDriveFilter
  stage?: MediaSyncStageFilter
  q?: string
  limit?: number
  offset?: number
}

export interface MediaSyncLogsResponse {
  drives: MediaSyncDriveHeartbeat[]
  summary: MediaSyncSummary
  rows: MediaSyncLogItem[]
  total: number
  limit: number
  offset: number
}

export class MediaSyncLogsApiError extends Error {
  readonly status: number
  readonly code?: string

  constructor(status: number, message: string, code?: string) {
    super(message)
    this.name = 'MediaSyncLogsApiError'
    this.status = status
    this.code = code
  }
}

type UnauthorizedHandler = () => void
let unauthorizedHandler: UnauthorizedHandler | null = null

export function registerMediaSyncLogsUnauthorizedHandler(handler: UnauthorizedHandler | null) {
  unauthorizedHandler = handler
}

export const MEDIA_SYNC_REASON_LABELS: Record<MediaSyncReasonCode, string> = {
  recycle_bin: '文件已移入网盘回收站',
  same_order_duplicate: '同单重复文件已自动去重',
  shared_content: '与其他订单素材内容重复，待确认',
  capacity_limit: '该阶段单版本数量已达上限',
  hidden_stage: '该阶段有人工隐藏记录，未自动写入',
  admin_protected: '该阶段已有人工上传素材，未覆盖',
  legacy_shipping_media: '已有老发货图，待人工确认',
  source_moved: '已入库文件在网盘中被移动目录',
  stage_guard: '订单未通过导入资格检查',
  remote_failed: '素材转码处理失败，待重新同步',
  download_forbidden: '网盘文件无下载权限，已拦截',
  version_conflict: '文件名含多个版本标识，待确认',
  rework: '返工或重做目录素材，待人工确认',
  receipt_changed: '已有入库记录发生变更，待人工确认',
  invalid_media: '文件格式或内容异常，无法识别为有效素材',
  processing_failed: '素材解析或压缩失败，待重试',
  poll_timeout: '素材处理等待超时，待重新同步',
  busy_exhausted: '同步队列繁忙且重试已达上限，待重新同步',
  output_too_large: '转码后文件体积超出上限，待人工处理',
  incomplete_replacement: '待替换的旧素材不完整，未自动覆盖',
  unknown: '待人工核查具体同步原因',
}

export const MEDIA_SYNC_STAGE_LABELS: Record<MediaSyncStage, string> = {
  sketch: '平面草图',
  cad: '3D',
  wax: '蜡模',
  casting: '银模',
  finished: '成品',
}

export const MEDIA_SYNC_DRIVE_LABELS: Record<MediaSyncDriveId, string> = {
  '1070': '设计稿盘（1070）',
  '1040': '成品盘（1040）',
}

export function formatMediaSyncDriveLabel(driveId: string | null | undefined): string {
  if (driveId === '1070') return MEDIA_SYNC_DRIVE_LABELS['1070']
  if (driveId === '1040') return MEDIA_SYNC_DRIVE_LABELS['1040']
  return driveId ? `网盘（${driveId}）` : '—'
}

export function formatMediaSyncStageLabel(stage: string | null | undefined): string {
  if (stage && Object.hasOwn(MEDIA_SYNC_STAGE_LABELS, stage)) {
    return MEDIA_SYNC_STAGE_LABELS[stage as MediaSyncStage]
  }
  return '—'
}

export function formatMediaSyncReason(
  status: string | null | undefined,
  reasonCode: string | null | undefined
): string {
  if (status === 'committed') return '—'
  if (
    (status === 'pending' || status === 'processing' || status === 'processed') &&
    (!reasonCode || reasonCode === 'unknown')
  ) {
    return '—'
  }
  if (reasonCode && Object.hasOwn(MEDIA_SYNC_REASON_LABELS, reasonCode)) {
    return MEDIA_SYNC_REASON_LABELS[reasonCode as MediaSyncReasonCode]
  }
  return MEDIA_SYNC_REASON_LABELS.unknown
}

export interface StatusBadgeMeta {
  label: string
  variant: 'success' | 'warning' | 'destructive' | 'info' | 'muted'
}

export function getMediaSyncRowStatusMeta(status: string | null | undefined): StatusBadgeMeta {
  switch (status) {
    case 'committed':
      return { label: '已入库', variant: 'success' }
    case 'needs_review':
      return { label: '待复核', variant: 'warning' }
    case 'skipped_protected':
    case 'skipped_ineligible':
      return { label: '已跳过', variant: 'muted' }
    case 'failed':
      return { label: '同步失败', variant: 'destructive' }
    case 'pending':
    case 'processing':
    case 'processed':
      return { label: '处理中', variant: 'info' }
    default:
      return { label: '待核查', variant: 'muted' }
  }
}

export function getMediaSyncDriveStatusMeta(
  drive: Pick<MediaSyncDriveHeartbeat, 'status' | 'hasError'> | null | undefined
): StatusBadgeMeta {
  if (!drive) {
    return { label: '暂无记录', variant: 'muted' }
  }
  if (drive.status === 'failed' || drive.hasError) {
    return { label: '异常', variant: 'destructive' }
  }
  if (drive.status === 'scanning' || drive.status === 'capped') {
    return { label: '扫描中', variant: 'info' }
  }
  if (drive.status === 'idle') {
    return { label: '正常空闲', variant: 'success' }
  }
  return { label: '异常', variant: 'destructive' }
}

/**
 * Generates the target link to the unified orders page:
 * - Has unique orderId -> `/unified-orders?openId=<orderId>`
 * - No orderId, has orderNo -> `/unified-orders?q=<orderNo>`
 * - Neither -> `null` (display `—`)
 */
export function buildMediaSyncOrderHref(row: {
  orderId?: string | null
  orderNo?: string | null
  order_id?: string | null
  order_no?: string | null
}): string | null {
  const rawOrderId = row.orderId ?? row.order_id
  const orderId = typeof rawOrderId === 'string' ? rawOrderId.trim() : ''
  if (orderId) {
    return `/unified-orders?openId=${encodeURIComponent(orderId)}`
  }
  const rawOrderNo = row.orderNo ?? row.order_no
  const orderNo = typeof rawOrderNo === 'string' ? rawOrderNo.trim() : ''
  if (orderNo) {
    return `/unified-orders?q=${encodeURIComponent(orderNo)}`
  }
  return null
}

/** Format timestamp in Asia/Shanghai (Beijing time) as `YYYY-MM-DD HH:mm`. */
export function formatBeijingDateTime(iso: string | null | undefined): string {
  if (!iso || typeof iso !== 'string') return '—'
  const trimmed = iso.trim()
  if (!trimmed) return '—'
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
    ? `${trimmed.replace(' ', 'T')}Z`
    : trimmed
  const ms = Date.parse(normalized)
  if (!Number.isFinite(ms)) return '—'
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(new Date(ms))
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find(part => part.type === type)?.value ?? ''
  const year = get('year')
  const month = get('month')
  const day = get('day')
  const rawHour = get('hour')
  const hour = rawHour === '24' ? '00' : rawHour
  const minute = get('minute')
  if (!year || !month || !day || !hour || !minute) return '—'
  return `${year}-${month}-${day} ${hour}:${minute}`
}

export function formatMediaBytes(bytes: number | string | null | undefined): string | null {
  if (bytes === null || bytes === undefined || bytes === '') return null
  const num = typeof bytes === 'number' ? bytes : Number(bytes)
  if (!Number.isFinite(num) || num < 0) return null
  if (num < 1024) return `${Math.round(num)} B`
  if (num < 1024 * 1024) {
    return `${Math.max(1, Math.round(num / 1024))} KB`
  }
  if (num < 1024 * 1024 * 1024) {
    return `${(num / (1024 * 1024)).toFixed(1)} MB`
  }
  return `${(num / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

export function formatMediaDuration(durationMs: number | string | null | undefined): string | null {
  if (durationMs === null || durationMs === undefined || durationMs === '') return null
  const ms = typeof durationMs === 'number' ? durationMs : Number(durationMs)
  if (!Number.isFinite(ms) || ms <= 0) return null
  const totalSeconds = Math.round(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export function formatMediaMetaLine(row: {
  mediaKind: string
  bytes: number | null
  durationMs: number | null
}): string {
  const kindLabel = row.mediaKind === 'video' ? '视频' : row.mediaKind === 'image' ? '图片' : '文件'
  const parts: string[] = [kindLabel]
  const sizeLabel = formatMediaBytes(row.bytes)
  if (sizeLabel) parts.push(sizeLabel)
  if (row.mediaKind === 'video') {
    const durationLabel = formatMediaDuration(row.durationMs)
    if (durationLabel) parts.push(durationLabel)
  }
  return parts.join(' · ')
}

export function buildMediaSyncLogsQueryParams(query: MediaSyncLogsQuery = {}): URLSearchParams {
  const params = new URLSearchParams()

  if (query.status && (MEDIA_SYNC_STATUS_FILTERS as readonly string[]).includes(query.status)) {
    params.set('status', query.status)
  }
  if (query.range && (MEDIA_SYNC_RANGE_FILTERS as readonly string[]).includes(query.range)) {
    params.set('range', query.range)
  }
  if (query.driveId && (MEDIA_SYNC_DRIVE_FILTERS as readonly string[]).includes(query.driveId)) {
    params.set('drive_id', query.driveId)
  }
  if (query.stage && (MEDIA_SYNC_STAGE_FILTERS as readonly string[]).includes(query.stage)) {
    params.set('stage', query.stage)
  }
  if (typeof query.q === 'string') {
    const cleaned = Array.from(query.q.replace(/\x00/g, '').trim())
      .slice(0, MEDIA_SYNC_MAX_QUERY_LENGTH)
      .join('')
    if (cleaned) params.set('q', cleaned)
  }
  if (typeof query.limit === 'number' && Number.isFinite(query.limit)) {
    const clamped = Math.min(MEDIA_SYNC_MAX_LIMIT, Math.max(1, Math.trunc(query.limit)))
    params.set('limit', String(clamped))
  }
  if (typeof query.offset === 'number' && Number.isFinite(query.offset)) {
    const clamped = Math.max(0, Math.trunc(query.offset))
    params.set('offset', String(clamped))
  }

  return params
}

function toSafeInt(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.trunc(value))
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return Math.max(0, Math.trunc(parsed))
  }
  return fallback
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(num) ? num : null
}

function toNullableString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

export function formatMediaSyncLogsError(err: unknown): string {
  if (err instanceof MediaSyncLogsApiError) {
    if (err.status === 401) return '登录会话已失效，请重新登录。'
    if (err.status === 403) return '当前账号无权查看素材同步日志，请联系超级管理员开通店铺设置权限。'
    if (err.status === 400) return '筛选条件无效，请调整筛选后重试。'
    if (err.status === 503) return '同步日志服务暂不可用，请稍后重试。'
    if (err.status >= 500) return '加载素材同步日志失败，请稍后重试。'
    return '请求未能完成，请稍后重试。'
  }
  return '网络请求失败，请检查连接后重试。'
}

export async function fetchMediaSyncLogs(
  params: MediaSyncLogsQuery = {},
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}
): Promise<MediaSyncLogsResponse> {
  const { signal, fetchImpl = fetch } = options
  const qs = buildMediaSyncLogsQueryParams(params).toString()
  const url = withBasePath(`/api/admin/order-media/pds-logs${qs ? `?${qs}` : ''}`)

  let res: Response
  try {
    res = await fetchImpl(url, {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      headers: { Accept: 'application/json' },
    })
  } catch (err) {
    if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw err
    }
    throw new MediaSyncLogsApiError(0, '网络请求失败', 'NETWORK_ERROR')
  }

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
      unauthorizedHandler?.()
    }
    throw new MediaSyncLogsApiError(res.status, `HTTP ${res.status}`, code)
  }

  const rawDrives = Array.isArray(parsed.drives) ? parsed.drives : []
  const drives: MediaSyncDriveHeartbeat[] = rawDrives
    .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === 'object'))
    .map(d => {
      const rawStatus = typeof d.status === 'string' ? d.status : 'unknown'
      const status: MediaSyncDriveHeartbeat['status'] =
        rawStatus === 'idle' ||
        rawStatus === 'scanning' ||
        rawStatus === 'capped' ||
        rawStatus === 'failed'
          ? rawStatus
          : 'unknown'
      return {
        driveId: typeof d.drive_id === 'string' ? d.drive_id : '',
        status,
        lastScannedAt: toNullableString(d.last_scanned_at),
        scannedCount: toSafeInt(d.scanned_count, 0),
        committedCount: toSafeInt(d.committed_count, 0),
        hasError: Boolean(d.last_error),
        updatedAt: toNullableString(d.updated_at),
      }
    })

  const rawSummary =
    parsed.summary && typeof parsed.summary === 'object'
      ? (parsed.summary as Record<string, unknown>)
      : {}
  const summary: MediaSyncSummary = {
    needsReview: toSafeInt(rawSummary.needs_review, 0),
    failed: toSafeInt(rawSummary.failed, 0),
    skipped: toSafeInt(rawSummary.skipped, 0),
    committedToday: toSafeInt(rawSummary.committed_today, 0),
    committedInRange: toSafeInt(rawSummary.committed_in_range, 0),
    total: toSafeInt(rawSummary.total, 0),
  }

  const rawRows = Array.isArray(parsed.rows) ? parsed.rows : []
  const rows: MediaSyncLogItem[] = rawRows
    .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
    .map((r, idx) => {
      const driveId = typeof r.drive_id === 'string' ? r.drive_id : ''
      const fileKey = typeof r.pds_file_id === 'string' ? r.pds_file_id : String(idx)
      return {
        id: `${driveId}:${fileKey}`,
        driveId,
        orderNo: toNullableString(r.order_no),
        orderId: toNullableString(r.order_id),
        stage: typeof r.stage_bucket === 'string' ? r.stage_bucket : '',
        fileName: typeof r.original_name === 'string' && r.original_name.trim() ? r.original_name : '—',
        mediaKind: typeof r.media_kind === 'string' ? r.media_kind : 'image',
        bytes: toNullableNumber(r.bytes),
        width: toNullableNumber(r.width),
        height: toNullableNumber(r.height),
        durationMs: toNullableNumber(r.duration_ms),
        status: typeof r.status === 'string' ? r.status : 'unknown',
        reasonCode: typeof r.reason_code === 'string' ? r.reason_code : 'unknown',
        versionHint: toNullableString(r.version_hint),
        retries: toSafeInt(r.retries, 0),
        sourceCreatedAt: toNullableString(r.source_created_at),
        sourceUpdatedAt: toNullableString(r.source_updated_at),
        updatedAt: typeof r.updated_at === 'string' ? r.updated_at : '',
      }
    })

  return {
    drives,
    summary,
    rows,
    total: toSafeInt(parsed.total, rows.length),
    limit: toSafeInt(parsed.limit, params.limit ?? MEDIA_SYNC_PAGE_LIMIT) || MEDIA_SYNC_PAGE_LIMIT,
    offset: toSafeInt(parsed.offset, params.offset ?? 0),
  }
}
