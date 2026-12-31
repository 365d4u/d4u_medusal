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
  StageEmailDelivery,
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
  isChatDeliveryInProgress,
  isEmailDeliveryInProgress,
  isRecipientEmailEdited,
  isStageBatchResponse,
  isValidRecipientEmail,
  listAvailableNoticeStages,
  listVersionsForNoticeStage,
  MAX_LIVE_CHAT_NOTICE_MEDIA,
  resolveInitialNoticeChannels,
  resolveInitialNoticeSelection,
  resolveInitialRecipientCustomerId,
  resolveSingleNoticeSubmitLabel,
  selectDefaultSendableMediaIds,
  toggleSelectedNoticeMediaId,
  translateEmailDeliveryStatus,
  translateNoticeDeliveryStatus,
  translateUnsendableMediaReason,
  type NoticeDeliveryStatus,
  type NoticeHistoryItem,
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

export interface StageLiveChatNoticeModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  orderId: string | null
  initialStageBucket?: OrderProgressFocusStage | null
  initialVersionNo?: number | null
  onSent?: () => void
}

interface SentNoticeReceipt {
  batchId: string | null
  deliveryId: string | null
  chatStatus: NoticeDeliveryStatus | null
  emailDelivery: StageEmailDelivery | null
  noticeUrl: string | null
  noticeExpiresAt: string | null
  recipientEmail: string | null
  stageBucket: OrderProgressFocusStage
  versionNo: number
  attachmentCount: number
  sentText: string
  sendLiveChat: boolean
  sendEmail: boolean
}

interface FallbackLinkReceipt {
  shareUrl: string
  expiresAt: string
  message: string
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
  const [sendLiveChat, setSendLiveChat] = React.useState(true)
  const [sendEmail, setSendEmail] = React.useState(false)
  const [recipientEmail, setRecipientEmail] = React.useState('')
  const [messageText, setMessageText] = React.useState('')
  const [messageDirty, setMessageDirty] = React.useState(false)

  // Action states
  const [submitting, setSubmitting] = React.useState(false)
  const [submitError, setSubmitError] = React.useState<string | null>(null)
  const [sentReceipt, setSentReceipt] = React.useState<SentNoticeReceipt | null>(null)
  const [fallbackReceipt, setFallbackReceipt] = React.useState<FallbackLinkReceipt | null>(null)
  const [retryingDeliveryId, setRetryingDeliveryId] = React.useState<string | null>(null)
  const [retryingEmailId, setRetryingEmailId] = React.useState<string | null>(null)
  const [issuingLinkDeliveryId, setIssuingLinkDeliveryId] = React.useState<string | null>(null)
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null)

  const abortRef = React.useRef<AbortController | null>(null)
  const requestIdRef = React.useRef<string>(createNoticeRequestId())
  const initializedKeyRef = React.useRef<string | null>(null)
  const linkAutoIssuedRef = React.useRef<string | null>(null)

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
    async (opts?: { initializeSelection?: boolean; silent?: boolean }) => {
      if (!orderId) return
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller

      if (!opts?.silent) {
        setLoading(true)
      }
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

          const channelInit = resolveInitialNoticeChannels(
            res.recipient_resolution.mode,
            res.email_notification
          )
          setSendLiveChat(channelInit.sendLiveChat)
          setSendEmail(channelInit.sendEmail)
          setRecipientEmail(channelInit.recipientEmail)
          resetRequestId()
        }
      } catch (err) {
        if (!controller.signal.aborted && !opts?.silent) {
          setLoadError(
            err instanceof Error
              ? err.message
              : t('加载阶段通知数据失败，请重试', 'Failed to load stage notice data.')
          )
        }
      } finally {
        if (!controller.signal.aborted && !opts?.silent) setLoading(false)
      }
    },
    [orderId, initialStageBucket, initialVersionNo, resetRequestId, t]
  )

  React.useEffect(() => {
    if (!open || !orderId) {
      abortRef.current?.abort()
      initializedKeyRef.current = null
      linkAutoIssuedRef.current = null
      return
    }
    const openKey = `${orderId}:${initialStageBucket ?? ''}:${initialVersionNo ?? ''}`
    if (initializedKeyRef.current === openKey) return
    initializedKeyRef.current = openKey
    linkAutoIssuedRef.current = null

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

  // Poll live status while receipt or history has active in-progress deliveries
  const hasPendingReceipt = Boolean(
    sentReceipt &&
      (isChatDeliveryInProgress(sentReceipt.chatStatus) ||
        isEmailDeliveryInProgress(sentReceipt.emailDelivery?.status))
  )
  const hasPendingHistory = React.useMemo(() => {
    if (!data) return false
    const pendingChat = data.notices.some(n => isChatDeliveryInProgress(n.status))
    const pendingMail = (data.email_deliveries ?? []).some(e =>
      isEmailDeliveryInProgress(e.status)
    )
    return pendingChat || pendingMail
  }, [data])

  React.useEffect(() => {
    if (!open || !orderId || (!hasPendingReceipt && !hasPendingHistory)) return
    let cancelled = false
    const timer = window.setInterval(async () => {
      if (cancelled) return
      try {
        if (sentReceipt?.batchId) {
          const fresh = await adminApi.getUnifiedOrderProgressNoticeBatch(sentReceipt.batchId)
          if (cancelled) return
          const firstItem = fresh.items[0]
          let nextUrl = fresh.notice_url ?? sentReceipt.noticeUrl
          let nextExpiresAt = fresh.notice_expires_at ?? sentReceipt.noticeExpiresAt

          if (
            firstItem?.status === 'sent' &&
            firstItem.delivery_id &&
            !nextUrl &&
            linkAutoIssuedRef.current !== firstItem.delivery_id
          ) {
            linkAutoIssuedRef.current = firstItem.delivery_id
            try {
              const linkRes = await adminApi.issueUnifiedOrderProgressNoticeLink(
                orderId,
                firstItem.delivery_id
              )
              if (!cancelled) {
                nextUrl = linkRes.notice_url
                nextExpiresAt = linkRes.notice_expires_at
              }
            } catch {
              // Operator can still issue link from button
            }
          }

          if (!cancelled) {
            setSentReceipt(prev =>
              prev && prev.batchId === fresh.batch_id
                ? {
                    ...prev,
                    deliveryId: firstItem?.delivery_id ?? prev.deliveryId,
                    chatStatus: firstItem?.status ?? prev.chatStatus,
                    emailDelivery: fresh.email_delivery ?? prev.emailDelivery,
                    noticeUrl: nextUrl,
                    noticeExpiresAt: nextExpiresAt,
                  }
                : prev
            )
          }
        }
        await loadNotices({ initializeSelection: false, silent: true })
      } catch {
        // Silent background refresh
      }
    }, 2500)

    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [open, orderId, hasPendingReceipt, hasPendingHistory, sentReceipt, loadNotices])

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

  const recipientMode = data?.recipient_resolution.mode ?? null
  const primaryAccount = data?.recipient_resolution.accounts[0] ?? null
  const isNoAccount = recipientMode === 'no_account'
  const fallbackEligible = data?.recipient_resolution.fallback_track_eligible ?? false
  const emailInfo = data?.email_notification ?? null
  const emailTemplateEnabled = Boolean(emailInfo?.template_enabled)
  const canSendEmailOnly = Boolean(emailInfo?.can_send_email_only && emailTemplateEnabled)
  const defaultEmail = emailInfo?.default_email ?? null
  const emailEdited = sendEmail && isRecipientEmailEdited(recipientEmail, defaultEmail)
  const emailDeliveries = data?.email_deliveries ?? []
  const showComposeForm = !sentReceipt && (!isNoAccount || canSendEmailOnly)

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

  const handleSendNotice = async () => {
    if (!orderId || !data || !selectedStage || selectedVersion === null || submitting) return
    const trimmedText = messageText.trim()
    const trimmedEmail = recipientEmail.trim()

    if (!sendLiveChat && !sendEmail) {
      setSubmitError(
        t('请至少勾选一种发送渠道（Live Chat 或邮件通知）', 'Select at least one delivery channel.')
      )
      return
    }
    if (sendLiveChat && !recipientCustomerId) {
      setSubmitError(t('请先选择客户的官网接收账号', 'Please select a customer account first.'))
      return
    }
    if (sendEmail && !emailTemplateEnabled) {
      setSubmitError(
        t('邮件模板未开启，请先在通讯设置中开启或取消勾选邮件通知', 'Email template is disabled.')
      )
      return
    }
    if (sendEmail && !isValidRecipientEmail(trimmedEmail)) {
      setSubmitError(
        t('请输入有效的收件邮箱地址', 'Please enter a valid recipient email address.')
      )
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
        send_live_chat: sendLiveChat,
        send_email: sendEmail,
        ...(sendLiveChat && recipientCustomerId ? { medusa_customer_id: recipientCustomerId } : {}),
        ...(sendEmail && trimmedEmail ? { recipient_email: trimmedEmail } : {}),
        create_notice_link: sendLiveChat,
        request_id: requestIdRef.current,
      })

      if (isStageBatchResponse(res)) {
        const firstItem = res.items[0]
        const deliveryId = firstItem?.delivery_id ?? null
        const chatStatus = firstItem?.status ?? null
        let finalUrl = res.notice_url
        let finalExpiresAt = res.notice_expires_at

        if (sendLiveChat && deliveryId && chatStatus === 'sent' && !finalUrl) {
          linkAutoIssuedRef.current = deliveryId
          try {
            const linkRes = await adminApi.issueUnifiedOrderProgressNoticeLink(orderId, deliveryId)
            finalUrl = linkRes.notice_url
            finalExpiresAt = linkRes.notice_expires_at
          } catch {
            // Operator can still issue link from receipt or history
          }
        }

        const matchedAccountEmail =
          data.recipient_resolution.accounts.find(a => a.medusa_customer_id === recipientCustomerId)
            ?.email ?? null

        setSentReceipt({
          batchId: res.batch_id,
          deliveryId,
          chatStatus,
          emailDelivery: res.email_delivery,
          noticeUrl: finalUrl,
          noticeExpiresAt: finalExpiresAt,
          recipientEmail: res.email_delivery?.recipient_email ?? matchedAccountEmail,
          stageBucket: selectedStage,
          versionNo: selectedVersion,
          attachmentCount: selectedMediaIds.length,
          sentText: trimmedText,
          sendLiveChat,
          sendEmail,
        })
      } else {
        let finalUrl = res.notice_url
        let finalExpiresAt = res.notice_expires_at
        if (!finalUrl) {
          try {
            const linkRes = await adminApi.issueUnifiedOrderProgressNoticeLink(
              orderId,
              res.delivery_id
            )
            finalUrl = linkRes.notice_url
            finalExpiresAt = linkRes.notice_expires_at
          } catch {
            // Operator can copy link from history row
          }
        }
        setSentReceipt({
          batchId: null,
          deliveryId: res.delivery_id,
          chatStatus: res.status,
          emailDelivery: null,
          noticeUrl: finalUrl,
          noticeExpiresAt: finalExpiresAt,
          recipientEmail: res.recipient_email,
          stageBucket: res.stage_bucket,
          versionNo: res.version_no,
          attachmentCount: res.attachment_count,
          sentText: trimmedText,
          sendLiveChat: true,
          sendEmail: false,
        })
      }

      resetRequestId()
      toast.success(
        sendLiveChat && sendEmail
          ? t('阶段通知已提交，邮件将随聊天送达自动发出', 'Notice submitted for Live Chat & Email.')
          : sendEmail
            ? t('邮件阶段通知已排队发送', 'Email stage notice queued.')
            : t('已提交发送至 Live Chat', 'Submitted to Live Chat.')
      )
      await loadNotices({ initializeSelection: false, silent: true })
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

  const handleRetryNotice = async (deliveryId: string) => {
    if (!orderId || retryingDeliveryId) return
    setRetryingDeliveryId(deliveryId)
    try {
      await adminApi.retryUnifiedOrderProgressNotice(orderId, deliveryId)
      toast.success(t('已重新提交发送至 Live Chat', 'Notice re-queued for Live Chat delivery.'))
      if (sentReceipt && sentReceipt.deliveryId === deliveryId) {
        setSentReceipt(prev => (prev ? { ...prev, chatStatus: 'pending' } : prev))
      }
      await loadNotices({ initializeSelection: false, silent: true })
      onSent?.()
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : t('重试失败，请稍后再试', 'Retry failed.')
      )
    } finally {
      setRetryingDeliveryId(null)
    }
  }

  const handleRetryEmailDelivery = async (emailDeliveryId: string) => {
    if (retryingEmailId) return
    setRetryingEmailId(emailDeliveryId)
    try {
      await adminApi.retryUnifiedOrderProgressNoticeEmail(emailDeliveryId)
      toast.success(t('已重新排队发送邮件通知', 'Email notification re-queued.'))
      if (sentReceipt?.emailDelivery?.id === emailDeliveryId) {
        setSentReceipt(prev =>
          prev && prev.emailDelivery
            ? {
                ...prev,
                emailDelivery: {
                  ...prev.emailDelivery,
                  status: 'queued',
                  last_error: null,
                },
              }
            : prev
        )
      }
      await loadNotices({ initializeSelection: false, silent: true })
      onSent?.()
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : t('邮件重试失败，请稍后再试', 'Email retry failed.')
      )
    } finally {
      setRetryingEmailId(null)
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

  const handleIssueReceiptLink = async () => {
    if (!orderId || !sentReceipt?.deliveryId || issuingLinkDeliveryId) return
    setIssuingLinkDeliveryId(sentReceipt.deliveryId)
    try {
      const res = await adminApi.issueUnifiedOrderProgressNoticeLink(
        orderId,
        sentReceipt.deliveryId
      )
      setSentReceipt(prev =>
        prev
          ? {
              ...prev,
              noticeUrl: res.notice_url,
              noticeExpiresAt: res.notice_expires_at,
            }
          : prev
      )
      await copyToClipboard(
        res.notice_url,
        'receipt-url',
        '7 天聊天直达短链已复制',
        '7-day Live Chat link copied'
      )
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : t('获取聊天短链失败，请稍后重试', 'Failed to issue chat link.')
      )
    } finally {
      setIssuingLinkDeliveryId(null)
    }
  }

  const canSubmitNotice =
    !loading &&
    !submitting &&
    Boolean(data) &&
    (sendLiveChat || sendEmail) &&
    (!sendLiveChat || (!isNoAccount && Boolean(recipientCustomerId))) &&
    (!sendEmail || (emailTemplateEnabled && isValidRecipientEmail(recipientEmail))) &&
    selectedStage !== null &&
    selectedVersion !== null &&
    selectedMediaIds.length > 0 &&
    messageText.trim().length > 0

  const submitButtonLabel = resolveSingleNoticeSubmitLabel({
    sendLiveChat,
    sendEmail,
    submitting,
    locale,
  })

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
                  '直发官网 Live Chat 并同步发送阶段进度邮件，同时生成 7 天直达短链',
                  'Send stage updates to customer Live Chat and email with a 7-day direct link.'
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
              {/* 1. 发送渠道与接收人区（Live Chat + 内置邮件通知） */}
              <section
                className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-3 space-y-3 dark:border-border dark:bg-muted/30"
                data-testid="notice-recipient-section"
                data-recipient-mode={data.recipient_resolution.mode}
              >
                {/* Live Chat 渠道区 */}
                {recipientMode === 'single_account' && primaryAccount ? (
                  <div className="flex items-start gap-2.5">
                    <Checkbox
                      id="notice-send-live-chat-checkbox"
                      checked={sendLiveChat}
                      disabled={Boolean(sentReceipt) || submitting}
                      onCheckedChange={checked => {
                        setSendLiveChat(Boolean(checked))
                        setSubmitError(null)
                        resetRequestId()
                      }}
                      data-testid="notice-send-live-chat-checkbox"
                      className="mt-0.5"
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <Label
                        htmlFor="notice-send-live-chat-checkbox"
                        className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-[#0B0B0B] cursor-pointer dark:text-foreground"
                      >
                        <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-600 dark:bg-emerald-400" />
                        <span>{t('发送至 Live Chat', 'Send to Live Chat')}</span>
                        <span
                          className="font-mono font-medium text-muted-foreground"
                          data-testid="notice-single-account-email"
                        >
                          ({primaryAccount.email})
                        </span>
                      </Label>
                      <p className="text-[11px] text-muted-foreground">
                        {t(
                          '将直发至客户官网 Live Chat，并自动同步留档到 CRM 收件箱（标「系统通知 — 订单进度」）',
                          'Delivers directly to customer Live Chat and archives in CRM inbox (System Notice — Order Progress).'
                        )}
                      </p>
                    </div>
                  </div>
                ) : recipientMode === 'multiple_accounts' ? (
                  <div className="space-y-2">
                    <div className="flex items-start gap-2.5">
                      <Checkbox
                        id="notice-send-live-chat-checkbox"
                        checked={sendLiveChat}
                        disabled={Boolean(sentReceipt) || submitting}
                        onCheckedChange={checked => {
                          setSendLiveChat(Boolean(checked))
                          setSubmitError(null)
                          resetRequestId()
                        }}
                        data-testid="notice-send-live-chat-checkbox"
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1 space-y-2">
                        <Label
                          htmlFor="notice-send-live-chat-checkbox"
                          className="flex items-center gap-1.5 text-xs font-semibold text-[#0B0B0B] cursor-pointer dark:text-foreground"
                        >
                          <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-600 dark:bg-emerald-400" />
                          <span>
                            {t(
                              '发送至 Live Chat（该客户关联多个官网账号，请选择本次接收邮箱）',
                              'Send to Live Chat (multiple accounts found — select recipient)'
                            )}
                          </span>
                        </Label>
                        <Select
                          disabled={!sendLiveChat || Boolean(sentReceipt) || submitting}
                          value={recipientCustomerId}
                          onValueChange={val => {
                            setRecipientCustomerId(val)
                            setSubmitError(null)
                            resetRequestId()
                          }}
                        >
                          <SelectTrigger
                            id="notice-recipient-select"
                            className="h-9 bg-background border-border text-xs font-mono"
                            data-testid="notice-recipient-select"
                          >
                            <SelectValue
                              placeholder={t('请选择客户官网邮箱', 'Select customer email')}
                            />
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
                            '将直发至客户官网 Live Chat，并自动同步留档到 CRM 收件箱（标「系统通知 — 订单进度」）',
                            'Delivers to the selected account Live Chat and archives in CRM inbox.'
                          )}
                        </p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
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
                        {canSendEmailOnly
                          ? t(
                              '已自动切换为「仅发送邮件通知（主按钮将自动附免登录进度页链接）」，选好阶段素材即可直接发送；也可在底部生成免登录进度短链手工转发。',
                              'Switched automatically to Email Notice Only with a login-free progress page button included.'
                            )
                          : fallbackEligible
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

                {/* 同步发送邮件通知区块 */}
                <div
                  className="border-t border-[#E5E2DC] pt-3 space-y-2 dark:border-border"
                  data-testid="notice-email-section"
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-start gap-2.5">
                      <Checkbox
                        id="notice-send-email-checkbox"
                        checked={sendEmail}
                        disabled={
                          !emailTemplateEnabled ||
                          Boolean(sentReceipt) ||
                          submitting ||
                          (isNoAccount && canSendEmailOnly)
                        }
                        onCheckedChange={checked => {
                          setSendEmail(Boolean(checked))
                          setSubmitError(null)
                          resetRequestId()
                        }}
                        data-testid="notice-send-email-checkbox"
                        className="mt-0.5"
                      />
                      <div className="min-w-0 space-y-0.5">
                        <Label
                          htmlFor="notice-send-email-checkbox"
                          className={`flex flex-wrap items-center gap-1.5 text-xs font-semibold ${
                            emailTemplateEnabled
                              ? 'text-[#0B0B0B] cursor-pointer dark:text-foreground'
                              : 'text-muted-foreground cursor-not-allowed'
                          }`}
                        >
                          <Mail className="h-3.5 w-3.5 shrink-0" />
                          <span>
                            {isNoAccount && canSendEmailOnly
                              ? t('仅发送邮件通知', 'Send Email Notice Only')
                              : t('同步发送邮件通知', 'Also Send Email Notice')}
                          </span>
                          {isNoAccount && canSendEmailOnly ? (
                            <span
                              data-testid="notice-email-only-badge"
                              className="rounded-full border border-primary bg-primary px-2 py-0.5 text-[10px] font-medium text-primary-foreground"
                            >
                              {t('自动附免登录进度页链接', 'Includes login-free progress link')}
                            </span>
                          ) : null}
                        </Label>

                        {!emailTemplateEnabled ? (
                          <p
                            className="text-[11px] text-muted-foreground"
                            data-testid="notice-email-template-disabled"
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
                                  'Live Chat 送达后自动发送阶段进度邮件，内含实拍预览图与直达聊天按钮',
                                  'Automatically emails stage photos and a direct Live Chat button once delivered.'
                                )
                              : t(
                                  '发送阶段进度邮件，内含实拍预览图与免登录进度页按钮',
                                  'Emails stage photos and a login-free order progress button.'
                                )}
                          </p>
                        )}
                      </div>
                    </div>

                    {/* 收件邮箱输入框（可编辑） */}
                    {emailTemplateEnabled ? (
                      <div className="sm:w-72 shrink-0">
                        <Input
                          type="email"
                          value={recipientEmail}
                          disabled={!sendEmail || Boolean(sentReceipt) || submitting}
                          onChange={e => {
                            setRecipientEmail(e.target.value)
                            setSubmitError(null)
                            resetRequestId()
                          }}
                          placeholder={t('输入收件邮箱地址', 'Recipient email address')}
                          aria-label={t('邮件通知收件邮箱', 'Notification recipient email')}
                          data-testid="notice-recipient-email-input"
                          className="h-8 border-border bg-background font-mono text-xs text-foreground disabled:bg-muted disabled:text-muted-foreground"
                        />
                      </div>
                    ) : null}
                  </div>

                  {emailEdited ? (
                    <p
                      data-testid="notice-email-edited-hint"
                      className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200"
                    >
                      {t(
                        '仅本次通知使用，不会修改客户档案邮箱；收件人可通过邮件内链接查看本次进度',
                        'Used for this notice only and will not change the customer profile email; the recipient can view this progress via the link inside the email.'
                      )}
                    </p>
                  ) : null}
                </div>
              </section>

              {/* 发送成功回执卡（Live Chat + 邮件双态） */}
              {sentReceipt ? (
                <section
                  data-testid="notice-sent-receipt"
                  className="rounded-xl border-2 border-[#0B0B0B] bg-[#FFFFFF] p-4 space-y-3 dark:border-primary dark:bg-background"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                      <span className="text-sm font-semibold text-[#0B0B0B] dark:text-foreground">
                        {t('阶段通知已提交', 'Stage Notice Submitted')}
                      </span>
                      {sentReceipt.sendLiveChat && sentReceipt.chatStatus ? (
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusPillClasses(
                            translateNoticeDeliveryStatus(sentReceipt.chatStatus).tone
                          )}`}
                          data-testid="notice-receipt-status"
                        >
                          {t(
                            translateNoticeDeliveryStatus(sentReceipt.chatStatus).zh,
                            translateNoticeDeliveryStatus(sentReceipt.chatStatus).en
                          )}
                        </span>
                      ) : null}
                      {sentReceipt.emailDelivery ? (
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusPillClasses(
                            translateEmailDeliveryStatus(sentReceipt.emailDelivery.status).tone
                          )}`}
                          data-testid="notice-receipt-email-status"
                        >
                          {t('邮件：', 'Email: ')}
                          {t(
                            translateEmailDeliveryStatus(sentReceipt.emailDelivery.status).zh,
                            translateEmailDeliveryStatus(sentReceipt.emailDelivery.status).en
                          )}
                        </span>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      onClick={() => setSentReceipt(null)}
                      className="text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline cursor-pointer"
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
                      {t(
                        `已附 ${sentReceipt.attachmentCount} 件素材`,
                        `${sentReceipt.attachmentCount} media item(s)`
                      )}
                    </span>
                    {sentReceipt.recipientEmail ? (
                      <span className="font-mono">{sentReceipt.recipientEmail}</span>
                    ) : null}
                  </div>

                  {/* 邮件投递明细条 */}
                  {sentReceipt.emailDelivery ? (
                    <div
                      data-testid="notice-receipt-email-row"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/60 px-3 py-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <Mail className="h-3.5 w-3.5 shrink-0 text-foreground" />
                        <span className="font-mono text-foreground">
                          {sentReceipt.emailDelivery.recipient_email}
                        </span>
                        {sentReceipt.emailDelivery.email_edited ? (
                          <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                            {t('本次改址', 'Edited')}
                          </Badge>
                        ) : null}
                        <span className="text-[11px] text-muted-foreground">
                          {t(
                            translateEmailDeliveryStatus(sentReceipt.emailDelivery.status).zh,
                            translateEmailDeliveryStatus(sentReceipt.emailDelivery.status).en
                          )}
                        </span>
                      </div>

                      {sentReceipt.emailDelivery.status === 'failed' ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={Boolean(retryingEmailId)}
                          onClick={() =>
                            void handleRetryEmailDelivery(sentReceipt.emailDelivery!.id)
                          }
                          className="h-7 border-red-200 bg-background px-2.5 text-[11px] text-red-700 hover:bg-red-50 dark:border-red-800/70 dark:text-red-300 dark:hover:bg-red-950/60"
                          data-testid="notice-receipt-email-retry-btn"
                        >
                          {retryingEmailId === sentReceipt.emailDelivery.id ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <RotateCcw className="h-3 w-3" />
                          )}
                          {t('重试', 'Retry')}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}

                  {/* Live Chat 失败原位重试 */}
                  {sentReceipt.sendLiveChat &&
                  sentReceipt.chatStatus === 'failed' &&
                  sentReceipt.deliveryId ? (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800 dark:border-red-800/70 dark:bg-red-950/50 dark:text-red-200">
                      <span>
                        {t(
                          'Live Chat 发送未完成，可点击右侧按钮重试发送。',
                          'Live Chat delivery failed. Click Retry to send again.'
                        )}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={Boolean(retryingDeliveryId)}
                        onClick={() => void handleRetryNotice(sentReceipt.deliveryId!)}
                        className="h-7 border-red-300 bg-background text-red-700 hover:bg-red-50 dark:border-red-800/70 dark:text-red-300 dark:hover:bg-red-950/60 text-xs"
                      >
                        <RotateCcw className="h-3 w-3" />
                        {t('一键重试', 'Retry')}
                      </Button>
                    </div>
                  ) : null}

                  {/* Live Chat 7 天直达短链复制区 */}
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
                            className="h-8 bg-primary text-primary-foreground hover:bg-primary/90 text-xs"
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
                            className="h-8 border-primary bg-background text-foreground hover:bg-muted text-xs"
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
                          '提示：客户点击该直达短链即可快速进入官网 Live Chat 查看本次素材并回复，方便您同步发至 WhatsApp / IG / 短信提醒。',
                          'Tip: Share this link via WhatsApp, Instagram, or SMS so the customer can jump straight into Live Chat.'
                        )}
                      </p>
                    </div>
                  ) : sentReceipt.sendLiveChat &&
                    sentReceipt.chatStatus === 'sent' &&
                    sentReceipt.deliveryId ? (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/60 px-3 py-2 text-xs">
                      <span className="text-muted-foreground">
                        {t(
                          'Live Chat 已送达，可立即生成 7 天聊天直达短链。',
                          'Delivered to Live Chat. Generate a 7-day direct chat link.'
                        )}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 bg-primary text-primary-foreground hover:bg-primary/90 text-xs"
                        disabled={Boolean(issuingLinkDeliveryId)}
                        onClick={() => void handleIssueReceiptLink()}
                      >
                        {issuingLinkDeliveryId ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Link2 className="h-3 w-3" />
                        )}
                        {t('获取并复制短链', 'Get & Copy Link')}
                      </Button>
                    </div>
                  ) : null}
                </section>
              ) : null}

              {/* 无账号手工回退：免登录进度链接回执卡 */}
              {fallbackReceipt ? (
                <section
                  data-testid="notice-fallback-receipt"
                  className="rounded-xl border-2 border-[#0B0B0B] bg-[#FFFFFF] p-4 space-y-2.5 dark:border-primary dark:bg-background"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#0B0B0B] dark:text-foreground">
                    <CheckCircle2 className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
                    <span>{t('免登录进度链接已生成', 'Login-Free Progress Link Ready')}</span>
                  </div>
                  <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/60 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <span
                      className="break-all font-mono text-xs font-semibold text-foreground"
                      data-testid="notice-fallback-url"
                    >
                      {fallbackReceipt.shareUrl}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 bg-primary text-primary-foreground hover:bg-primary/90 text-xs"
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
                        className="h-7 border-border bg-background text-xs"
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

              {/* 2. 阶段 / 版本选择 & 素材勾选网格 & 英文话术 */}
              {showComposeForm ? (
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
                                className="text-muted-foreground hover:text-foreground hover:underline underline-offset-2 cursor-pointer"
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
                        className="rounded-lg border border-dashed border-border bg-muted/60 px-4 py-6 text-center text-xs text-muted-foreground"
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
                                        ? 'rounded-md border border-primary bg-primary px-2 py-0.5 font-mono text-[11px] font-semibold text-primary-foreground cursor-pointer'
                                        : 'rounded-md border border-border bg-background px-2 py-0.5 font-mono text-[11px] font-medium text-foreground hover:border-foreground cursor-pointer'
                                    }
                                  >
                                    V{ver.version_no}
                                  </button>
                                )
                              })}
                            </div>
                          ) : null}
                        </div>

                        {priorNotice ? (
                          <div
                            data-testid="notice-duplicate-reminder"
                            className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200"
                          >
                            <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
                            <span>
                              {t(
                                `该阶段 V${priorNotice.version_no} 已于 ${formatDateTime(priorNotice.created_at, locale)} 由 ${priorNotice.operator_name || '运营人员'} 发送过，确认无误后仍可再次发送。`,
                                `V${priorNotice.version_no} for this stage was already sent on ${formatDateTime(priorNotice.created_at, locale)} by ${priorNotice.operator_name || 'staff'}. You may still send again if needed.`
                              )}
                            </span>
                          </div>
                        ) : null}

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
                                      ? 'cursor-not-allowed border-border bg-muted opacity-55'
                                      : checked
                                        ? 'cursor-pointer border-2 border-primary bg-card'
                                        : 'cursor-pointer border-border bg-card hover:border-foreground/60'
                                  }`}
                                >
                                  <div className="relative aspect-[4/3] w-full overflow-hidden bg-muted">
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

                                    <span
                                      aria-hidden="true"
                                      className={`absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded border transition-colors ${
                                        disabled
                                          ? 'border-border bg-muted text-muted-foreground'
                                          : checked
                                            ? 'border-primary bg-primary text-primary-foreground'
                                            : 'border-foreground/40 bg-background text-transparent'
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
                            className="text-[11px] font-medium text-muted-foreground hover:text-foreground hover:underline underline-offset-2 cursor-pointer"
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
                        className="border-border bg-background text-xs leading-relaxed focus-visible:ring-ring/20"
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

              {/* 4. 本单通知记录区（Live Chat + 邮件通知记录） */}
              <section
                className="space-y-3 border-t border-[#E5E2DC] pt-4 dark:border-border"
                data-testid="notice-history-section"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h4 className="text-xs font-semibold text-[#0B0B0B] dark:text-foreground">
                      {t('本单通知记录', 'Notice History')}
                    </h4>
                    <Badge variant="muted" className="px-1.5 py-0 text-[10px] tabular-nums">
                      {data.notices.length + emailDeliveries.length}
                    </Badge>
                  </div>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void loadNotices({ initializeSelection: false })}
                    className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                    data-testid="notice-history-refresh-btn"
                  >
                    <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
                    {t('刷新状态', 'Refresh')}
                  </button>
                </div>

                {/* Live Chat 记录 */}
                {data.notices.length === 0 && emailDeliveries.length === 0 ? (
                  <div
                    className="rounded-lg border border-dashed border-border bg-muted/60 px-4 py-4 text-center text-xs text-muted-foreground"
                    data-testid="notice-history-empty"
                  >
                    {t('暂无阶段通知发送记录', 'No stage notices sent yet.')}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {data.notices.length > 0 ? (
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
                                  <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                                    Live Chat
                                  </Badge>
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
                                    {t(
                                      `${notice.attachment_count} 件素材`,
                                      `${notice.attachment_count} files`
                                    )}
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
                                    onClick={() => void handleRetryNotice(notice.delivery_id)}
                                    className="h-7 border-red-200 bg-background px-2.5 text-[11px] text-red-700 hover:bg-red-50 dark:border-red-800/70 dark:text-red-300 dark:hover:bg-red-950/60"
                                    data-testid={`notice-retry-btn-${notice.delivery_id}`}
                                  >
                                    {isRetrying ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <RotateCcw className="h-3 w-3" />
                                    )}
                                    {isRetrying
                                      ? t('重试中...', 'Retrying...')
                                      : t('一键重试', 'Retry')}
                                  </Button>
                                ) : null}

                                {notice.can_issue_notice_link ? (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={Boolean(issuingLinkDeliveryId)}
                                    onClick={() => void handleCopyHistoryNoticeLink(notice)}
                                    className="h-7 border-border bg-background px-2.5 text-[11px] text-foreground hover:border-foreground"
                                    data-testid={`notice-history-link-btn-${notice.delivery_id}`}
                                  >
                                    {isIssuingLink ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : linkCopied ? (
                                      <Check className="h-3 w-3 text-emerald-700 dark:text-emerald-400" />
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
                    ) : null}

                    {/* 邮件通知记录 */}
                    {emailDeliveries.length > 0 ? (
                      <div
                        className="divide-y divide-[#E5E2DC] rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] dark:divide-border dark:border-border dark:bg-card"
                        data-testid="notice-email-history-list"
                      >
                        {emailDeliveries.map(mail => {
                          const statusMeta = translateEmailDeliveryStatus(mail.status)
                          const isRetrying = retryingEmailId === mail.id
                          return (
                            <div
                              key={mail.id}
                              data-testid={`notice-email-history-row-${mail.id}`}
                              className="flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                            >
                              <div className="min-w-0 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                                    <Mail className="mr-1 h-2.5 w-2.5" />
                                    {t('邮件通知', 'Email')}
                                  </Badge>
                                  <span className="font-mono text-xs font-medium text-[#0B0B0B] dark:text-foreground truncate max-w-[240px]">
                                    {mail.recipient_email}
                                  </span>
                                  {mail.email_edited ? (
                                    <Badge variant="muted" className="px-1.5 py-0 text-[10px]">
                                      {t('本次改址', 'Edited')}
                                    </Badge>
                                  ) : null}
                                  <span
                                    className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${statusPillClasses(
                                      statusMeta.tone
                                    )}`}
                                    data-testid={`notice-email-history-status-${mail.id}`}
                                  >
                                    {t(statusMeta.zh, statusMeta.en)}
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground tabular-nums">
                                  <span>{formatDateTime(mail.sent_at ?? mail.created_at, locale)}</span>
                                  <span>
                                    {t('操作人：', 'By ')}
                                    {mail.operator_name || t('运营人员', 'Staff')}
                                  </span>
                                  {mail.attempt_count > 1 ? (
                                    <span>
                                      {t(`第 ${mail.attempt_count} 次投递`, `Attempt ${mail.attempt_count}`)}
                                    </span>
                                  ) : null}
                                </div>
                                {mail.status === 'uncertain' ? (
                                  <p className="text-[11px] text-orange-800 dark:text-orange-300">
                                    {t(
                                      '投递状态待核实，不可盲重发，请先在邮件发送记录核对是否已到达客户邮箱。',
                                      'Delivery status unconfirmed. Check delivery logs before resending.'
                                    )}
                                  </p>
                                ) : null}
                              </div>

                              <div className="flex items-center gap-1.5 shrink-0">
                                {statusMeta.canRetry ? (
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    disabled={Boolean(retryingEmailId)}
                                    onClick={() => void handleRetryEmailDelivery(mail.id)}
                                    className="h-7 border-red-200 bg-background px-2.5 text-[11px] text-red-700 hover:bg-red-50 dark:border-red-800/70 dark:text-red-300 dark:hover:bg-red-950/60"
                                    data-testid={`notice-email-retry-btn-${mail.id}`}
                                  >
                                    {isRetrying ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <RotateCcw className="h-3 w-3" />
                                    )}
                                    {isRetrying ? t('重试中...', 'Retrying...') : t('重试', 'Retry')}
                                  </Button>
                                ) : null}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    ) : null}
                  </div>
                )}
              </section>
            </>
          ) : null}
        </div>

        {/* Fixed Footer */}
        <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E2DC] bg-[#FFFFFF] px-6 py-3.5 dark:border-border dark:bg-card">
          <div className="text-[11px] text-muted-foreground">
            {isNoAccount && canSendEmailOnly
              ? t('无账号订单自动附免登录进度页链接', 'Includes login-free progress link automatically')
              : isNoAccount
                ? t('免登录进度链接零阻断兜底', 'Login-free progress link fallback')
                : sentReceipt
                  ? t('可在上方或记录区随时刷新状态与复制短链', 'Refresh status or copy link above')
                  : sendLiveChat
                    ? t('发送后自动生成 7 天聊天直达短链', 'Auto-generates a 7-day chat link')
                    : t('仅发送阶段进度邮件通知', 'Email notification only')}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
              className="border-border"
              data-testid="notice-modal-close-btn"
            >
              {sentReceipt || fallbackReceipt ? t('完成', 'Done') : t('取消', 'Cancel')}
            </Button>

            {isNoAccount && fallbackEligible && !sentReceipt ? (
              <Button
                type="button"
                size="sm"
                variant={canSendEmailOnly ? 'outline' : 'default'}
                disabled={submitting}
                onClick={() => void handleFallbackProgressLink()}
                className={
                  canSendEmailOnly
                    ? 'border-border bg-background text-foreground hover:border-foreground'
                    : 'bg-primary text-primary-foreground hover:bg-primary/90'
                }
                data-testid="notice-fallback-link-btn"
              >
                {submitting && !canSendEmailOnly ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Link2 className="h-3.5 w-3.5" />
                )}
                {t('生成免登录进度链接并复制话术', 'Create Login-Free Link & Copy')}
              </Button>
            ) : null}

            {showComposeForm ? (
              <Button
                type="button"
                size="sm"
                disabled={!canSubmitNotice}
                onClick={() => void handleSendNotice()}
                className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
                data-testid="notice-send-live-chat-btn"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : sendLiveChat ? (
                  <Send className="h-3.5 w-3.5" />
                ) : (
                  <Mail className="h-3.5 w-3.5" />
                )}
                {submitButtonLabel}
              </Button>
            ) : null}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
