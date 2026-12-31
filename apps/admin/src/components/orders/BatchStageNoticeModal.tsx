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
  Layers,
  Link2,
  Loader2,
  Mail,
  MessageSquareText,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
} from 'lucide-react'
import type {
  AdminOrderProgressNoticesResponse,
  OrderProgressFocusStage,
  StageBatchPreviewResponse,
  StageBatchResponse,
} from '@d4u/contracts'
import { adminApi } from '@/lib/api-client'
import { formatDateTime } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import {
  createNoticeRequestId,
  findPriorNoticeForStageVersion,
  formatNoticeStageLabel,
  formatNoticeStageVersion,
  isChatDeliveryInProgress,
  isEmailDeliveryInProgress,
  isRecipientEmailEdited,
  isValidRecipientEmail,
  listAvailableNoticeStages,
  listVersionsForNoticeStage,
  MAX_LIVE_CHAT_NOTICE_MEDIA,
  resolveBatchNoticeSubmitLabel,
  resolveInitialNoticeChannels,
  resolveInitialNoticeSelection,
  resolveInitialRecipientCustomerId,
  selectDefaultSendableMediaIds,
  toggleSelectedNoticeMediaId,
  translateEmailDeliveryStatus,
  translateNoticeDeliveryStatus,
  translateUnsendableMediaReason,
  type NoticeMediaItem,
} from '@/lib/stage-live-chat-notice-helpers'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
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

export interface BatchStageNoticeModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  orderIds: string[]
  onSent?: () => void
}

interface BatchOrderDraft {
  orderId: string
  stageBucket: OrderProgressFocusStage | null
  versionNo: number | null
  selectedMediaIds: string[]
  messageText: string
  messageDirty: boolean
}

function statusPillClasses(
  tone: 'waiting' | 'sending' | 'sent' | 'failed' | 'uncertain' | 'cancelled'
): string {
  switch (tone) {
    case 'sent':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300'
    case 'waiting':
      return 'border-stone-300 bg-stone-100 text-stone-800 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200'
    case 'sending':
      return 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200'
    case 'failed':
      return 'border-red-200 bg-red-50 text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300'
    case 'uncertain':
      return 'border-orange-300 bg-orange-50 text-orange-900 dark:border-orange-800/60 dark:bg-orange-950/40 dark:text-orange-200'
    case 'cancelled':
      return 'border-[#E5E2DC] bg-[#F7F6F3] text-muted-foreground dark:border-border dark:bg-muted'
  }
}

function buildInitialOrderDraft(item: AdminOrderProgressNoticesResponse): BatchOrderDraft {
  const initial = resolveInitialNoticeSelection(item.stage_versions)
  if (!initial) {
    return {
      orderId: item.order.id,
      stageBucket: null,
      versionNo: null,
      selectedMediaIds: [],
      messageText: '',
      messageDirty: false,
    }
  }
  const matchedVersion = item.stage_versions.find(
    v => v.stage_bucket === initial.stageBucket && v.version_no === initial.versionNo
  )
  return {
    orderId: item.order.id,
    stageBucket: initial.stageBucket,
    versionNo: initial.versionNo,
    selectedMediaIds: selectDefaultSendableMediaIds(matchedVersion?.media ?? []),
    messageText: item.default_templates[initial.stageBucket] ?? '',
    messageDirty: false,
  }
}

export function BatchStageNoticeModal({
  open,
  onOpenChange,
  orderIds,
  onSent,
}: BatchStageNoticeModalProps) {
  const { locale, t } = useAdminI18n()

  const [loading, setLoading] = React.useState(false)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [preview, setPreview] = React.useState<StageBatchPreviewResponse | null>(null)

  // Shared top config
  const [sendLiveChat, setSendLiveChat] = React.useState(true)
  const [recipientCustomerId, setRecipientCustomerId] = React.useState('')
  const [multiAccountConfirmed, setMultiAccountConfirmed] = React.useState(false)
  const [sendEmail, setSendEmail] = React.useState(false)
  const [recipientEmail, setRecipientEmail] = React.useState('')

  // Per-order compose drafts (keyed by orderId)
  const [draftsByOrderId, setDraftsByOrderId] = React.useState<Record<string, BatchOrderDraft>>({})

  // Submit & result states
  const [submitting, setSubmitting] = React.useState(false)
  const [submitError, setSubmitError] = React.useState<string | null>(null)
  const [batchResult, setBatchResult] = React.useState<StageBatchResponse | null>(null)
  const [refreshingResult, setRefreshingResult] = React.useState(false)
  const [retryingOrderId, setRetryingOrderId] = React.useState<string | null>(null)
  const [retryingEmail, setRetryingEmail] = React.useState(false)
  const [issuingBatchLink, setIssuingBatchLink] = React.useState(false)
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null)

  const abortRef = React.useRef<AbortController | null>(null)
  const requestIdRef = React.useRef<string>(createNoticeRequestId())
  const openKeyRef = React.useRef<string | null>(null)
  const autoIssuedBatchRef = React.useRef<string | null>(null)

  const orderIdsKey = orderIds.join(',')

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

  const loadPreview = React.useCallback(async () => {
    if (orderIds.length < 2) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    setLoading(true)
    setLoadError(null)
    try {
      const res = await adminApi.previewUnifiedOrderProgressNoticeBatch(orderIds, controller.signal)
      if (controller.signal.aborted) return
      setPreview(res)

      const nextDrafts: Record<string, BatchOrderDraft> = {}
      for (const item of res.items) {
        nextDrafts[item.order.id] = buildInitialOrderDraft(item)
      }
      setDraftsByOrderId(nextDrafts)

      const initialRecipient = resolveInitialRecipientCustomerId(res.recipient_resolution)
      setRecipientCustomerId(initialRecipient ?? '')
      setMultiAccountConfirmed(res.recipient_resolution.mode !== 'multiple_accounts')

      const channelInit = resolveInitialNoticeChannels(
        res.recipient_resolution.mode,
        res.email_notification
      )
      setSendLiveChat(channelInit.sendLiveChat)
      setSendEmail(channelInit.sendEmail)
      setRecipientEmail(channelInit.recipientEmail)
      resetRequestId()
    } catch (err) {
      if (!controller.signal.aborted) {
        setLoadError(
          err instanceof Error
            ? err.message
            : t('加载批量通知数据失败，请重试', 'Failed to load batch notice preview.')
        )
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false)
    }
  }, [orderIds, resetRequestId, t])

  React.useEffect(() => {
    if (!open || orderIds.length < 2) {
      abortRef.current?.abort()
      openKeyRef.current = null
      autoIssuedBatchRef.current = null
      return
    }
    if (openKeyRef.current === orderIdsKey) return
    openKeyRef.current = orderIdsKey
    autoIssuedBatchRef.current = null

    setPreview(null)
    setBatchResult(null)
    setSubmitError(null)
    setCopiedKey(null)
    void loadPreview()

    return () => {
      abortRef.current?.abort()
    }
  }, [open, orderIds.length, orderIdsKey, loadPreview])

  const refreshBatchStatus = React.useCallback(
    async (batchId: string, silent = false) => {
      if (!silent) setRefreshingResult(true)
      try {
        const fresh = await adminApi.getUnifiedOrderProgressNoticeBatch(batchId)
        setBatchResult(fresh)
        return fresh
      } catch {
        return null
      } finally {
        if (!silent) setRefreshingResult(false)
      }
    },
    []
  )

  const batchHasPendingWork = React.useMemo(() => {
    if (!batchResult) return false
    const anyChatPending = batchResult.items.some(item => isChatDeliveryInProgress(item.status))
    const emailPending = isEmailDeliveryInProgress(batchResult.email_delivery?.status)
    return anyChatPending || emailPending
  }, [batchResult])

  const allBatchChatsSent = React.useMemo(() => {
    if (!batchResult || !sendLiveChat) return false
    return (
      batchResult.items.length > 0 &&
      batchResult.items.every(item => item.status === 'sent')
    )
  }, [batchResult, sendLiveChat])

  // Auto-poll batch status while any chat or email item is in progress
  React.useEffect(() => {
    if (!open || !batchResult?.batch_id || !batchHasPendingWork) return
    const timer = window.setInterval(() => {
      void refreshBatchStatus(batchResult.batch_id, true)
    }, 2500)
    return () => window.clearInterval(timer)
  }, [open, batchResult?.batch_id, batchHasPendingWork, refreshBatchStatus])

  // Automatically issue summary batch link once all chats reach sent if link is missing
  React.useEffect(() => {
    if (
      !open ||
      !batchResult ||
      !allBatchChatsSent ||
      batchResult.notice_url ||
      issuingBatchLink ||
      autoIssuedBatchRef.current === batchResult.batch_id
    ) {
      return
    }
    autoIssuedBatchRef.current = batchResult.batch_id
    setIssuingBatchLink(true)
    void adminApi
      .issueUnifiedOrderProgressNoticeBatchLink(batchResult.batch_id)
      .then(linkRes => {
        setBatchResult(prev =>
          prev && prev.batch_id === batchResult.batch_id
            ? {
                ...prev,
                notice_url: linkRes.notice_url,
                notice_expires_at: linkRes.notice_expires_at,
                summary_sms_text: linkRes.summary_sms_text,
              }
            : prev
        )
      })
      .catch(() => {
        // Operator can manually click the issue link button
      })
      .finally(() => {
        setIssuingBatchLink(false)
      })
  }, [open, batchResult, allBatchChatsSent, issuingBatchLink])

  const updateOrderDraft = (
    orderId: string,
    updater: (prev: BatchOrderDraft) => BatchOrderDraft
  ) => {
    setDraftsByOrderId(prev => {
      const current = prev[orderId]
      if (!current) return prev
      return { ...prev, [orderId]: updater(current) }
    })
    setSubmitError(null)
    resetRequestId()
  }

  const handleSelectStage = (
    item: AdminOrderProgressNoticesResponse,
    stage: OrderProgressFocusStage
  ) => {
    const nextVersions = listVersionsForNoticeStage(item.stage_versions, stage)
    const latest = nextVersions[0]
    updateOrderDraft(item.order.id, prev => ({
      ...prev,
      stageBucket: stage,
      versionNo: latest?.version_no ?? null,
      selectedMediaIds: selectDefaultSendableMediaIds(latest?.media ?? []),
      messageText: prev.messageDirty ? prev.messageText : (item.default_templates[stage] ?? ''),
    }))
  }

  const handleSelectVersion = (
    item: AdminOrderProgressNoticesResponse,
    versionNo: number
  ) => {
    updateOrderDraft(item.order.id, prev => {
      const matched = item.stage_versions.find(
        v => v.stage_bucket === prev.stageBucket && v.version_no === versionNo
      )
      return {
        ...prev,
        versionNo,
        selectedMediaIds: selectDefaultSendableMediaIds(matched?.media ?? []),
      }
    })
  }

  const handleToggleMedia = (orderId: string, media: NoticeMediaItem) => {
    setDraftsByOrderId(prev => {
      const current = prev[orderId]
      if (!current) return prev
      const { nextIds, limitReached } = toggleSelectedNoticeMediaId(
        current.selectedMediaIds,
        media
      )
      if (limitReached) {
        toast.info(
          t(
            `单笔订单最多勾选 ${MAX_LIVE_CHAT_NOTICE_MEDIA} 件素材`,
            `Select up to ${MAX_LIVE_CHAT_NOTICE_MEDIA} items per order.`
          )
        )
        return prev
      }
      setSubmitError(null)
      resetRequestId()
      return {
        ...prev,
        [orderId]: { ...current, selectedMediaIds: nextIds },
      }
    })
  }

  const recipientMode = preview?.recipient_resolution.mode ?? null
  const primaryAccount = preview?.recipient_resolution.accounts[0] ?? null
  const isNoAccount = recipientMode === 'no_account'
  const isMultiAccount = recipientMode === 'multiple_accounts'
  const emailInfo = preview?.email_notification ?? null
  const emailTemplateEnabled = Boolean(emailInfo?.template_enabled)
  const canSendEmailOnly = Boolean(emailInfo?.can_send_email_only && emailTemplateEnabled)
  const defaultEmail = emailInfo?.default_email ?? null
  const emailEdited = sendEmail && isRecipientEmailEdited(recipientEmail, defaultEmail)

  const orderValidationErrors = React.useMemo(() => {
    if (!preview) return []
    const errs: string[] = []
    for (const item of preview.items) {
      const d = draftsByOrderId[item.order.id]
      if (!d || !d.stageBucket || d.versionNo === null) {
        errs.push(
          t(
            `订单 ${item.order.order_no} 暂无公开阶段素材`,
            `Order ${item.order.order_no} has no visible stage media.`
          )
        )
      } else if (d.selectedMediaIds.length === 0) {
        errs.push(
          t(
            `订单 ${item.order.order_no} 请至少勾选 1 件素材`,
            `Select at least 1 media item for ${item.order.order_no}.`
          )
        )
      } else if (!d.messageText.trim()) {
        errs.push(
          t(
            `订单 ${item.order.order_no} 请填写英文通知话术`,
            `Enter an English message for ${item.order.order_no}.`
          )
        )
      }
    }
    return errs
  }, [preview, draftsByOrderId, t])

  const canSubmitBatch =
    !loading &&
    !submitting &&
    Boolean(preview) &&
    !batchResult &&
    (sendLiveChat || sendEmail) &&
    (!sendLiveChat ||
      (!isNoAccount &&
        Boolean(recipientCustomerId) &&
        (!isMultiAccount || multiAccountConfirmed))) &&
    (!sendEmail || (emailTemplateEnabled && isValidRecipientEmail(recipientEmail))) &&
    orderValidationErrors.length === 0

  const handleSubmitBatch = async () => {
    if (!preview || !canSubmitBatch) return
    setSubmitting(true)
    setSubmitError(null)
    try {
      const items = preview.items.map(item => {
        const d = draftsByOrderId[item.order.id]
        return {
          order_id: item.order.id,
          stage_bucket: d.stageBucket!,
          version_no: d.versionNo!,
          media_ids: d.selectedMediaIds,
          text: d.messageText.trim(),
        }
      })

      const trimmedEmail = recipientEmail.trim()
      const res = await adminApi.sendUnifiedOrderProgressNoticeBatch({
        request_id: requestIdRef.current,
        send_live_chat: sendLiveChat,
        send_email: sendEmail,
        ...(sendLiveChat && recipientCustomerId ? { medusa_customer_id: recipientCustomerId } : {}),
        ...(sendEmail && trimmedEmail ? { recipient_email: trimmedEmail } : {}),
        items,
      })
      setBatchResult(res)
      toast.success(
        sendLiveChat && sendEmail
          ? t(
              `已批量提交 ${items.length} 单通知，全部送达后将自动发出 1 封汇总邮件`,
              `Submitted ${items.length} notices; 1 summary email will follow.`
            )
          : sendEmail
            ? t(
                `已提交 1 封 ${items.length} 单汇总邮件通知`,
                `Queued 1 summary email for ${items.length} orders.`
              )
            : t(
                `已批量提交 ${items.length} 单 Live Chat 通知`,
                `Submitted ${items.length} Live Chat notices.`
              )
      )
      onSent?.()
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : t('批量发送失败，请检查内容后重试', 'Batch send failed. Please try again.')
      )
    } finally {
      setSubmitting(false)
    }
  }

  const handleRetrySingleItem = async (orderId: string, deliveryId: string) => {
    if (!batchResult || retryingOrderId) return
    setRetryingOrderId(orderId)
    try {
      await adminApi.retryUnifiedOrderProgressNotice(orderId, deliveryId)
      toast.success(t('已重新提交该笔订单的 Live Chat 通知', 'Re-queued Live Chat notice.'))
      await refreshBatchStatus(batchResult.batch_id, true)
      onSent?.()
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : t('单笔重试失败，请稍后再试', 'Retry failed.')
      )
    } finally {
      setRetryingOrderId(null)
    }
  }

  const handleRetryBatchEmail = async (emailDeliveryId: string) => {
    if (!batchResult || retryingEmail) return
    setRetryingEmail(true)
    try {
      await adminApi.retryUnifiedOrderProgressNoticeEmail(emailDeliveryId)
      toast.success(t('已重新排队发送汇总邮件', 'Summary email re-queued.'))
      await refreshBatchStatus(batchResult.batch_id, true)
      onSent?.()
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : t('邮件重试失败，请稍后再试', 'Email retry failed.')
      )
    } finally {
      setRetryingEmail(false)
    }
  }

  const handleManualIssueBatchLink = async () => {
    if (!batchResult || issuingBatchLink) return
    setIssuingBatchLink(true)
    try {
      const linkRes = await adminApi.issueUnifiedOrderProgressNoticeBatchLink(batchResult.batch_id)
      setBatchResult(prev =>
        prev
          ? {
              ...prev,
              notice_url: linkRes.notice_url,
              notice_expires_at: linkRes.notice_expires_at,
              summary_sms_text: linkRes.summary_sms_text,
            }
          : prev
      )
      toast.success(t('汇总直达短链已生成', 'Summary direct link ready.'))
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : t('生成汇总短链失败，请稍后重试', 'Failed to generate summary link.')
      )
    } finally {
      setIssuingBatchLink(false)
    }
  }

  const itemCount = preview?.items.length ?? orderIds.length
  const submitLabel = resolveBatchNoticeSubmitLabel({
    count: itemCount,
    sendLiveChat,
    sendEmail,
    submitting,
    locale,
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-4xl max-h-[90vh] flex flex-col gap-0 p-0 overflow-hidden bg-[#FFFFFF] border-[#E5E2DC] dark:border-border dark:bg-card"
        data-testid="batch-stage-notice-modal"
      >
        {/* Fixed Header */}
        <DialogHeader className="shrink-0 border-b border-[#E5E2DC] bg-[#FFFFFF] px-6 py-4 pr-12 dark:border-border dark:bg-card">
          <div className="flex flex-wrap items-center gap-2">
            <Layers className="h-4 w-4 text-[#0B0B0B] dark:text-foreground" />
            <DialogTitle className="text-base font-semibold tracking-tight text-[#0B0B0B] dark:text-foreground">
              {t(`批量发阶段通知（${itemCount} 单）`, `Batch Stage Notices (${itemCount} Orders)`)}
            </DialogTitle>
            {preview?.customer_no ? (
              <span className="rounded bg-primary px-2 py-0.5 font-mono text-xs font-semibold text-primary-foreground">
                {preview.customer_no}
              </span>
            ) : null}
          </div>
          <DialogDescription className="text-xs text-muted-foreground">
            {t(
              '同客户 2–5 笔订单一次编辑发出，自动汇总为 1 封进度邮件与 1 个首页直达短链',
              'Edit and send 2–5 orders for the same customer at once with 1 summary email and 1 direct chat link.'
            )}
          </DialogDescription>
        </DialogHeader>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {loading && !preview ? (
            <div className="space-y-3" data-testid="batch-notice-loading">
              <Skeleton className="h-24 w-full rounded-lg" />
              <Skeleton className="h-40 w-full rounded-lg" />
              <Skeleton className="h-40 w-full rounded-lg" />
            </div>
          ) : loadError ? (
            <Alert variant="destructive" data-testid="batch-notice-load-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('加载失败', 'Load Failed')}</AlertTitle>
              <AlertDescription className="mt-1.5 flex items-center justify-between gap-2 text-xs">
                <span>{loadError}</span>
                <Button type="button" size="sm" variant="outline" onClick={() => void loadPreview()}>
                  <RefreshCw className="h-3 w-3" />
                  {t('重试', 'Retry')}
                </Button>
              </AlertDescription>
            </Alert>
          ) : preview ? (
            <>
              {/* 顶部统一配置区 */}
              <section
                className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-4 py-3.5 space-y-3 dark:border-border dark:bg-muted/30"
                data-testid="batch-config-section"
                data-recipient-mode={preview.recipient_resolution.mode}
              >
                {/* Live Chat 账号接收区 */}
                {recipientMode === 'single_account' && primaryAccount ? (
                  <div className="flex items-start gap-2.5">
                    <Checkbox
                      id="batch-send-live-chat-checkbox"
                      checked={sendLiveChat}
                      disabled={Boolean(batchResult) || submitting}
                      onCheckedChange={checked => {
                        setSendLiveChat(Boolean(checked))
                        setSubmitError(null)
                        resetRequestId()
                      }}
                      data-testid="batch-send-live-chat-checkbox"
                      className="mt-0.5"
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <Label
                        htmlFor="batch-send-live-chat-checkbox"
                        className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-foreground cursor-pointer"
                      >
                        <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-600 dark:bg-emerald-400" />
                        <span>
                          {t(
                            `发送至官网 Live Chat（按序发送 ${preview.items.length} 条）`,
                            `Send to Storefront Live Chat (${preview.items.length} messages in order)`
                          )}
                        </span>
                        <span
                          className="font-mono font-medium text-muted-foreground"
                          data-testid="batch-single-account-email"
                        >
                          ({primaryAccount.email})
                        </span>
                      </Label>
                      <p className="text-[11px] text-muted-foreground">
                        {t(
                          '每笔订单将按勾选顺序直发客户官网 Live Chat，全部送达后可一键复制汇总短链与英文话术。',
                          'Each order delivers to Live Chat in order; once all arrive, copy 1 summary link and message.'
                        )}
                      </p>
                    </div>
                  </div>
                ) : isMultiAccount ? (
                  <div className="space-y-2">
                    <div className="flex items-start gap-2.5">
                      <Checkbox
                        id="batch-send-live-chat-checkbox"
                        checked={sendLiveChat}
                        disabled={Boolean(batchResult) || submitting}
                        onCheckedChange={checked => {
                          setSendLiveChat(Boolean(checked))
                          setSubmitError(null)
                          resetRequestId()
                        }}
                        data-testid="batch-send-live-chat-checkbox"
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1 space-y-2">
                        <Label
                          htmlFor="batch-send-live-chat-checkbox"
                          className="flex items-center gap-1.5 text-xs font-semibold text-foreground cursor-pointer"
                        >
                          <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-600 dark:bg-emerald-400" />
                          <span>
                            {t(
                              '该客户关联多个官网账号，请选择并确认本次统一接收账号',
                              'Multiple storefront accounts found — select and confirm the recipient account'
                            )}
                          </span>
                        </Label>
                        <Select
                          disabled={!sendLiveChat || Boolean(batchResult) || submitting}
                          value={recipientCustomerId}
                          onValueChange={val => {
                            setRecipientCustomerId(val)
                            setMultiAccountConfirmed(false)
                            setSubmitError(null)
                            resetRequestId()
                          }}
                        >
                          <SelectTrigger
                            className="h-9 bg-background border-border text-xs font-mono"
                            data-testid="batch-recipient-select"
                          >
                            <SelectValue placeholder={t('请选择客户官网邮箱', 'Select customer email')} />
                          </SelectTrigger>
                          <SelectContent>
                            {preview.recipient_resolution.accounts.map(acc => (
                              <SelectItem key={acc.medusa_customer_id} value={acc.medusa_customer_id}>
                                <span className="font-mono">{acc.email}</span>
                                {acc.is_primary ? ` · ${t('推荐主账号', 'Primary')}` : ''}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {sendLiveChat && !batchResult ? (
                          <label className="flex items-center gap-2 text-[11px] font-medium text-amber-900 dark:text-amber-300 cursor-pointer">
                            <Checkbox
                              checked={multiAccountConfirmed}
                              onCheckedChange={checked => setMultiAccountConfirmed(Boolean(checked))}
                              data-testid="batch-multi-account-confirm-checkbox"
                            />
                            <span>
                              {t(
                                '我已核对并确认使用上方官网账号接收这批订单通知',
                                'I confirm sending all selected order notices to this account'
                              )}
                            </span>
                          </label>
                        ) : null}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start gap-2.5" data-testid="batch-no-account-banner">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div className="space-y-0.5 text-xs">
                      <p className="font-semibold text-foreground">
                        {t(
                          '该客户暂无共同可用官网账号，无法直发 Live Chat',
                          'No shared storefront account available for Live Chat.'
                        )}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {canSendEmailOnly
                          ? t(
                              '已自动切换为「仅发送 1 封汇总邮件」（主按钮将自动附免登录进度页链接，一次展示全部所选订单）。',
                              'Switched automatically to 1 summary email with a login-free progress page button.'
                            )
                          : t(
                              '当前所选订单暂不支持纯邮件免登录进度页，请先核对客户邮箱与订单归属。',
                              'Email-only summary progress link is unavailable for these orders.'
                            )}
                      </p>
                    </div>
                  </div>
                )}

                {/* 汇总邮件统一配置 */}
                <div
                  className="border-t border-[#E5E2DC] pt-3 space-y-2 dark:border-border"
                  data-testid="batch-email-section"
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-start gap-2.5">
                      <Checkbox
                        id="batch-send-email-checkbox"
                        checked={sendEmail}
                        disabled={
                          !emailTemplateEnabled ||
                          Boolean(batchResult) ||
                          submitting ||
                          (isNoAccount && canSendEmailOnly)
                        }
                        onCheckedChange={checked => {
                          setSendEmail(Boolean(checked))
                          setSubmitError(null)
                          resetRequestId()
                        }}
                        data-testid="batch-send-email-checkbox"
                        className="mt-0.5"
                      />
                      <div className="min-w-0 space-y-0.5">
                        <Label
                          htmlFor="batch-send-email-checkbox"
                          className={`flex flex-wrap items-center gap-1.5 text-xs font-semibold ${
                            emailTemplateEnabled
                              ? 'text-[#0B0B0B] cursor-pointer dark:text-foreground'
                              : 'text-muted-foreground cursor-not-allowed'
                          }`}
                        >
                          <Mail className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            {isNoAccount && canSendEmailOnly
                              ? t('仅发送 1 封汇总邮件', 'Send 1 Summary Email Only')
                              : t('同步发送 1 封汇总邮件', 'Also Send 1 Summary Email')}
                          </span>
                          {isNoAccount && canSendEmailOnly ? (
                            <span className="rounded-full border border-primary bg-primary px-2 py-0.5 text-[10px] font-medium text-primary-foreground">
                              {t('附免登录进度页链接', 'With login-free progress link')}
                            </span>
                          ) : null}
                        </Label>
                        {!emailTemplateEnabled ? (
                          <p
                            className="text-[11px] text-muted-foreground"
                            data-testid="batch-email-template-disabled"
                          >
                            {t(
                              '邮件模板未开启（可在通讯设置中开启）',
                              'Email template is disabled (enable it in Comms Settings).'
                            )}
                          </p>
                        ) : (
                          <p className="text-[11px] text-muted-foreground">
                            {sendLiveChat
                              ? t(
                                  '待全部订单 Live Chat 送达后自动合并为 1 封邮件发出，避免打扰客户',
                                  'Sends 1 combined summary email once all Live Chat updates are delivered.'
                                )
                              : t(
                                  '合并展示所选订单的阶段实拍与文案，附 1 个免登录进度页入口按钮',
                                  'Combines all selected order updates with 1 login-free progress button.'
                                )}
                          </p>
                        )}
                      </div>
                    </div>

                    {emailTemplateEnabled ? (
                      <div className="sm:w-72 shrink-0">
                        <Input
                          type="email"
                          value={recipientEmail}
                          disabled={!sendEmail || Boolean(batchResult) || submitting}
                          onChange={e => {
                            setRecipientEmail(e.target.value)
                            setSubmitError(null)
                            resetRequestId()
                          }}
                          placeholder={t('输入收件邮箱地址', 'Recipient email address')}
                          aria-label={t('汇总邮件收件邮箱', 'Summary email recipient')}
                          data-testid="batch-recipient-email-input"
                          className="h-8 border-border bg-background font-mono text-xs text-foreground disabled:bg-muted disabled:text-muted-foreground"
                        />
                      </div>
                    ) : null}
                  </div>

                  {emailEdited ? (
                    <p
                      data-testid="batch-email-edited-hint"
                      className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-200"
                    >
                      {t(
                        '仅本次通知使用，不会修改客户档案邮箱；收件人可通过邮件内链接查看本次进度',
                        'Used for this notice only and will not change the customer profile email; the recipient can view this progress via the link inside the email.'
                      )}
                    </p>
                  ) : null}
                </div>
              </section>

              {/* 提交后：批量结果与实时进度区 */}
              {batchResult ? (
                <section
                  data-testid="batch-result-section"
                  className="rounded-xl border-2 border-[#0B0B0B] bg-[#FFFFFF] p-4 space-y-4 dark:border-primary dark:bg-background"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
                      <h3 className="text-sm font-semibold text-foreground">
                        {t('批量通知发送状态', 'Batch Delivery Status')}
                      </h3>
                      {batchHasPendingWork ? (
                        <span className="inline-flex items-center gap-1 text-[11px] text-amber-800 dark:text-amber-300">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          {t('实时同步中', 'Syncing...')}
                        </span>
                      ) : null}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={refreshingResult}
                      onClick={() => void refreshBatchStatus(batchResult.batch_id)}
                      className="h-7 border-border text-xs"
                      data-testid="batch-result-refresh-btn"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${refreshingResult ? 'animate-spin' : ''}`}
                      />
                      {t('刷新状态', 'Refresh')}
                    </Button>
                  </div>

                  {/* 逐单 Live Chat 发送状态 */}
                  <div className="divide-y divide-border rounded-lg border border-border bg-card">
                    {batchResult.items.map((item, idx) => {
                      const chatMeta = item.status
                        ? translateNoticeDeliveryStatus(item.status)
                        : null
                      const isRetryingThis = retryingOrderId === item.order_id
                      return (
                        <div
                          key={item.order_id}
                          data-testid={`batch-result-item-${item.order_id}`}
                          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                        >
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className="font-mono text-[11px] text-muted-foreground">
                              #{idx + 1}
                            </span>
                            <span className="font-mono font-semibold text-foreground">
                              {item.order_no}
                            </span>
                            <span className="text-muted-foreground">
                              {formatNoticeStageVersion(item.stage_bucket, item.version_no, locale)}
                            </span>
                            {chatMeta ? (
                              <span
                                className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusPillClasses(
                                  chatMeta.tone
                                )}`}
                                data-testid={`batch-result-item-status-${item.order_id}`}
                              >
                                {t(chatMeta.zh, chatMeta.en)}
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                                {t('已纳入汇总邮件', 'Included in email')}
                              </span>
                            )}
                          </div>

                          {item.status === 'failed' && item.delivery_id ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={Boolean(retryingOrderId)}
                              onClick={() =>
                                void handleRetrySingleItem(item.order_id, item.delivery_id!)
                              }
                              className="h-7 border-red-200 bg-background px-2.5 text-[11px] text-red-700 hover:bg-red-50 dark:border-red-800/70 dark:text-red-300 dark:hover:bg-red-950/60"
                              data-testid={`batch-retry-item-btn-${item.order_id}`}
                            >
                              {isRetryingThis ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <RotateCcw className="h-3 w-3" />
                              )}
                              {t('重试本单', 'Retry Order')}
                            </Button>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>

                  {/* 汇总邮件状态条 */}
                  {batchResult.email_delivery ? (
                    <div
                      data-testid="batch-result-email-row"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/60 px-3.5 py-2.5 text-xs"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Mail className="h-3.5 w-3.5 text-foreground" />
                          <span className="font-semibold text-foreground">
                            {t('汇总邮件', 'Summary Email')}
                          </span>
                          <span className="font-mono text-foreground">
                            {batchResult.email_delivery.recipient_email}
                          </span>
                          {batchResult.email_delivery.email_edited ? (
                            <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                              {t('本次改址', 'Edited')}
                            </Badge>
                          ) : null}
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusPillClasses(
                              translateEmailDeliveryStatus(batchResult.email_delivery.status, {
                                isBatch: true,
                              }).tone
                            )}`}
                            data-testid="batch-result-email-status"
                          >
                            {t(
                              translateEmailDeliveryStatus(batchResult.email_delivery.status, {
                                isBatch: true,
                              }).zh,
                              translateEmailDeliveryStatus(batchResult.email_delivery.status, {
                                isBatch: true,
                              }).en
                            )}
                          </span>
                        </div>
                        {batchResult.email_delivery.status === 'uncertain' ? (
                          <p className="text-[11px] text-orange-800 dark:text-orange-300">
                            {t(
                              '投递状态待核实，不可盲重发，请先在邮件发送记录核对是否已到达客户邮箱。',
                              'Delivery status unconfirmed. Check delivery logs before resending.'
                            )}
                          </p>
                        ) : null}
                      </div>

                      {batchResult.email_delivery.status === 'failed' ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={retryingEmail}
                          onClick={() =>
                            void handleRetryBatchEmail(batchResult.email_delivery!.id)
                          }
                          className="h-7 border-red-200 bg-background px-2.5 text-[11px] text-red-700 hover:bg-red-50 dark:border-red-800/70 dark:text-red-300 dark:hover:bg-red-950/60"
                          data-testid="batch-retry-email-btn"
                        >
                          {retryingEmail ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RotateCcw className="h-3 w-3" />
                          )}
                          {t('重试邮件', 'Retry Email')}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}

                  {/* 全部 Live Chat 送达后：汇总英文短信/WhatsApp 话术 + 1 个首页直达短链 */}
                  {allBatchChatsSent ? (
                    batchResult.notice_url ? (
                      <div
                        data-testid="batch-summary-link-card"
                        className="rounded-lg border border-primary bg-muted/60 p-3.5 space-y-2.5"
                      >
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                              <Link2 className="h-3 w-3" />
                              <span>{t('7 天首页直达短链（汇总）', '7-Day Direct Summary Link')}</span>
                              {batchResult.notice_expires_at ? (
                                <span className="tabular-nums">
                                  · {t('有效至 ', 'Expires ')}
                                  {formatDateTime(batchResult.notice_expires_at, locale)}
                                </span>
                              ) : null}
                            </div>
                            <div
                              className="break-all font-mono text-xs font-semibold text-foreground"
                              data-testid="batch-summary-notice-url"
                            >
                              {batchResult.notice_url}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <Button
                              type="button"
                              size="sm"
                              className="h-8 bg-primary text-primary-foreground hover:bg-primary/90 text-xs"
                              onClick={() =>
                                void copyToClipboard(
                                  batchResult.notice_url!,
                                  'batch-url',
                                  '首页直达短链已复制',
                                  'Direct link copied'
                                )
                              }
                              data-testid="batch-copy-link-btn"
                            >
                              {copiedKey === 'batch-url' ? (
                                <Check className="h-3.5 w-3.5" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                              {t('复制直达短链', 'Copy Direct Link')}
                            </Button>
                            {batchResult.summary_sms_text ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-8 border-primary bg-background text-foreground hover:bg-muted text-xs"
                                onClick={() =>
                                  void copyToClipboard(
                                    batchResult.summary_sms_text!,
                                    'batch-sms',
                                    '汇总英文话术已复制',
                                    'Summary message copied'
                                  )
                                }
                                data-testid="batch-copy-sms-btn"
                              >
                                {copiedKey === 'batch-sms' ? (
                                  <Check className="h-3.5 w-3.5" />
                                ) : (
                                  <MessageSquareText className="h-3.5 w-3.5" />
                                )}
                                {t('复制汇总英文话术', 'Copy Summary Message')}
                              </Button>
                            ) : null}
                          </div>
                        </div>

                        {batchResult.summary_sms_text ? (
                          <div
                            data-testid="batch-summary-sms-text"
                            className="rounded-md border border-border bg-background px-3 py-2 text-xs leading-relaxed text-foreground"
                          >
                            {batchResult.summary_sms_text}
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/60 px-3.5 py-2.5 text-xs">
                        <span className="text-muted-foreground">
                          {t(
                            '全部订单已送达 Live Chat，可立即生成汇总直达短链与英文话术。',
                            'All Live Chat updates delivered. Generate the summary link and message.'
                          )}
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          disabled={issuingBatchLink}
                          onClick={() => void handleManualIssueBatchLink()}
                          className="h-7 bg-primary text-primary-foreground hover:bg-primary/90 text-xs"
                          data-testid="batch-issue-link-btn"
                        >
                          {issuingBatchLink ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Link2 className="h-3 w-3" />
                          )}
                          {t('生成汇总直达短链', 'Generate Summary Link')}
                        </Button>
                      </div>
                    )
                  ) : null}
                </section>
              ) : null}

              {/* 逐单内容区（2–5 笔订单卡片；提交后保持只读展示便于核对所发阶段素材与文案） */}
              <div className="space-y-3" data-testid="batch-orders-compose-list">
                  {preview.items.map((item, idx) => {
                    const draft = draftsByOrderId[item.order.id]
                    if (!draft) return null
                    const isLocked = Boolean(batchResult) || submitting
                    const availableStages = listAvailableNoticeStages(item.stage_versions)
                    const versionsForStage = draft.stageBucket
                      ? listVersionsForNoticeStage(item.stage_versions, draft.stageBucket)
                      : []
                    const activeStageVersion =
                      draft.stageBucket && draft.versionNo !== null
                        ? (item.stage_versions.find(
                            v =>
                              v.stage_bucket === draft.stageBucket &&
                              v.version_no === draft.versionNo
                          ) ?? null)
                        : null
                    const sendableCount = activeStageVersion
                      ? activeStageVersion.media.filter(m => m.sendable_to_live_chat).length
                      : 0
                    const priorNotice =
                      draft.stageBucket && draft.versionNo !== null
                        ? findPriorNoticeForStageVersion(
                            item.notices,
                            draft.stageBucket,
                            draft.versionNo
                          )
                        : null

                    return (
                      <section
                        key={item.order.id}
                        data-testid={`batch-order-card-${item.order.id}`}
                        className="rounded-xl border border-[#E5E2DC] bg-[#FFFFFF] p-4 space-y-3 dark:border-border dark:bg-card"
                      >
                        {/* Order card header */}
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-primary font-mono text-[10px] font-semibold text-primary-foreground">
                              {idx + 1}
                            </span>
                            <span className="font-mono text-xs font-semibold text-foreground">
                              {item.order.order_no}
                            </span>
                            <span className="truncate text-xs font-medium text-muted-foreground max-w-[360px]">
                              {item.order.title}
                            </span>
                          </div>

                          {activeStageVersion ? (
                            <div className="flex items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                              <span>
                                {t(
                                  `已选 ${draft.selectedMediaIds.length} / ${sendableCount} 件`,
                                  `${draft.selectedMediaIds.length} / ${sendableCount} selected`
                                )}
                              </span>
                              {sendableCount > 0 && !isLocked ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateOrderDraft(item.order.id, prev => ({
                                        ...prev,
                                        selectedMediaIds: selectDefaultSendableMediaIds(
                                          activeStageVersion.media
                                        ),
                                      }))
                                    }
                                    className="font-medium text-foreground hover:underline cursor-pointer"
                                  >
                                    {t('全选', 'All')}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateOrderDraft(item.order.id, prev => ({
                                        ...prev,
                                        selectedMediaIds: [],
                                      }))
                                    }
                                    className="text-muted-foreground hover:text-foreground hover:underline cursor-pointer"
                                  >
                                    {t('清空', 'Clear')}
                                  </button>
                                </>
                              ) : null}
                            </div>
                          ) : null}
                        </div>

                        {availableStages.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-border bg-muted/60 px-3 py-4 text-center text-xs text-muted-foreground">
                            <ImageIcon className="mx-auto mb-1 h-4 w-4 text-muted-foreground/60" />
                            {t('该订单暂无公开阶段素材', 'No visible stage media for this order.')}
                          </div>
                        ) : (
                          <>
                            {/* Stage & Version selectors */}
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {availableStages.map(stage => {
                                  const active = stage === draft.stageBucket
                                  return (
                                    <button
                                      key={stage}
                                      type="button"
                                      disabled={isLocked}
                                      onClick={() => handleSelectStage(item, stage)}
                                      className={
                                        active
                                          ? 'rounded-full border border-primary bg-primary px-2.5 py-0.5 text-[11px] font-medium text-primary-foreground disabled:opacity-90 cursor-pointer disabled:cursor-default'
                                          : 'rounded-full border border-border bg-background px-2.5 py-0.5 text-[11px] font-medium text-foreground hover:border-foreground disabled:opacity-50 cursor-pointer disabled:cursor-default'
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
                                    const active = ver.version_no === draft.versionNo
                                    return (
                                      <button
                                        key={ver.version_no}
                                        type="button"
                                        disabled={isLocked}
                                        onClick={() => handleSelectVersion(item, ver.version_no)}
                                        className={
                                          active
                                            ? 'rounded-md border border-primary bg-primary px-2 py-0.5 font-mono text-[11px] font-semibold text-primary-foreground cursor-pointer disabled:cursor-default'
                                            : 'rounded-md border border-border bg-background px-2 py-0.5 font-mono text-[11px] font-medium text-foreground hover:border-foreground disabled:opacity-50 cursor-pointer disabled:cursor-default'
                                        }
                                      >
                                        V{ver.version_no}
                                      </button>
                                    )
                                  })}
                                </div>
                              ) : null}
                            </div>

                            {/* Duplicate version reminder */}
                            {priorNotice && !batchResult ? (
                              <div
                                data-testid={`batch-duplicate-reminder-${item.order.id}`}
                                className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-950 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-200"
                              >
                                <Clock className="mt-0.5 h-3 w-3 shrink-0 text-amber-700 dark:text-amber-400" />
                                <span>
                                  {t(
                                    `本单 ${formatNoticeStageVersion(priorNotice.stage_bucket, priorNotice.version_no, locale)} 已于 ${formatDateTime(priorNotice.created_at, locale)} 发送过，确认无误可再次发送。`,
                                    `${formatNoticeStageVersion(priorNotice.stage_bucket, priorNotice.version_no, locale)} was already sent on ${formatDateTime(priorNotice.created_at, locale)}.`
                                  )}
                                </span>
                              </div>
                            ) : null}

                            {/* Compact Media Grid */}
                            {activeStageVersion ? (
                              <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                                {activeStageVersion.media.map(media => {
                                  const checked = draft.selectedMediaIds.includes(media.id)
                                  const disabled = !media.sendable_to_live_chat || isLocked
                                  const reasonText = !media.sendable_to_live_chat
                                    ? translateUnsendableMediaReason(
                                        media.unsendable_reason,
                                        locale
                                      )
                                    : null

                                  return (
                                    <button
                                      key={media.id}
                                      type="button"
                                      disabled={disabled}
                                      onClick={() => handleToggleMedia(item.order.id, media)}
                                      title={reasonText ?? media.file_name}
                                      className={`group relative overflow-hidden rounded-lg border text-left transition-colors ${
                                        !media.sendable_to_live_chat
                                          ? 'cursor-not-allowed border-border bg-muted opacity-55'
                                          : checked
                                            ? 'cursor-pointer disabled:cursor-default border-2 border-primary bg-card'
                                            : 'cursor-pointer disabled:cursor-default border-border bg-card hover:border-foreground/60'
                                      }`}
                                    >
                                      <div className="relative aspect-[4/3] w-full overflow-hidden bg-muted">
                                        {media.media_type === 'video' ? (
                                          <div className="flex h-full w-full flex-col items-center justify-center gap-0.5 bg-[#141414] text-white">
                                            <Play className="h-3.5 w-3.5 fill-white text-white" />
                                            <span className="inline-flex items-center gap-0.5 text-[9px] text-white/80">
                                              <Film className="h-2.5 w-2.5" />
                                              {t('视频', 'Video')}
                                            </span>
                                          </div>
                                        ) : (
                                          <div className="flex h-full w-full items-center justify-center p-0.5">
                                            {/* eslint-disable-next-line @next/next/no-img-element */}
                                            <img
                                              src={media.url}
                                              alt={media.file_name}
                                              loading="lazy"
                                              className={`h-full w-full object-contain ${
                                                !media.sendable_to_live_chat ? 'grayscale' : ''
                                              }`}
                                            />
                                          </div>
                                        )}
                                        <span
                                          aria-hidden="true"
                                          className={`absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded border ${
                                            !media.sendable_to_live_chat
                                              ? 'border-border bg-muted text-muted-foreground'
                                              : checked
                                                ? 'border-primary bg-primary text-primary-foreground'
                                                : 'border-foreground/40 bg-background text-transparent'
                                          }`}
                                        >
                                          <Check className="h-2.5 w-2.5" />
                                        </span>
                                      </div>
                                      <div className="border-t border-border bg-card px-1.5 py-1">
                                        <div className="truncate text-[10px] font-medium text-foreground">
                                          {media.file_name}
                                        </div>
                                      </div>
                                    </button>
                                  )
                                })}
                              </div>
                            ) : null}

                            {/* Per-order English message */}
                            <div className="space-y-1">
                              <div className="flex items-center justify-between gap-2">
                                <Label
                                  htmlFor={`batch-msg-${item.order.id}`}
                                  className="text-[11px] font-semibold text-foreground"
                                >
                                  {t('英文通知话术', 'English Message')}
                                </Label>
                                {draft.messageDirty && draft.stageBucket && !isLocked ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateOrderDraft(item.order.id, prev => ({
                                        ...prev,
                                        messageText: item.default_templates[draft.stageBucket!] ?? '',
                                        messageDirty: false,
                                      }))
                                    }
                                    className="text-[11px] text-muted-foreground hover:text-foreground hover:underline cursor-pointer"
                                  >
                                    {t('恢复默认话术', 'Reset Default')}
                                  </button>
                                ) : null}
                              </div>
                              <Textarea
                                id={`batch-msg-${item.order.id}`}
                                rows={2}
                                disabled={isLocked}
                                value={draft.messageText}
                                onChange={e =>
                                  updateOrderDraft(item.order.id, prev => ({
                                    ...prev,
                                    messageText: e.target.value,
                                    messageDirty: true,
                                  }))
                                }
                                data-testid={`batch-order-message-${item.order.id}`}
                                className="border-border bg-background text-xs leading-relaxed disabled:opacity-90"
                              />
                            </div>
                          </>
                        )}
                      </section>
                    )
                  })}
              </div>

              {submitError ? (
                <Alert variant="destructive" data-testid="batch-submit-error">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription className="text-xs">{submitError}</AlertDescription>
                </Alert>
              ) : null}
            </>
          ) : null}
        </div>

        {/* Fixed Footer */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E2DC] bg-[#FFFFFF] px-6 py-3.5 dark:border-border dark:bg-card">
          <div className="text-[11px] text-muted-foreground">
            {batchResult
              ? t('可随时刷新逐单送达与汇总邮件状态', 'Refresh per-order and summary email status above')
              : orderValidationErrors.length > 0
                ? orderValidationErrors[0]
                : isMultiAccount && sendLiveChat && !multiAccountConfirmed
                  ? t('请先勾选确认上方多账号接收邮箱', 'Confirm the recipient storefront account above')
                  : t('单次批量最多支持同客户 5 笔订单', 'Supports up to 5 orders per batch for one customer')}
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
              className="border-border"
              data-testid="batch-modal-close-btn"
            >
              {batchResult ? t('完成', 'Done') : t('取消', 'Cancel')}
            </Button>

            {!batchResult ? (
              <Button
                type="button"
                size="sm"
                disabled={!canSubmitBatch}
                onClick={() => void handleSubmitBatch()}
                className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
                data-testid="batch-submit-all-btn"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : sendLiveChat ? (
                  <Send className="h-3.5 w-3.5" />
                ) : (
                  <Mail className="h-3.5 w-3.5" />
                )}
                {submitLabel}
              </Button>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
