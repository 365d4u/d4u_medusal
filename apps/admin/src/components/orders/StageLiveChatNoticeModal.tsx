'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Film,
  Image as ImageIcon,
  Link2,
  Loader2,
  MessageSquareText,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
} from 'lucide-react'
import type {
  AdminOrderProgressNoticeResponse,
  AdminOrderProgressNoticesResponse,
  OrderProgressFocusStage,
} from '@d4u/contracts'
import { adminApi } from '@/lib/api-client'
import { formatDateTime } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import {
  buildCustomerProgressMessage,
  PROGRESS_LINK_DEFAULT_TTL_DAYS,
  resolvePreferredShareUrl,
} from '@/lib/progress-links-helpers'
import {
  buildNoticeMessageWithLink,
  createNoticeRequestId,
  findPriorNoticeForStageVersion,
  formatNoticeStageLabel,
  formatNoticeStageVersion,
  listAvailableNoticeStages,
  listVersionsForNoticeStage,
  MAX_LIVE_CHAT_NOTICE_MEDIA,
  resolveInitialNoticeSelection,
  resolveInitialRecipientCustomerId,
  selectDefaultSendableMediaIds,
  toggleSelectedNoticeMediaId,
  translateNoticeDeliveryStatus,
  translateUnsendableMediaReason,
  type NoticeHistoryItem,
  type NoticeMediaItem,
} from '@/lib/stage-live-chat-notice-helpers'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'

export interface StageLiveChatNoticeModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  orderId: string | null
  initialStageBucket?: OrderProgressFocusStage | null
  initialVersionNo?: number | null
  onSent?: () => void
}

interface SentNoticeReceipt {
  deliveryId: string
  status: AdminOrderProgressNoticeResponse['status']
  noticeUrl: string | null
  noticeExpiresAt: string | null
  recipientEmail: string
  stageBucket: OrderProgressFocusStage
  versionNo: number
  attachmentCount: number
  sentText: string
}

interface FallbackLinkReceipt {
  shareUrl: string
  expiresAt: string
  message: string
}

function statusPillClasses(tone: 'sending' | 'sent' | 'failed' | 'cancelled'): string {
  switch (tone) {
    case 'sent':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300'
    case 'sending':
      return 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200'
    case 'failed':
      return 'border-red-200 bg-red-50 text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300'
    case 'cancelled':
      return 'border-[#E5E2DC] bg-[#F7F6F3] text-muted-foreground dark:border-border dark:bg-muted'
  }
}

export function StageLiveChatNoticeModal({
  open,
  onOpenChange,
  orderId,
  initialStageBucket,
  initialVersionNo,
  onSent,
}: StageLiveChatNoticeModalProps) {
  const { locale, t } = useAdminI18n()

  const [loading, setLoading] = React.useState(false)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [data, setData] = React.useState<AdminOrderProgressNoticesResponse | null>(null)

  // Compose state
  const [selectedStage, setSelectedStage] = React.useState<OrderProgressFocusStage | null>(null)
  const [selectedVersion, setSelectedVersion] = React.useState<number | null>(null)
  const [selectedMediaIds, setSelectedMediaIds] = React.useState<string[]>([])
  const [recipientCustomerId, setRecipientCustomerId] = React.useState<string>('')
  const [messageText, setMessageText] = React.useState('')
  const [messageDirty, setMessageDirty] = React.useState(false)

  // Action states
  const [submitting, setSubmitting] = React.useState(false)
  const [submitError, setSubmitError] = React.useState<string | null>(null)
  const [sentReceipt, setSentReceipt] = React.useState<SentNoticeReceipt | null>(null)
  const [fallbackReceipt, setFallbackReceipt] = React.useState<FallbackLinkReceipt | null>(null)
  const [retryingDeliveryId, setRetryingDeliveryId] = React.useState<string | null>(null)
  const [issuingLinkDeliveryId, setIssuingLinkDeliveryId] = React.useState<string | null>(null)
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null)

  const abortRef = React.useRef<AbortController | null>(null)
  const requestIdRef = React.useRef<string>(createNoticeRequestId())
  const initializedKeyRef = React.useRef<string | null>(null)

  const resetRequestId = React.useCallback(() => {
    requestIdRef.current = createNoticeRequestId()
  }, [])

  const copyToClipboard = React.useCallback(
    async (text: string, key: string, successZh: string, successEn: string) => {
      try {
        await navigator.clipboard.writeText(text)
        setCopiedKey(key)
        toast.success(t(successZh, successEn))
        window.setTimeout(() => {
          setCopiedKey(curr => (curr === key ? null : curr))
        }, 1800)
      } catch {
        toast.error(t('复制失败，请手动选中复制', 'Copy failed. Please copy manually.'))
      }
    },
    [t]
  )

  const loadNotices = React.useCallback(
    async (opts?: { initializeSelection?: boolean }) => {
      if (!orderId) return
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      setLoading(true)
      setLoadError(null)
      try {
        const res = await adminApi.getUnifiedOrderProgressNotices(orderId, controller.signal)
        if (controller.signal.aborted) return
        setData(res)

        if (opts?.initializeSelection) {
          const initial = resolveInitialNoticeSelection(
            res.stage_versions,
            initialStageBucket,
            initialVersionNo
          )
          if (initial) {
            setSelectedStage(initial.stageBucket)
            setSelectedVersion(initial.versionNo)
            const matchedVersion = res.stage_versions.find(
              v => v.stage_bucket === initial.stageBucket && v.version_no === initial.versionNo
            )
            setSelectedMediaIds(selectDefaultSendableMediaIds(matchedVersion?.media ?? []))
            setMessageText(res.default_templates[initial.stageBucket] ?? '')
            setMessageDirty(false)
          } else {
            setSelectedStage(null)
            setSelectedVersion(null)
            setSelectedMediaIds([])
            setMessageText('')
            setMessageDirty(false)
          }

          const initialRecipient = resolveInitialRecipientCustomerId(res.recipient_resolution)
          setRecipientCustomerId(initialRecipient ?? '')
          resetRequestId()
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setLoadError(
            err instanceof Error
              ? err.message
              : t('加载阶段通知数据失败，请重试', 'Failed to load stage notice data.')
          )
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    },
    [orderId, initialStageBucket, initialVersionNo, resetRequestId, t]
  )

  React.useEffect(() => {
    if (!open || !orderId) {
      abortRef.current?.abort()
      initializedKeyRef.current = null
      return
    }
    const openKey = `${orderId}:${initialStageBucket ?? ''}:${initialVersionNo ?? ''}`
    if (initializedKeyRef.current === openKey) return
    initializedKeyRef.current = openKey

    setData(null)
    setSubmitError(null)
    setSentReceipt(null)
    setFallbackReceipt(null)
    setCopiedKey(null)
    void loadNotices({ initializeSelection: true })

    return () => {
      abortRef.current?.abort()
    }
  }, [open, orderId, initialStageBucket, initialVersionNo, loadNotices])

  const availableStages = React.useMemo(
    () => (data ? listAvailableNoticeStages(data.stage_versions) : []),
    [data]
  )

  const versionsForStage = React.useMemo(
    () =>
      data && selectedStage
        ? listVersionsForNoticeStage(data.stage_versions, selectedStage)
        : [],
    [data, selectedStage]
  )

  const activeStageVersion = React.useMemo(() => {
    if (!data || !selectedStage || selectedVersion === null) return null
    return (
      data.stage_versions.find(
        v => v.stage_bucket === selectedStage && v.version_no === selectedVersion
      ) ?? null
    )
  }, [data, selectedStage, selectedVersion])

  const sendableMediaCount = React.useMemo(() => {
    if (!activeStageVersion) return 0
    return activeStageVersion.media.filter(m => m.sendable_to_live_chat).length
  }, [activeStageVersion])

  const priorNotice = React.useMemo(() => {
    if (!data || !selectedStage || selectedVersion === null) return null
    return findPriorNoticeForStageVersion(data.notices, selectedStage, selectedVersion)
  }, [data, selectedStage, selectedVersion])

  const handleSelectStage = (stage: OrderProgressFocusStage) => {
    if (!data) return
    const nextVersions = listVersionsForNoticeStage(data.stage_versions, stage)
    const latest = nextVersions[0]
    setSelectedStage(stage)
    setSelectedVersion(latest?.version_no ?? null)
    setSelectedMediaIds(selectDefaultSendableMediaIds(latest?.media ?? []))
    if (!messageDirty) {
      setMessageText(data.default_templates[stage] ?? '')
    }
    setSubmitError(null)
    setSentReceipt(null)
    resetRequestId()
  }

  const handleSelectVersion = (versionNo: number) => {
    if (!data || !selectedStage) return
    const matched = data.stage_versions.find(
      v => v.stage_bucket === selectedStage && v.version_no === versionNo
    )
    setSelectedVersion(versionNo)
    setSelectedMediaIds(selectDefaultSendableMediaIds(matched?.media ?? []))
    setSubmitError(null)
    setSentReceipt(null)
    resetRequestId()
  }

  const handleToggleMedia = (media: NoticeMediaItem) => {
    const { nextIds, limitReached } = toggleSelectedNoticeMediaId(selectedMediaIds, media)
    if (limitReached) {
      toast.info(
        t(
          `单次通知最多勾选 ${MAX_LIVE_CHAT_NOTICE_MEDIA} 件素材`,
          `Select up to ${MAX_LIVE_CHAT_NOTICE_MEDIA} items per notice.`
        )
      )
      return
    }
    setSelectedMediaIds(nextIds)
    setSubmitError(null)
    resetRequestId()
  }

  const handleSelectAllMedia = () => {
    if (!activeStageVersion) return
    setSelectedMediaIds(selectDefaultSendableMediaIds(activeStageVersion.media))
    setSubmitError(null)
    resetRequestId()
  }

  const handleClearMedia = () => {
    setSelectedMediaIds([])
    setSubmitError(null)
    resetRequestId()
  }

  const handleSendLiveChat = async () => {
    if (!orderId || !data || !selectedStage || selectedVersion === null || submitting) return
    const trimmedText = messageText.trim()
    if (!recipientCustomerId) {
      setSubmitError(t('请先选择客户的官网接收账号', 'Please select a customer account first.'))
      return
    }
    if (selectedMediaIds.length === 0) {
      setSubmitError(t('请至少勾选 1 件可发送的素材', 'Please select at least 1 media item.'))
      return
    }
    if (!trimmedText) {
      setSubmitError(t('请填写发送给客户的英文话术', 'Please enter a message for the customer.'))
      return
    }

    setSubmitting(true)
    setSubmitError(null)
    try {
      const res = await adminApi.sendUnifiedOrderProgressNotice(orderId, {
        stage_bucket: selectedStage,
        version_no: selectedVersion,
        media_ids: selectedMediaIds,
        text: trimmedText,
        medusa_customer_id: recipientCustomerId,
        create_notice_link: true,
        request_id: requestIdRef.current,
      })

      let finalUrl = res.notice_url
      let finalExpiresAt = res.notice_expires_at
      if (!finalUrl) {
        try {
          const linkRes = await adminApi.issueUnifiedOrderProgressNoticeLink(orderId, res.delivery_id)
          finalUrl = linkRes.notice_url
          finalExpiresAt = linkRes.notice_expires_at
        } catch {
          // Receipt still succeeds; operator can copy link from history row
        }
      }

      setSentReceipt({
        deliveryId: res.delivery_id,
        status: res.status,
        noticeUrl: finalUrl,
        noticeExpiresAt: finalExpiresAt,
        recipientEmail: res.recipient_email,
        stageBucket: res.stage_bucket,
        versionNo: res.version_no,
        attachmentCount: res.attachment_count,
        sentText: trimmedText,
      })
      resetRequestId()
      toast.success(
        res.status === 'sent'
          ? t('已送达客户 Live Chat', 'Delivered to customer Live Chat.')
          : t('已提交发送至 Live Chat', 'Submitted to Live Chat.')
      )
      await loadNotices({ initializeSelection: false })
      onSent?.()
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : t('发送失败，请稍后重试', 'Failed to send notice. Please try again.')
      )
    } finally {
      setSubmitting(false)
    }
  }

  const handleFallbackProgressLink = async () => {
    if (!orderId || !data || submitting) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const res = await adminApi.createOrderProgressLink({
        items: [{ order_id: orderId, amount_cents: 0 }],
        ttl_days: PROGRESS_LINK_DEFAULT_TTL_DAYS,
        currency_code: 'usd',
        create_short_link: true,
      })
      const shareUrl = resolvePreferredShareUrl(res)
      const message = buildCustomerProgressMessage({
        url: shareUrl,
        itemCount: 1,
        totalAmountCents: 0,
        orderNumbers: [data.order.order_no],
        includesStandard: data.order.fulfillment_mode === 'standard',
      })
      setFallbackReceipt({
        shareUrl,
        expiresAt: res.expires_at,
        message,
      })
      await copyToClipboard(
        message,
        'fallback-msg-auto',
        '免登录进度链接与英文话术已复制',
        'Progress link and message copied'
      )
      onSent?.()
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : t('生成免登录进度链接失败，请重试', 'Failed to generate progress link.')
      )
    } finally {
      setSubmitting(false)
    }
  }

  const handleRetryNotice = async (notice: NoticeHistoryItem) => {
    if (!orderId || retryingDeliveryId) return
    setRetryingDeliveryId(notice.delivery_id)
    try {
      await adminApi.retryUnifiedOrderProgressNotice(orderId, notice.delivery_id)
      toast.success(t('已重新提交发送至 Live Chat', 'Notice re-queued for Live Chat delivery.'))
      await loadNotices({ initializeSelection: false })
      onSent?.()
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : t('重试失败，请稍后再试', 'Retry failed.')
      )
    } finally {
      setRetryingDeliveryId(null)
    }
  }

  const handleCopyHistoryNoticeLink = async (notice: NoticeHistoryItem) => {
    if (!orderId || issuingLinkDeliveryId) return
    setIssuingLinkDeliveryId(notice.delivery_id)
    try {
      const res = await adminApi.issueUnifiedOrderProgressNoticeLink(orderId, notice.delivery_id)
      await copyToClipboard(
        res.notice_url,
        `history-link-${notice.delivery_id}`,
        '7 天聊天直达短链已复制',
        '7-day Live Chat link copied'
      )
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : t('获取聊天短链失败，请重试', 'Failed to issue chat link.')
      )
    } finally {
      setIssuingLinkDeliveryId(null)
    }
  }

  const recipientMode = data?.recipient_resolution.mode ?? null
  const primaryAccount = data?.recipient_resolution.accounts[0] ?? null
  const isNoAccount = recipientMode === 'no_account'
  const fallbackEligible = data?.recipient_resolution.fallback_track_eligible ?? false
  const canSendLiveChat =
    !loading &&
    !submitting &&
    Boolean(data) &&
    !isNoAccount &&
    Boolean(recipientCustomerId) &&
    selectedStage !== null &&
    selectedVersion !== null &&
    selectedMediaIds.length > 0 &&
    messageText.trim().length > 0

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-3xl max-h-[88vh] flex flex-col gap-0 p-0 overflow-hidden bg-[#FFFFFF] border-[#E5E2DC] dark:border-border dark:bg-card"
        data-testid="stage-live-chat-notice-modal"
      >
        {/* Fixed Header */}
        <DialogHeader className="shrink-0 border-b border-[#E5E2DC] bg-[#FFFFFF] px-6 py-4 pr-12 dark:border-border dark:bg-card">
          <div className="flex flex-wrap items-center gap-2">
            <DialogTitle className="text-base font-semibold tracking-tight text-[#0B0B0B] dark:text-foreground">
              {t('发送阶段通知', 'Send Stage Progress Notice')}
            </DialogTitle>
            {data ? (
              <span className="rounded bg-[#0B0B0B] px-2 py-0.5 font-mono text-xs font-semibold text-white dark:bg-primary dark:text-primary-foreground">
                {data.order.order_no}
              </span>
            ) : null}
            {data?.order.customer_no ? (
              <span className="rounded border border-[#E5E2DC] bg-[#F7F6F3] px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground dark:border-border dark:bg-muted">
                {data.order.customer_no}
              </span>
            ) : null}
          </div>
          <DialogDescription className="truncate text-xs text-muted-foreground">
            {data
              ? data.order.title
              : t(
                  '直发官网 Live Chat（同步留档 CRM 收件箱），并生成 7 天聊天直达短链',
                  'Send stage updates directly to customer Live Chat and archive in CRM inbox.'
                )}
          </DialogDescription>
        </DialogHeader>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {loading && !data ? (
            <div className="space-y-3" data-testid="notice-modal-loading">
              <Skeleton className="h-14 w-full rounded-lg" />
              <Skeleton className="h-36 w-full rounded-lg" />
              <Skeleton className="h-24 w-full rounded-lg" />
            </div>
          ) : loadError ? (
            <Alert variant="destructive" data-testid="notice-modal-load-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('加载失败', 'Load Failed')}</AlertTitle>
              <AlertDescription className="mt-1.5 flex items-center justify-between gap-2 text-xs">
                <span>{loadError}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void loadNotices({ initializeSelection: true })}
                >
                  <RefreshCw className="h-3 w-3" />
                  {t('重试', 'Retry')}
                </Button>
              </AlertDescription>
            </Alert>
          ) : data ? (
            <>
              {/* 1. 客户接收账号区（三态清晰） */}
              <section
                className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3]/70 px-3.5 py-3 dark:border-border dark:bg-muted/30"
                data-testid="notice-recipient-section"
                data-recipient-mode={data.recipient_resolution.mode}
              >
                {recipientMode === 'single_account' && primaryAccount ? (
                  <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-start gap-2 min-w-0">
                      <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-emerald-600" />
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-xs font-medium text-[#0B0B0B] dark:text-foreground">
                          {t(
                            '将直发至客户官网 Live Chat，并自动同步留档到 CRM 收件箱（标「系统通知 — 订单进度」）',
                            'Delivers directly to customer Live Chat and archives in CRM inbox (System Notice — Order Progress).'
                          )}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {t('接收账号：', 'Recipient: ')}
                          <span
                            className="font-mono font-semibold text-[#0B0B0B] dark:text-foreground"
                            data-testid="notice-single-account-email"
                          >
                            {primaryAccount.email}
                          </span>
                        </p>
                      </div>
                    </div>
                  </div>
                ) : recipientMode === 'multiple_accounts' ? (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-600" />
                      <Label
                        htmlFor="notice-recipient-select"
                        className="text-xs font-semibold text-[#0B0B0B] dark:text-foreground"
                      >
                        {t(
                          '该客户关联多个官网账号，请选择本次接收邮箱',
                          'Multiple storefront accounts found — select the recipient email'
                        )}
                      </Label>
                    </div>
                    <Select
                      value={recipientCustomerId}
                      onValueChange={val => {
                        setRecipientCustomerId(val)
                        setSubmitError(null)
                        resetRequestId()
                      }}
                    >
                      <SelectTrigger
                        id="notice-recipient-select"
                        className="h-9 bg-[#FFFFFF] border-[#E5E2DC] text-xs font-mono"
                        data-testid="notice-recipient-select"
                      >
                        <SelectValue placeholder={t('请选择客户官网邮箱', 'Select customer email')} />
                      </SelectTrigger>
                      <SelectContent>
                        {data.recipient_resolution.accounts.map(acc => {
                          const isRecommended =
                            acc.medusa_customer_id ===
                            data.recipient_resolution.recommended_medusa_customer_id
                          return (
                            <SelectItem
                              key={acc.medusa_customer_id}
                              value={acc.medusa_customer_id}
                            >
                              <span className="font-mono">{acc.email}</span>
                              {acc.is_primary || isRecommended
                                ? ` · ${t('推荐主账号', 'Primary')}`
                                : ''}
                            </SelectItem>
                          )
                        })}
                      </SelectContent>
                    </Select>
                    <p className="text-[11px] text-muted-foreground">
                      {t(
                        '将直发至所选官网账号的 Live Chat，并自动同步留档到 CRM 收件箱（标「系统通知 — 订单进度」）。',
                        'Delivers to the selected account Live Chat and archives in CRM inbox.'
                      )}
                    </p>
                  </div>
                ) : (
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <div className="space-y-1 text-xs">
                      <p
                        className="font-semibold text-[#0B0B0B] dark:text-foreground"
                        data-testid="notice-no-account-banner"
                      >
                        {t(
                          '该客户暂未注册官网账号，无法直发 Live Chat',
                          'This customer has not registered a storefront account and cannot receive Live Chat messages directly.'
                        )}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {fallbackEligible
                          ? t(
                              '可直接点击底部按钮生成「免登录进度链接」并复制英文话术，通过 WhatsApp、IG 或邮件发给客户。',
                              'Generate a login-free progress link and copy the English message below to share via WhatsApp, Instagram, or email.'
                            )
                          : t(
                              '该订单暂不支持生成免登录进度链接，请在订单详情核对客户信息。',
                              'Login-free progress link is unavailable for this order.'
                            )}
                      </p>
                    </div>
                  </div>
                )}
              </section>

              {/* 发送成功回执卡（Live Chat 成功） */}
              {sentReceipt ? (
                <section
                  data-testid="notice-sent-receipt"
                  className="rounded-xl border-2 border-[#0B0B0B] bg-[#FFFFFF] p-4 space-y-3 dark:border-primary dark:bg-background"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" />
                      <span className="text-sm font-semibold text-[#0B0B0B] dark:text-foreground">
                        {t('阶段通知已发送', 'Stage Notice Sent')}
                      </span>
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusPillClasses(
                          translateNoticeDeliveryStatus(sentReceipt.status).tone
                        )}`}
                        data-testid="notice-receipt-status"
                      >
                        {sentReceipt.status === 'sent'
                          ? t('已送达 Live Chat', 'Delivered to Live Chat')
                          : t('已提交发送', 'Submitted')}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSentReceipt(null)}
                      className="text-xs font-medium text-muted-foreground underline-offset-4 hover:text-[#0B0B0B] hover:underline cursor-pointer"
                      data-testid="notice-receipt-compose-again"
                    >
                      {t('继续发送其他阶段', 'Send Another Stage')}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
                    <span className="font-medium text-[#0B0B0B] dark:text-foreground">
                      {formatNoticeStageVersion(
                        sentReceipt.stageBucket,
                        sentReceipt.versionNo,
                        locale
                      )}
                    </span>
                    <span>
                      {t(`已附 ${sentReceipt.attachmentCount} 件素材`, `${sentReceipt.attachmentCount} media item(s)`)}
                    </span>
                    <span className="font-mono">{sentReceipt.recipientEmail}</span>
                  </div>

                  {sentReceipt.noticeUrl ? (
                    <div className="space-y-2.5">
                      <div className="flex flex-col gap-2 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between dark:border-border dark:bg-muted/40">
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                            <Link2 className="h-3 w-3" />
                            <span>{t('7 天聊天直达短链', '7-Day Live Chat Link')}</span>
                            {sentReceipt.noticeExpiresAt ? (
                              <span className="tabular-nums">
                                · {t('有效至 ', 'Expires ')}
                                {formatDateTime(sentReceipt.noticeExpiresAt, locale)}
                              </span>
                            ) : null}
                          </div>
                          <div
                            className="break-all font-mono text-xs font-semibold text-[#0B0B0B] dark:text-foreground"
                            data-testid="notice-receipt-url"
                          >
                            {sentReceipt.noticeUrl}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <Button
                            type="button"
                            size="sm"
                            className="h-8 bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 text-xs"
                            onClick={() =>
                              void copyToClipboard(
                                sentReceipt.noticeUrl!,
                                'receipt-url',
                                '聊天直达短链已复制',
                                'Chat link copied'
                              )
                            }
                            data-testid="notice-copy-link-btn"
                          >
                            {copiedKey === 'receipt-url' ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            {t('复制短链', 'Copy Link')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8 border-[#0B0B0B] bg-[#FFFFFF] text-[#0B0B0B] hover:bg-[#F7F6F3] text-xs"
                            onClick={() =>
                              void copyToClipboard(
                                buildNoticeMessageWithLink(
                                  sentReceipt.sentText,
                                  sentReceipt.noticeUrl!
                                ),
                                'receipt-msg-url',
                                '英文话术与聊天短链已复制',
                                'Message and chat link copied'
                              )
                            }
                            data-testid="notice-copy-msg-link-btn"
                          >
                            {copiedKey === 'receipt-msg-url' ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : (
                              <MessageSquareText className="h-3.5 w-3.5" />
                            )}
                            {t('复制英文话术+短链', 'Copy Message + Link')}
                          </Button>
                        </div>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        {t(
                          '提示：客户点击该直达短链即可快速进入官网 Live Chat 查看本次素材并回复，方便您同步发至 WhatsApp / IG / 邮件提醒。',
                          'Tip: Share this link via WhatsApp, Instagram, or email so the customer can jump straight into Live Chat to review and reply.'
                        )}
                      </p>
                    </div>
                  ) : null}
                </section>
              ) : null}

              {/* 无账号回退：免登录进度链接回执卡 */}
              {fallbackReceipt ? (
                <section
                  data-testid="notice-fallback-receipt"
                  className="rounded-xl border-2 border-[#0B0B0B] bg-[#FFFFFF] p-4 space-y-2.5 dark:border-primary dark:bg-background"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#0B0B0B] dark:text-foreground">
                    <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                    <span>{t('免登录进度链接已生成', 'Login-Free Progress Link Ready')}</span>
                  </div>
                  <div className="flex flex-col gap-2 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <span
                      className="break-all font-mono text-xs font-semibold text-[#0B0B0B]"
                      data-testid="notice-fallback-url"
                    >
                      {fallbackReceipt.shareUrl}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 text-xs"
                        onClick={() =>
                          void copyToClipboard(
                            fallbackReceipt.shareUrl,
                            'fallback-url',
                            '免登录进度链接已复制',
                            'Progress link copied'
                          )
                        }
                      >
                        {copiedKey === 'fallback-url' ? (
                          <Check className="h-3 w-3" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {t('复制链接', 'Copy Link')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 border-[#E5E2DC] bg-[#FFFFFF] text-xs"
                        onClick={() =>
                          void copyToClipboard(
                            fallbackReceipt.message,
                            'fallback-msg',
                            '英文话术已复制',
                            'Message copied'
                          )
                        }
                      >
                        {copiedKey === 'fallback-msg' ? (
                          <Check className="h-3 w-3" />
                        ) : (
                          <MessageSquareText className="h-3 w-3" />
                        )}
                        {t('复制英文话术', 'Copy Message')}
                      </Button>
                    </div>
                  </div>
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    {fallbackReceipt.message}
                  </p>
                </section>
              ) : null}

              {/* 2. 阶段 / 版本选择 & 素材勾选网格 & 英文话术（发送中/未发送时展示） */}
              {!sentReceipt && !isNoAccount ? (
                <div className="space-y-4">
                  {/* 阶段 & 版本选择栏 */}
                  <section className="space-y-2.5" data-testid="notice-stage-picker">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#0B0B0B] dark:text-foreground">
                        {t('选择阶段与版本', 'Stage & Version')}
                      </span>
                      {activeStageVersion ? (
                        <div className="flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                          <span data-testid="notice-selected-media-count">
                            {t(
                              `已选 ${selectedMediaIds.length} / ${sendableMediaCount} 件（最多 ${MAX_LIVE_CHAT_NOTICE_MEDIA} 件）`,
                              `${selectedMediaIds.length} / ${sendableMediaCount} selected (max ${MAX_LIVE_CHAT_NOTICE_MEDIA})`
                            )}
                          </span>
                          {sendableMediaCount > 0 ? (
                            <>
                              <button
                                type="button"
                                onClick={handleSelectAllMedia}
                                className="font-medium text-[#0B0B0B] hover:underline underline-offset-2 cursor-pointer dark:text-foreground"
                                data-testid="notice-select-all-media-btn"
                              >
                                {t('全选', 'All')}
                              </button>
                              <button
                                type="button"
                                onClick={handleClearMedia}
                                className="text-muted-foreground hover:text-[#0B0B0B] hover:underline underline-offset-2 cursor-pointer"
                                data-testid="notice-clear-media-btn"
                              >
                                {t('清空', 'Clear')}
                              </button>
                            </>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    {availableStages.length === 0 ? (
                      <div
                        className="rounded-lg border border-dashed border-[#E5E2DC] bg-[#F7F6F3]/60 px-4 py-6 text-center text-xs text-muted-foreground"
                        data-testid="notice-no-media-empty"
                      >
                        <ImageIcon className="mx-auto mb-1.5 h-5 w-5 text-muted-foreground/60" />
                        {t(
                          '当前订单暂无公开的阶段素材，请先在阶段素材区上传并设为公开后再发送通知。',
                          'No visible stage media found. Upload and unhide media first.'
                        )}
                      </div>
                    ) : (
                      <>
                        {/* Stage Pills + Version Pills */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {availableStages.map(stage => {
                              const active = stage === selectedStage
                              return (
                                <button
                                  key={stage}
                                  type="button"
                                  onClick={() => handleSelectStage(stage)}
                                  data-testid={`notice-stage-tab-${stage}`}
                                  aria-pressed={active}
                                  className={
                                    active
                                      ? 'rounded-full border border-[#0B0B0B] bg-[#0B0B0B] px-3 py-1 text-xs font-medium text-white cursor-pointer dark:border-primary dark:bg-primary dark:text-primary-foreground'
                                      : 'rounded-full border border-[#E5E2DC] bg-[#FFFFFF] px-3 py-1 text-xs font-medium text-[#0B0B0B] hover:border-[#0B0B0B] cursor-pointer dark:border-border dark:bg-background dark:text-foreground'
                                  }
                                >
                                  {formatNoticeStageLabel(stage, locale)}
                                </button>
                              )
                            })}
                          </div>

                          {versionsForStage.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1">
                              {versionsForStage.map(ver => {
                                const active = ver.version_no === selectedVersion
                                return (
                                  <button
                                    key={ver.version_no}
                                    type="button"
                                    onClick={() => handleSelectVersion(ver.version_no)}
                                    data-testid={`notice-version-tab-v${ver.version_no}`}
                                    aria-pressed={active}
                                    className={
                                      active
                                        ? 'rounded-md border border-[#0B0B0B] bg-[#0B0B0B] px-2 py-0.5 font-mono text-[11px] font-semibold text-white cursor-pointer'
                                        : 'rounded-md border border-[#E5E2DC] bg-[#FFFFFF] px-2 py-0.5 font-mono text-[11px] font-medium text-[#0B0B0B] hover:border-[#0B0B0B] cursor-pointer'
                                    }
                                  >
                                    V{ver.version_no}
                                  </button>
                                )
                              })}
                            </div>
                          ) : null}
                        </div>

                        {/* 防手抖重复提醒条（温和提示，不锁死发送按钮） */}
                        {priorNotice ? (
                          <div
                            data-testid="notice-duplicate-reminder"
                            className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-xs text-amber-950 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200"
                          >
                            <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700" />
                            <span>
                              {t(
                                `该阶段 V${priorNotice.version_no} 已于 ${formatDateTime(priorNotice.created_at, locale)} 由 ${priorNotice.operator_name || '运营人员'} 发送过，确认无误后仍可再次发送。`,
                                `V${priorNotice.version_no} for this stage was already sent on ${formatDateTime(priorNotice.created_at, locale)} by ${priorNotice.operator_name || 'staff'}. You may still send again if needed.`
                              )}
                            </span>
                          </div>
                        ) : null}

                        {/* 缩略图勾选网格 */}
                        {activeStageVersion ? (
                          <div
                            className="grid grid-cols-3 sm:grid-cols-4 gap-2.5"
                            data-testid="notice-media-grid"
                          >
                            {activeStageVersion.media.map(media => {
                              const checked = selectedMediaIds.includes(media.id)
                              const disabled = !media.sendable_to_live_chat
                              const reasonText = disabled
                                ? translateUnsendableMediaReason(media.unsendable_reason, locale)
                                : null

                              return (
                                <button
                                  key={media.id}
                                  type="button"
                                  disabled={disabled}
                                  onClick={() => handleToggleMedia(media)}
                                  title={reasonText ?? media.file_name}
                                  data-testid={`notice-media-card-${media.id}`}
                                  data-selected={checked ? 'true' : 'false'}
                                  data-sendable={media.sendable_to_live_chat ? 'true' : 'false'}
                                  className={`group relative overflow-hidden rounded-lg border text-left transition-colors ${
                                    disabled
                                      ? 'cursor-not-allowed border-[#E5E2DC] bg-[#F7F6F3] opacity-55'
                                      : checked
                                        ? 'cursor-pointer border-2 border-[#0B0B0B] bg-[#FFFFFF] dark:border-primary'
                                        : 'cursor-pointer border-[#E5E2DC] bg-[#FFFFFF] hover:border-[#0B0B0B]/60'
                                  }`}
                                >
                                  <div className="relative aspect-[4/3] w-full overflow-hidden bg-[#F5F4F1]">
                                    {media.media_type === 'video' ? (
                                      <div className="flex h-full w-full flex-col items-center justify-center gap-1 bg-[#141414] text-white">
                                        <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white/15">
                                          <Play className="h-3.5 w-3.5 fill-white text-white" />
                                        </span>
                                        <span className="inline-flex items-center gap-1 text-[10px] text-white/80">
                                          <Film className="h-2.5 w-2.5" />
                                          {t('视频', 'Video')}
                                        </span>
                                      </div>
                                    ) : (
                                      <div className="flex h-full w-full items-center justify-center p-1">
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img
                                          src={media.url}
                                          alt={media.file_name}
                                          loading="lazy"
                                          className={`h-full w-full object-contain ${
                                            disabled ? 'grayscale' : ''
                                          }`}
                                        />
                                      </div>
                                    )}

                                    {/* Top-right Checkbox Indicator */}
                                    <span
                                      aria-hidden="true"
                                      className={`absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded border transition-colors ${
                                        disabled
                                          ? 'border-[#D4D0C8] bg-[#EAE7E0] text-muted-foreground'
                                          : checked
                                            ? 'border-[#0B0B0B] bg-[#0B0B0B] text-white'
                                            : 'border-[#0B0B0B]/40 bg-[#FFFFFF] text-transparent'
                                      }`}
                                    >
                                      <Check className="h-3 w-3" />
                                    </span>
                                  </div>

                                  <div className="border-t border-[#E5E2DC] bg-[#FFFFFF] px-2 py-1.5 dark:border-border dark:bg-card">
                                    <div className="truncate text-[11px] font-medium text-[#0B0B0B] dark:text-foreground">
                                      {media.file_name}
                                    </div>
                                    {reasonText ? (
                                      <div className="truncate text-[10px] text-amber-800 dark:text-amber-300">
                                        {reasonText}
                                      </div>
                                    ) : null}
                                  </div>
                                </button>
                              )
                            })}
                          </div>
                        ) : null}
                      </>
                    )}
                  </section>

                  {/* 3. 英文话术编辑区 */}
                  {availableStages.length > 0 && selectedStage ? (
                    <section className="space-y-1.5" data-testid="notice-message-section">
                      <div className="flex items-center justify-between gap-2">
                        <Label
                          htmlFor="notice-message-textarea"
                          className="text-xs font-semibold text-[#0B0B0B] dark:text-foreground"
                        >
                          {t('英文通知话术', 'English Message')}
                        </Label>
                        {messageDirty ? (
                          <button
                            type="button"
                            onClick={() => {
                              setMessageText(data.default_templates[selectedStage] ?? '')
                              setMessageDirty(false)
                              resetRequestId()
                            }}
                            className="text-[11px] font-medium text-muted-foreground hover:text-[#0B0B0B] hover:underline underline-offset-2 cursor-pointer"
                            data-testid="notice-reset-template-btn"
                          >
                            {t('恢复该阶段默认话术', 'Reset to Stage Default')}
                          </button>
                        ) : (
                          <span className="text-[11px] text-muted-foreground">
                            {t('已按所选阶段自动预填，可直接微调', 'Pre-filled for this stage')}
                          </span>
                        )}
                      </div>
                      <Textarea
                        id="notice-message-textarea"
                        rows={3}
                        value={messageText}
                        onChange={e => {
                          setMessageText(e.target.value)
                          setMessageDirty(true)
                          setSubmitError(null)
                          resetRequestId()
                        }}
                        placeholder={t(
                          '输入发给客户的英文通知文案...',
                          'Write the English progress update for the customer...'
                        )}
                        className="border-[#E5E2DC] bg-[#FFFFFF] text-xs leading-relaxed focus-visible:ring-[#0B0B0B]/20"
                        data-testid="notice-message-textarea"
                      />
                    </section>
                  ) : null}
                </div>
              ) : null}

              {submitError ? (
                <Alert variant="destructive" data-testid="notice-submit-error">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription className="text-xs">{submitError}</AlertDescription>
                </Alert>
              ) : null}

              {/* 4. 本单通知记录区 */}
              <section
                className="space-y-2.5 border-t border-[#E5E2DC] pt-4 dark:border-border"
                data-testid="notice-history-section"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h4 className="text-xs font-semibold text-[#0B0B0B] dark:text-foreground">
                      {t('本单通知记录', 'Notice History')}
                    </h4>
                    <Badge variant="muted" className="px-1.5 py-0 text-[10px] tabular-nums">
                      {data.notices.length}
                    </Badge>
                  </div>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void loadNotices({ initializeSelection: false })}
                    className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-[#0B0B0B] cursor-pointer"
                    data-testid="notice-history-refresh-btn"
                  >
                    <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                    {t('刷新状态', 'Refresh')}
                  </button>
                </div>

                {data.notices.length === 0 ? (
                  <div
                    className="rounded-lg border border-dashed border-[#E5E2DC] bg-[#F7F6F3]/60 px-4 py-4 text-center text-xs text-muted-foreground"
                    data-testid="notice-history-empty"
                  >
                    {t('暂无 Live Chat 阶段通知记录', 'No Live Chat stage notices sent yet.')}
                  </div>
                ) : (
                  <div className="divide-y divide-[#E5E2DC] rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] dark:divide-border dark:border-border dark:bg-card">
                    {data.notices.map(notice => {
                      const statusMeta = translateNoticeDeliveryStatus(notice.status)
                      const isRetrying = retryingDeliveryId === notice.delivery_id
                      const isIssuingLink = issuingLinkDeliveryId === notice.delivery_id
                      const linkCopied = copiedKey === `history-link-${notice.delivery_id}`

                      return (
                        <div
                          key={notice.delivery_id}
                          data-testid={`notice-history-row-${notice.delivery_id}`}
                          className="flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-semibold text-[#0B0B0B] dark:text-foreground">
                                {formatNoticeStageVersion(
                                  notice.stage_bucket,
                                  notice.version_no,
                                  locale
                                )}
                              </span>
                              <span
                                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusPillClasses(
                                  statusMeta.tone
                                )}`}
                                data-testid={`notice-history-status-${notice.delivery_id}`}
                              >
                                {t(statusMeta.zh, statusMeta.en)}
                              </span>
                              <span className="text-[11px] text-muted-foreground tabular-nums">
                                {t(`${notice.attachment_count} 件素材`, `${notice.attachment_count} files`)}
                              </span>
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
                              <span>{formatDateTime(notice.created_at, locale)}</span>
                              <span>
                                {t('操作人：', 'By ')}
                                {notice.operator_name || t('运营人员', 'Staff')}
                              </span>
                              {notice.recipient_email ? (
                                <span className="font-mono truncate max-w-[200px]">
                                  {notice.recipient_email}
                                </span>
                              ) : null}
                            </div>
                            {notice.status === 'failed' ? (
                              <p className="text-[11px] text-red-700 dark:text-red-300">
                                {t(
                                  '本次发送未完成，请点击右侧「一键重试」重新送达。',
                                  'Delivery did not complete. Click Retry to send again.'
                                )}
                              </p>
                            ) : null}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            {notice.can_retry ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={Boolean(retryingDeliveryId)}
                                onClick={() => void handleRetryNotice(notice)}
                                className="h-7 border-red-200 bg-[#FFFFFF] px-2.5 text-[11px] text-red-700 hover:bg-red-50"
                                data-testid={`notice-retry-btn-${notice.delivery_id}`}
                              >
                                {isRetrying ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                  <RotateCcw className="h-3 w-3" />
                                )}
                                {isRetrying ? t('重试中...', 'Retrying...') : t('一键重试', 'Retry')}
                              </Button>
                            ) : null}

                            {notice.can_issue_notice_link ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={Boolean(issuingLinkDeliveryId)}
                                onClick={() => void handleCopyHistoryNoticeLink(notice)}
                                className="h-7 border-[#E5E2DC] bg-[#FFFFFF] px-2.5 text-[11px] text-[#0B0B0B] hover:border-[#0B0B0B]"
                                data-testid={`notice-history-link-btn-${notice.delivery_id}`}
                              >
                                {isIssuingLink ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : linkCopied ? (
                                  <Check className="h-3 w-3 text-emerald-700" />
                                ) : (
                                  <Link2 className="h-3 w-3" />
                                )}
                                {t('复制聊天短链', 'Copy Chat Link')}
                              </Button>
                            ) : null}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            </>
          ) : null}
        </div>

        {/* Fixed Footer */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E2DC] bg-[#FFFFFF] px-6 py-3.5 dark:border-border dark:bg-card">
          <div className="text-[11px] text-muted-foreground">
            {isNoAccount
              ? t('免登录进度链接零阻断兜底', 'Login-free progress link fallback')
              : sentReceipt
                ? t('已自动生成 7 天聊天直达短链', '7-day chat link ready')
                : t('发送后自动生成 7 天聊天直达短链', 'Auto-generates a 7-day chat link')}
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
              className="border-[#E5E2DC]"
              data-testid="notice-modal-close-btn"
            >
              {sentReceipt || fallbackReceipt ? t('完成', 'Done') : t('取消', 'Cancel')}
            </Button>

            {isNoAccount ? (
              <Button
                type="button"
                size="sm"
                disabled={submitting || !fallbackEligible}
                onClick={() => void handleFallbackProgressLink()}
                className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
                data-testid="notice-fallback-link-btn"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Link2 className="h-3.5 w-3.5" />
                )}
                {submitting
                  ? t('生成中...', 'Generating...')
                  : t('生成免登录进度链接并复制话术', 'Create Login-Free Link & Copy')}
              </Button>
            ) : !sentReceipt ? (
              <Button
                type="button"
                size="sm"
                disabled={!canSendLiveChat}
                onClick={() => void handleSendLiveChat()}
                className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
                data-testid="notice-send-live-chat-btn"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                {submitting
                  ? t('发送中...', 'Sending...')
                  : t('发送至 Live Chat', 'Send to Live Chat')}
              </Button>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
