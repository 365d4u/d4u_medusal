import {
  orderProgressFocusStages,
  type AdminOrderProgressQueueItem,
  type OrderProgressFocusStage,
} from '../../../../packages/contracts/src/studio-order.ts'
import type {
  AdminOrderProgressNoticesResponse,
  LatestChatDelivery,
  LiveChatRecipientMode,
  ProgressNoticeRecipientResolution,
  StageBatchResponse,
  StageEmailDelivery,
  StageNoticeSubmitResponse,
} from '../../../../packages/contracts/src/order-progress-notices.ts'

export type NoticeStageVersion = AdminOrderProgressNoticesResponse['stage_versions'][number]
export type NoticeMediaItem = NoticeStageVersion['media'][number]
export type NoticeHistoryItem = AdminOrderProgressNoticesResponse['notices'][number]
export type NoticeDeliveryStatus = LatestChatDelivery['status']
export type StageEmailInfo = NonNullable<AdminOrderProgressNoticesResponse['email_notification']>
export type StageEmailDeliveryStatus = StageEmailDelivery['status']

export const MAX_LIVE_CHAT_NOTICE_MEDIA = 20
export const MIN_BATCH_STAGE_NOTICES = 2
export const MAX_BATCH_STAGE_NOTICES = 5

/**
 * Feature flag controlling all Item 1055 "Order Stage Live Chat Notice" UI entry points
 * and status labels inside `apps/admin`.
 *
 * Defaults to `false` (hidden) unless `NEXT_PUBLIC_ADMIN_ORDER_STAGE_LIVE_CHAT_NOTICE_ENABLED`
 * is explicitly set to `"true"`.
 */
export function isAdminOrderStageLiveChatNoticeEnabled(
  envValue = process.env.NEXT_PUBLIC_ADMIN_ORDER_STAGE_LIVE_CHAT_NOTICE_ENABLED
): boolean {
  return envValue === 'true'
}

export const STAGE_NOTICE_LABELS: Readonly<
  Record<OrderProgressFocusStage, { zh: string; en: string }>
> = Object.freeze({
  sketch: { zh: '平面稿', en: '2D Design' },
  cad: { zh: '3D 稿', en: '3D Design' },
  wax: { zh: '蜡模', en: 'Wax Mold' },
  casting: { zh: '银模', en: 'Silver Mold' },
  finished: { zh: '成品', en: 'Finished Piece' },
})

export function formatNoticeStageLabel(
  stage: OrderProgressFocusStage,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  const meta = STAGE_NOTICE_LABELS[stage]
  if (!meta) return stage
  return locale === 'en' ? meta.en : meta.zh
}

export function formatNoticeStageVersion(
  stage: OrderProgressFocusStage,
  versionNo: number,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  return `${formatNoticeStageLabel(stage, locale)} V${versionNo}`
}

/**
 * Picks the initial (stage_bucket, version_no) to focus in StageLiveChatNoticeModal:
 * 1. Exact match for (initialStageBucket, initialVersionNo) when provided and present.
 * 2. Highest version of initialStageBucket when provided.
 * 3. Latest stage in crafting order (finished -> casting -> wax -> cad -> sketch) that has visible media,
 *    selecting its highest version_no.
 */
export function resolveInitialNoticeSelection(
  stageVersions: readonly NoticeStageVersion[],
  initialStageBucket?: OrderProgressFocusStage | null,
  initialVersionNo?: number | null
): { stageBucket: OrderProgressFocusStage; versionNo: number } | null {
  if (!Array.isArray(stageVersions) || stageVersions.length === 0) return null

  const withMedia = stageVersions.filter(v => v.media.length > 0)
  const pool = withMedia.length > 0 ? withMedia : stageVersions

  if (initialStageBucket) {
    if (typeof initialVersionNo === 'number' && Number.isFinite(initialVersionNo)) {
      const exact = pool.find(
        v => v.stage_bucket === initialStageBucket && v.version_no === initialVersionNo
      )
      if (exact) {
        return { stageBucket: exact.stage_bucket, versionNo: exact.version_no }
      }
    }
    const sameStage = pool
      .filter(v => v.stage_bucket === initialStageBucket)
      .sort((a, b) => b.version_no - a.version_no)
    if (sameStage.length > 0) {
      return { stageBucket: sameStage[0].stage_bucket, versionNo: sameStage[0].version_no }
    }
  }

  for (let i = orderProgressFocusStages.length - 1; i >= 0; i -= 1) {
    const stage = orderProgressFocusStages[i]
    const candidates = pool
      .filter(v => v.stage_bucket === stage)
      .sort((a, b) => b.version_no - a.version_no)
    if (candidates.length > 0) {
      return { stageBucket: candidates[0].stage_bucket, versionNo: candidates[0].version_no }
    }
  }

  return { stageBucket: pool[0].stage_bucket, versionNo: pool[0].version_no }
}

/**
 * Returns the distinct ordered stage buckets available in stageVersions (following crafting order),
 * and the descending list of versions for a selected stage bucket.
 */
export function listAvailableNoticeStages(
  stageVersions: readonly NoticeStageVersion[]
): OrderProgressFocusStage[] {
  const present = new Set(stageVersions.map(v => v.stage_bucket))
  return orderProgressFocusStages.filter(s => present.has(s))
}

export function listVersionsForNoticeStage(
  stageVersions: readonly NoticeStageVersion[],
  stageBucket: OrderProgressFocusStage
): NoticeStageVersion[] {
  return stageVersions
    .filter(v => v.stage_bucket === stageBucket)
    .sort((a, b) => b.version_no - a.version_no)
}

/**
 * Selects all sendable media IDs for a stage version, capped at MAX_LIVE_CHAT_NOTICE_MEDIA (20).
 */
export function selectDefaultSendableMediaIds(
  media: readonly Pick<NoticeMediaItem, 'id' | 'sendable_to_live_chat'>[],
  maxCount = MAX_LIVE_CHAT_NOTICE_MEDIA
): string[] {
  const out: string[] = []
  for (const item of media) {
    if (!item.sendable_to_live_chat) continue
    out.push(item.id)
    if (out.length >= maxCount) break
  }
  return out
}

export function toggleSelectedNoticeMediaId(
  currentIds: readonly string[],
  media: Pick<NoticeMediaItem, 'id' | 'sendable_to_live_chat'>,
  maxCount = MAX_LIVE_CHAT_NOTICE_MEDIA
): { nextIds: string[]; limitReached: boolean } {
  if (!media.sendable_to_live_chat) {
    return { nextIds: [...currentIds], limitReached: false }
  }
  if (currentIds.includes(media.id)) {
    return {
      nextIds: currentIds.filter(id => id !== media.id),
      limitReached: false,
    }
  }
  if (currentIds.length >= maxCount) {
    return { nextIds: [...currentIds], limitReached: true }
  }
  return {
    nextIds: [...currentIds, media.id],
    limitReached: false,
  }
}

/**
 * Resolves the default recipient customer ID from recipient_resolution:
 * recommended -> primary -> first account -> null (no_account).
 */
export function resolveInitialRecipientCustomerId(
  resolution: ProgressNoticeRecipientResolution | null | undefined
): string | null {
  if (!resolution || resolution.mode === 'no_account' || resolution.accounts.length === 0) {
    return null
  }
  if (
    resolution.recommended_medusa_customer_id &&
    resolution.accounts.some(
      acc => acc.medusa_customer_id === resolution.recommended_medusa_customer_id
    )
  ) {
    return resolution.recommended_medusa_customer_id
  }
  const primary = resolution.accounts.find(acc => acc.is_primary)
  return primary?.medusa_customer_id ?? resolution.accounts[0].medusa_customer_id
}

/**
 * Finds the latest non-cancelled notice already sent for the given (stage_bucket, version_no)
 * to display a gentle duplicate reminder without blocking re-sending.
 */
export function findPriorNoticeForStageVersion(
  notices: readonly NoticeHistoryItem[],
  stageBucket: OrderProgressFocusStage,
  versionNo: number
): NoticeHistoryItem | null {
  const matches = notices
    .filter(
      n =>
        n.stage_bucket === stageBucket &&
        n.version_no === versionNo &&
        n.status !== 'cancelled'
    )
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
  return matches[0] ?? null
}

/**
 * Translates delivery status to clear business Chinese / English with tone metadata.
 */
export function translateNoticeDeliveryStatus(status: NoticeDeliveryStatus): {
  zh: string
  en: string
  tone: 'sending' | 'sent' | 'failed' | 'cancelled'
} {
  switch (status) {
    case 'pending':
    case 'delivering':
      return { zh: '发送中', en: 'Sending', tone: 'sending' }
    case 'sent':
      return { zh: '已送达 Live Chat', en: 'Delivered to Live Chat', tone: 'sent' }
    case 'failed':
      return { zh: '发送失败', en: 'Send Failed', tone: 'failed' }
    case 'cancelled':
      return { zh: '已取消', en: 'Cancelled', tone: 'cancelled' }
  }
}

export function translateUnsendableMediaReason(
  reason: string | null | undefined,
  locale: 'zh-CN' | 'en' = 'zh-CN'
): string {
  switch (reason) {
    case 'UNSUPPORTED_MEDIA_URL':
      return locale === 'en'
        ? 'Format not supported for Live Chat'
        : '该素材暂不支持直发聊天'
    default:
      return locale === 'en' ? 'Cannot send to Live Chat' : '暂不支持直发聊天'
  }
}

export function buildNoticeMessageWithLink(text: string, noticeUrl: string): string {
  const cleanText = text.trim()
  const cleanUrl = noticeUrl.trim()
  if (!cleanText) return cleanUrl
  if (!cleanUrl) return cleanText
  return `${cleanText}\n\nView & reply in Live Chat: ${cleanUrl}`
}

export function createNoticeRequestId(nowMs = Date.now(), randomHex?: string): string {
  const suffix =
    randomHex ??
    (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(16).slice(2, 14).padEnd(12, '0'))
  return `adm-notice-${nowMs}-${suffix}`
}

export interface QueueRowLiveChatBadge {
  kind: 'sending' | 'failed' | 'ready' | 'no_account'
  zh: string
  en: string
  clickable: boolean
  className: string
}

/**
 * Resolves the Live Chat status pill shown on each row of `/order-progress`:
 * - latest_chat_delivery pending/delivering -> "Live Chat 发送中"
 * - latest_chat_delivery failed -> "Live Chat 发送失败" (clickable to open modal & retry)
 * - otherwise falls back to live_chat_recipient_mode:
 *   - single_account / multiple_accounts -> "可直发 Live Chat"
 *   - no_account -> "无官网账号（仅短链）"
 */
export function resolveQueueRowLiveChatBadge(
  item: Pick<AdminOrderProgressQueueItem, 'latest_chat_delivery' | 'live_chat_recipient_mode'>
): QueueRowLiveChatBadge | null {
  const delivery = item.latest_chat_delivery
  if (delivery && (delivery.status === 'pending' || delivery.status === 'delivering')) {
    return {
      kind: 'sending',
      zh: 'Live Chat 发送中',
      en: 'Live Chat Sending',
      clickable: true,
      className:
        'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700/60 dark:bg-amber-950/40 dark:text-amber-200',
    }
  }
  if (delivery && delivery.status === 'failed') {
    return {
      kind: 'failed',
      zh: 'Live Chat 发送失败',
      en: 'Live Chat Failed',
      clickable: true,
      className:
        'border-red-300 bg-red-50 text-red-800 hover:bg-red-100 dark:border-red-800/70 dark:bg-red-950/40 dark:text-red-200',
    }
  }
  const mode: LiveChatRecipientMode | undefined = item.live_chat_recipient_mode
  if (mode === 'single_account' || mode === 'multiple_accounts') {
    return {
      kind: 'ready',
      zh: '可直发 Live Chat',
      en: 'Live Chat Ready',
      clickable: false,
      className:
        'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300',
    }
  }
  if (mode === 'no_account') {
    return {
      kind: 'no_account',
      zh: '无官网账号（仅短链）',
      en: 'No Account (Link Only)',
      clickable: false,
      className:
        'border-[#E5E2DC] bg-[#F7F6F3] text-muted-foreground dark:border-border dark:bg-muted',
    }
  }
  return null
}

/**
 * Counts visible media items inside a stage version so Entry A can enable/disable
 * the per-version "发送阶段通知" button cleanly.
 */
export function countVisibleMediaInVersion(
  media: readonly { is_visible: boolean }[]
): number {
  let count = 0
  for (const item of media) {
    if (item.is_visible) count += 1
  }
  return count
}

export function isStageBatchResponse(
  res: StageNoticeSubmitResponse
): res is StageBatchResponse {
  return 'batch_id' in res
}

export function isValidRecipientEmail(email: string): boolean {
  const trimmed = email.trim()
  if (!trimmed || trimmed.length > 320) return false
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)
}

export function isRecipientEmailEdited(
  inputEmail: string,
  defaultEmail: string | null | undefined
): boolean {
  const normalizedInput = inputEmail.trim().toLowerCase()
  const normalizedDefault = (defaultEmail ?? '').trim().toLowerCase()
  if (!normalizedInput) return false
  return normalizedInput !== normalizedDefault
}

export function resolveInitialNoticeChannels(
  recipientMode: LiveChatRecipientMode,
  emailNotification?: StageEmailInfo | null
): {
  sendLiveChat: boolean
  sendEmail: boolean
  recipientEmail: string
  emailOnlyMode: boolean
} {
  const defaultEmail = emailNotification?.default_email ?? ''
  const templateEnabled = Boolean(emailNotification?.template_enabled)
  const canSendEmailOnly = Boolean(emailNotification?.can_send_email_only)

  if (recipientMode === 'no_account') {
    if (canSendEmailOnly && templateEnabled) {
      return {
        sendLiveChat: false,
        sendEmail: true,
        recipientEmail: defaultEmail,
        emailOnlyMode: true,
      }
    }
    return {
      sendLiveChat: false,
      sendEmail: false,
      recipientEmail: defaultEmail,
      emailOnlyMode: false,
    }
  }

  return {
    sendLiveChat: true,
    sendEmail: templateEnabled,
    recipientEmail: defaultEmail,
    emailOnlyMode: false,
  }
}

export function resolveSingleNoticeSubmitLabel(params: {
  sendLiveChat: boolean
  sendEmail: boolean
  submitting: boolean
  locale: 'zh-CN' | 'en'
}): string {
  const isEn = params.locale === 'en'
  if (params.submitting) {
    return isEn ? 'Sending...' : '发送中...'
  }
  if (params.sendLiveChat && params.sendEmail) {
    return isEn ? 'Send Live Chat & Email' : '发送 Live Chat 并同步邮件'
  }
  if (params.sendLiveChat) {
    return isEn ? 'Send to Live Chat Only' : '仅发送至 Live Chat'
  }
  if (params.sendEmail) {
    return isEn ? 'Send Email Notice Only' : '仅发送邮件通知'
  }
  return isEn ? 'Select at least one channel' : '请选择至少一种发送方式'
}

export function resolveBatchNoticeSubmitLabel(params: {
  count: number
  sendLiveChat: boolean
  sendEmail: boolean
  submitting: boolean
  locale: 'zh-CN' | 'en'
}): string {
  const isEn = params.locale === 'en'
  if (params.submitting) {
    return isEn ? 'Sending All...' : '全部发送中...'
  }
  if (params.sendLiveChat && params.sendEmail) {
    return isEn
      ? `Send All (${params.count} · Chat + Email)`
      : `全部发送（${params.count} 单 · 聊天+汇总邮件）`
  }
  if (params.sendLiveChat) {
    return isEn
      ? `Send All to Live Chat (${params.count})`
      : `全部发送至 Live Chat（${params.count} 单）`
  }
  if (params.sendEmail) {
    return isEn
      ? `Send 1 Summary Email (${params.count} orders)`
      : `仅发送 1 封汇总邮件（${params.count} 单）`
  }
  return isEn ? 'Select at least one channel' : '请选择至少一种发送方式'
}

export function translateEmailDeliveryStatus(
  status: StageEmailDeliveryStatus,
  options?: { isBatch?: boolean }
): {
  zh: string
  en: string
  tone: 'waiting' | 'sending' | 'sent' | 'failed' | 'uncertain' | 'cancelled'
  canRetry: boolean
} {
  switch (status) {
    case 'waiting_live_chat':
      return {
        zh: options?.isBatch ? '等待全员送达' : '等待聊天送达',
        en: options?.isBatch ? 'Waiting for all chats' : 'Waiting for Live Chat',
        tone: 'waiting',
        canRetry: false,
      }
    case 'queued':
      return { zh: '排队发送中', en: 'Queued', tone: 'sending', canRetry: false }
    case 'sending':
      return { zh: '正在发送中', en: 'Sending', tone: 'sending', canRetry: false }
    case 'sent':
      return { zh: '已发送', en: 'Sent', tone: 'sent', canRetry: false }
    case 'failed':
      return { zh: '发送失败', en: 'Send Failed', tone: 'failed', canRetry: true }
    case 'uncertain':
      return {
        zh: '投递状态待核实，不可盲重发',
        en: 'Delivery status unconfirmed — check before resending',
        tone: 'uncertain',
        canRetry: false,
      }
    case 'cancelled':
      return { zh: '已取消', en: 'Cancelled', tone: 'cancelled', canRetry: false }
  }
}

export function isChatDeliveryInProgress(
  status: NoticeDeliveryStatus | null | undefined
): boolean {
  return status === 'pending' || status === 'delivering'
}

export function isEmailDeliveryInProgress(
  status: StageEmailDeliveryStatus | null | undefined
): boolean {
  return status === 'waiting_live_chat' || status === 'queued' || status === 'sending'
}

export function resolveBatchSelectionState(
  selectedCount: number
): 'too_few' | 'ready' | 'too_many' {
  if (selectedCount < MIN_BATCH_STAGE_NOTICES) return 'too_few'
  if (selectedCount > MAX_BATCH_STAGE_NOTICES) return 'too_many'
  return 'ready'
}

export function resolveManualStageNoticeState(
  selectedCount: number
): 'none' | 'single' | 'batch' | 'too_many' {
  if (selectedCount <= 0) return 'none'
  if (selectedCount === 1) return 'single'
  if (selectedCount <= MAX_BATCH_STAGE_NOTICES) return 'batch'
  return 'too_many'
}
