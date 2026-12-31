'use client'

import * as React from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FileDown,
  Gem,
  History,
  Link2,
  Mail,
  RefreshCw,
  ShieldAlert,
  User,
} from 'lucide-react'
import type {
  PaymentBillAttempt,
  PaymentBillDetail,
  PaymentBillOceanReceipt,
  PaymentBillRef,
  PaymentBillSource,
} from '@d4u/contracts'
import { adminApi, AdminApiError } from '@/lib/api-client'
import { withBasePath } from '@/lib/base-path'
import { formatMoney } from '@/lib/format'
import {
  generateLowercaseUuid,
  invoiceContactConflictMessage,
  MAX_MANUAL_INVOICE_NOTE_LENGTH,
} from '@/lib/shipping-bills-helpers'
import {
  billStatusTone,
  displayOrUnfilled,
  extractAuditDiffEntries,
  formatAuditEventTitle,
  formatAuditFieldValue,
  formatBillMoneyOrDash,
  formatBillNumber,
  formatPaymentBillPdfError,
  formatPaymentBillsError,
  formatShanghaiDateTime,
  getBillGatewayOrderRef,
  getBillPaymentMethodLabel,
  getSafeReferenceImageUrl,
  isBillPdfExportable,
  isInvoiceStatusChangeConflict,
  receiptEventTone,
  translateAuditFieldLabel,
  translateAuditSource,
  translateBillGateway,
  translateBillOrigin,
  translateBillRiskReason,
  translateBillSource,
  translateBillStatus,
  translateBillTimeBasis,
  translateReceiptEventState,
  triggerPdfDownload,
  truncateId,
} from '@/lib/payment-bills-helpers'
import {
  translateManualRefundChannel,
  unifiedOrdersApi,
} from '@/lib/unified-orders-api'
import {
  buildBillShortLinkPayload,
  formatShortLinkErrorMessage,
} from '@/lib/short-links-helpers'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { StatusDotPill } from '@/components/orders/order-visuals'
import {
  AddressCard,
  OrderShippingAddressCard,
  SubmittedPaymentContactBlock,
} from './payment-contact-cards'
import { PaymentBillClaimPanel } from './payment-bill-claim-panel'

export interface PaymentBillDetailSheetProps {
  billRef: PaymentBillRef | null
  open: boolean
  allowedSources?: readonly PaymentBillSource[]
  onOpenChange: (open: boolean) => void
  onMutated: () => void
}

function billRefKey(ref: PaymentBillRef): string {
  return `${ref.source}:${ref.ref}`
}

function OceanReceiptBlock({
  receipt,
  t,
}: {
  receipt: PaymentBillOceanReceipt
  t: (zh: string, en: string) => string
}) {
  const entries: Array<[string, string | null]> = [
    [t('Ocean 交易号', 'Ocean Payment ID'), receipt.payment_id],
    [t('网关订单号', 'Gateway Order'), receipt.order_number],
    [t('网关状态', 'Gateway Status'), receipt.payment_status],
    [t('鉴权类型', 'Auth Type'), receipt.payment_authType],
    [t('返回详情', 'Details'), receipt.details],
    [t('风控结果', 'Risk'), receipt.risk],
    [t('卡号末四位', 'Card Last 4'), receipt.card_last_four ? `•••• ${receipt.card_last_four}` : null],
  ].filter(([, v]) => Boolean(v)) as Array<[string, string]>

  if (entries.length === 0) return null

  return (
    <div className="rounded-md border border-[#E5E2DC] dark:border-border bg-[#F7F6F3]/60 dark:bg-muted/30 p-2.5 space-y-1.5">
      <div className="text-[11px] font-medium text-foreground">
        {t('渠道回执', 'Payment Provider Receipt')}
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px]">
        {entries.map(([label, val]) => (
          <div key={label} className="min-w-0">
            <span className="text-muted-foreground">{label}: </span>
            <span className="font-mono text-foreground break-all">{val}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function ReferenceThumbnail({
  url,
  alt,
  emptyLabel,
}: {
  url: string | null | undefined
  alt: string
  emptyLabel: string
}) {
  const safeUrl = React.useMemo(() => getSafeReferenceImageUrl(url), [url])
  const [imgFailed, setImgFailed] = React.useState(false)

  React.useEffect(() => {
    setImgFailed(false)
  }, [safeUrl])

  if (!safeUrl || imgFailed) {
    return (
      <div
        className="flex h-20 w-20 shrink-0 flex-col items-center justify-center rounded-lg border border-[#E5E2DC] dark:border-border bg-[#F7F6F3] dark:bg-muted text-muted-foreground"
        data-testid="detail-reference-thumb-placeholder"
      >
        <Gem className="h-5 w-5 opacity-60" />
        <span className="mt-1 text-[10px]">{emptyLabel}</span>
      </div>
    )
  }

  return (
    <div className="h-20 w-20 shrink-0 overflow-hidden rounded-lg border border-[#E5E2DC] dark:border-border bg-[#F7F6F3] dark:bg-muted">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={safeUrl}
        alt={alt}
        className="h-full w-full object-cover"
        onError={() => setImgFailed(true)}
        data-testid="detail-reference-thumb-img"
      />
    </div>
  )
}

export function PaymentBillDetailSheet({
  billRef,
  open,
  allowedSources,
  onOpenChange,
  onMutated,
}: PaymentBillDetailSheetProps) {
  const { locale, t } = useAdminI18n()
  const { permissions, transitionCapabilities } = useStaffSession()
  const customOrderMutationsEnabled =
    transitionCapabilities.custom_order_admin_mutations_enabled
  const allowedSourcesRef = React.useRef<readonly PaymentBillSource[] | undefined>(allowedSources)
  allowedSourcesRef.current = allowedSources
  const allowedSourcesKey = allowedSources ? allowedSources.join(',') : '__all__'
  const isSourceAllowed = React.useCallback((src: PaymentBillSource): boolean => {
    const allowed = allowedSourcesRef.current
    return !allowed || allowed.includes(src)
  }, [])

  const [detail, setDetail] = React.useState<PaymentBillDetail | null>(null)
  const [loading, setLoading] = React.useState(false)
  const [refreshing, setRefreshing] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  // P1-2: Explicit post-write refresh failure & stale-write lockout
  const [refreshError, setRefreshError] = React.useState<string | null>(null)
  const [staleAfterWrite, setStaleAfterWrite] = React.useState(false)
  // P1-2: Status-change 409 explanation persisted outside the editable contact form
  const [statusConflictNotice, setStatusConflictNotice] = React.useState<string | null>(null)

  // Contact edit state (Path A only)
  const [editEmail, setEditEmail] = React.useState('')
  const [editNote, setEditNote] = React.useState('')
  const [contactError, setContactError] = React.useState<string | null>(null)

  // Action states (per-bill write mutex survives sheet close/reopen so rapid close+reopen cannot double-write)
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null)
  const [copyingShortUrl, setCopyingShortUrl] = React.useState(false)
  const shortUrlCacheRef = React.useRef<Map<string, string>>(new Map())
  const [exportingPdf, setExportingPdf] = React.useState(false)
  const [voidDialogTarget, setVoidDialogTarget] = React.useState<{
    sessionToken: number
    ref: PaymentBillRef
    displayNumber: string
    grossCents: number
    currencyCode: string
  } | null>(null)
  const [voidError, setVoidError] = React.useState<string | null>(null)
  const [inFlightOpByBill, setInFlightOpByBill] = React.useState<
    Record<string, 'contact' | 'resend' | 'void' | 'ocean'>
  >({})

  // Audit history pagination & expand/collapse
  const [loadingMoreAudit, setLoadingMoreAudit] = React.useState(false)
  const [expandedAuditIds, setExpandedAuditIds] = React.useState<Set<string>>(() => new Set())
  const [resolvedTargetOrder, setResolvedTargetOrder] = React.useState<{
    id: string
    order_no: string
    title?: string
  } | null>(null)

  // P1-1: Strict per-open-instance token & active target tracking
  const mountedRef = React.useRef(true)
  const sessionTokenRef = React.useRef(0)
  const getSeqRef = React.useRef(0)
  const activeTargetRef = React.useRef<PaymentBillRef | null>(null)
  const abortRef = React.useRef<AbortController | null>(null)
  const pdfExportSeqRef = React.useRef(0)
  const pdfExportRef = React.useRef<{
    controller: AbortController
    source: PaymentBillSource
  } | null>(null)
  const resendIdempRef = React.useRef<{ sig: string; key: string } | null>(null)
  const voidedBillsRef = React.useRef<Set<string>>(new Set())

  const isCurrentSession = React.useCallback((token: number, target: PaymentBillRef): boolean => {
    if (!mountedRef.current) return false
    return (
      token === sessionTokenRef.current &&
      activeTargetRef.current?.source === target.source &&
      activeTargetRef.current?.ref === target.ref
    )
  }, [])

  // P1-1: Distinguishes same-bill reopen (same source/ref) from cross-bill switch / close
  const isSameActiveTarget = React.useCallback((target: PaymentBillRef): boolean => {
    if (!mountedRef.current) return false
    return (
      activeTargetRef.current?.source === target.source &&
      activeTargetRef.current?.ref === target.ref
    )
  }, [])

  const setBillOp = React.useCallback(
    (key: string, op: 'contact' | 'resend' | 'void' | 'ocean' | null) => {
      if (!mountedRef.current) return
      setInFlightOpByBill(prev => {
        if (op === null) {
          if (!(key in prev)) return prev
          const next = { ...prev }
          delete next[key]
          return next
        }
        return { ...prev, [key]: op }
      })
    },
    []
  )

  const copyText = async (key: string, value: string, successLabel: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedKey(key)
      toast.success(successLabel)
      setTimeout(() => setCopiedKey(prev => (prev === key ? null : prev)), 1800)
    } catch {
      toast.error(t('复制失败', 'Copy failed'))
    }
  }

  const handleCopyShortUrl = async (targetDetail: PaymentBillDetail) => {
    const paymentUrl = targetDetail.payment_url?.trim()
    if (!paymentUrl || copyingShortUrl) return
    const cacheKey = `${targetDetail.source}:${targetDetail.ref}:${paymentUrl}`
    setCopyingShortUrl(true)
    try {
      let shortUrl = shortUrlCacheRef.current.get(cacheKey) ?? null
      if (!shortUrl) {
        const entityRef = formatBillNumber(targetDetail.source, targetDetail.display_number)
        const res = await adminApi.createShortLink(
          buildBillShortLinkPayload({
            targetUrl: paymentUrl,
            entityRef,
            title: targetDetail.title || entityRef,
          })
        )
        shortUrl = res.short_url
        shortUrlCacheRef.current.set(cacheKey, shortUrl)
      }
      await copyText(
        'payment_short_url',
        shortUrl,
        t(`已复制短链 ${shortUrl}`, `Copied short link ${shortUrl}`)
      )
    } catch (err) {
      const code = err instanceof AdminApiError ? err.code : undefined
      toast.error(
        formatShortLinkErrorMessage(
          code,
          err instanceof Error ? err.message : t('获取短链失败，请重试', 'Failed to copy short link'),
          locale
        )
      )
    } finally {
      if (mountedRef.current) setCopyingShortUrl(false)
    }
  }

  const loadDetail = React.useCallback(
    async (
      target: PaymentBillRef,
      opts?: {
        expectedToken?: number
        preserveOnError?: boolean
        preserveContactError?: boolean
        preserveStatusConflict?: boolean
      }
    ): Promise<{ ok: boolean; aborted?: boolean; error?: string; detail?: PaymentBillDetail }> => {
      const token = opts?.expectedToken ?? sessionTokenRef.current
      if (!isCurrentSession(token, target) || !isSourceAllowed(target.source)) {
        return { ok: false, aborted: true }
      }

      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      const getSeq = ++getSeqRef.current

      if (!opts?.preserveOnError) {
        setLoading(true)
        setDetail(null)
      }
      setRefreshing(true)
      setError(null)
      setRefreshError(null)
      if (!opts?.preserveContactError) {
        setContactError(null)
      }
      if (!opts?.preserveStatusConflict) {
        setStatusConflictNotice(null)
      }

      try {
        const res = await adminApi.getPaymentBillDetail(target.source, target.ref, {
          signal: controller.signal,
        })
        if (
          controller.signal.aborted ||
          getSeq !== getSeqRef.current ||
          !isCurrentSession(token, target) ||
          !isSourceAllowed(target.source) ||
          !isSourceAllowed(res.source)
        ) {
          return { ok: false, aborted: true }
        }
        if (res.source !== target.source || res.ref !== target.ref) {
          const mismatchMsg = t('账单详情目标不匹配，已忽略响应', 'Bill detail target mismatch')
          if (opts?.preserveOnError) {
            setRefreshError(mismatchMsg)
            setStaleAfterWrite(true)
          } else {
            setError(mismatchMsg)
          }
          return { ok: false, error: mismatchMsg }
        }

        // If this bill was just voided locally in this browser session and upstream returned stale non-canceled state, fail closed
        const key = billRefKey(target)
        const normalized: PaymentBillDetail =
          voidedBillsRef.current.has(key) && res.payment_status !== 'canceled'
            ? {
                ...res,
                payment_status: 'canceled',
                payment_url: null,
                capabilities: {
                  ...res.capabilities,
                  can_copy_payment_url: false,
                  can_edit_contact: false,
                  can_resend: false,
                  can_void: false,
                  can_manage_payment_limit: false,
                },
              }
            : res

        setDetail(normalized)
        setEditEmail(normalized.recipient_email ?? '')
        setEditNote(normalized.note ?? '')
        setExpandedAuditIds(new Set())
        setRefreshError(null)
        setStaleAfterWrite(false)
        resendIdempRef.current = null
        return { ok: true, detail: normalized }
      } catch (err) {
        if (
          controller.signal.aborted ||
          getSeq !== getSeqRef.current ||
          !isCurrentSession(token, target) ||
          !isSourceAllowed(target.source)
        ) {
          return { ok: false, aborted: true }
        }
        const msg = formatPaymentBillsError(err, locale, {
          zh: '加载账单详情失败，请稍后重试。',
          en: 'Failed to load bill details. Please try again.',
        })
        if (opts?.preserveOnError) {
          setRefreshError(msg)
          setStaleAfterWrite(true)
        } else {
          setError(msg)
        }
        return { ok: false, error: msg }
      } finally {
        if (getSeq === getSeqRef.current && isCurrentSession(token, target)) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [isCurrentSession, isSourceAllowed, locale, t]
  )

  const billSource = billRef?.source ?? null
  const billId = billRef?.ref ?? null

  // Strictly bump sessionToken on every open/close/target change so delayed writes from prior instances NEVER bleed in
  React.useEffect(() => {
    abortRef.current?.abort()
    abortRef.current = null
    const nextToken = ++sessionTokenRef.current
    setVoidDialogTarget(null)
    setVoidError(null)
    setContactError(null)
    setStatusConflictNotice(null)
    setRefreshError(null)
    setStaleAfterWrite(false)
    setLoadingMoreAudit(false)
    resendIdempRef.current = null

    if (open && billSource && billId && isSourceAllowed(billSource)) {
      const nextTarget: PaymentBillRef = { source: billSource, ref: billId }
      activeTargetRef.current = nextTarget
      void loadDetail(nextTarget, { expectedToken: nextToken })
    } else {
      activeTargetRef.current = null
      setDetail(null)
      setError(null)
      setLoading(false)
      setRefreshing(false)
    }
  }, [open, billSource, billId, isSourceAllowed, loadDetail])

  // P1-1 + P1 (R2): Immediately abort in-flight detail AND in-flight PDF export when server narrows allowedSources
  React.useEffect(() => {
    if (pdfExportRef.current && !isSourceAllowed(pdfExportRef.current.source)) {
      pdfExportRef.current.controller.abort()
      pdfExportRef.current = null
      pdfExportSeqRef.current += 1
      setExportingPdf(false)
    }
    if (!billSource || isSourceAllowed(billSource)) return
    abortRef.current?.abort()
    abortRef.current = null
    sessionTokenRef.current += 1
    activeTargetRef.current = null
    setDetail(null)
    setError(null)
    setLoading(false)
    setRefreshing(false)
  }, [billSource, allowedSourcesKey, isSourceAllowed])

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
      pdfExportRef.current?.controller.abort()
      pdfExportRef.current = null
      pdfExportSeqRef.current += 1
      sessionTokenRef.current += 1
      activeTargetRef.current = null
    }
  }, [])

  // P1-1: Always verify rendered detail strictly matches the active billRef AND current allowedSources!
  const matchedDetail =
    detail &&
    billRef &&
    detail.source === billRef.source &&
    detail.ref === billRef.ref &&
    (!allowedSources || allowedSources.includes(detail.source))
      ? detail
      : null

  const currentKey = billRef ? billRefKey(billRef) : null
  const currentOp = currentKey ? inFlightOpByBill[currentKey] ?? null : null
  const anyWriteInFlight = currentOp !== null
  const savingContact = currentOp === 'contact'
  const resending = currentOp === 'resend'
  const voiding = currentOp === 'void'
  const togglingOcean = currentOp === 'ocean'

  const isPathA = matchedDetail?.source === 'medusa_invoice'
  const isPathB = matchedDetail?.source === 'woo_legacy'
  const isPathC = matchedDetail?.source === 'self_serve_deposit'
  const isPathD = matchedDetail?.source === 'standard_checkout'
  const actionsLockedByStale = staleAfterWrite

  const targetOrderId = matchedDetail?.target_order_id ?? null
  const linkedTargetOrder = React.useMemo(() => {
    if (!targetOrderId || !matchedDetail?.payment_links) return null
    const match = matchedDetail.payment_links.find(
      link => link.order_id === targetOrderId && Boolean(link.order_no)
    )
    return match ? { id: targetOrderId, order_no: match.order_no! } : null
  }, [targetOrderId, matchedDetail?.payment_links])

  React.useEffect(() => {
    if (!targetOrderId) {
      setResolvedTargetOrder(null)
      return
    }
    if (linkedTargetOrder) {
      setResolvedTargetOrder(linkedTargetOrder)
      return
    }
    if (!permissions.canAccessUnifiedOrders) {
      setResolvedTargetOrder(null)
      return
    }
    const controller = new AbortController()
    void unifiedOrdersApi
      .getDetail(targetOrderId, controller.signal)
      .then(res => {
        if (!controller.signal.aborted && res?.order?.order_no) {
          setResolvedTargetOrder({
            id: res.order.id,
            order_no: res.order.order_no,
            title: res.order.title,
          })
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setResolvedTargetOrder(null)
        }
      })
    return () => controller.abort()
  }, [targetOrderId, linkedTargetOrder, permissions.canAccessUnifiedOrders])

  const handleExportPdf = async () => {
    if (
      !matchedDetail ||
      exportingPdf ||
      !isBillPdfExportable(matchedDetail) ||
      !isSourceAllowed(matchedDetail.source)
    ) {
      return
    }
    pdfExportRef.current?.controller.abort()
    const controller = new AbortController()
    const seq = ++pdfExportSeqRef.current
    const exportSource = matchedDetail.source
    const exportRef = matchedDetail.ref
    pdfExportRef.current = { controller, source: exportSource }
    setExportingPdf(true)
    try {
      const blob = await adminApi.exportPaymentBillsPdf(
        [{ source: exportSource, ref: exportRef }],
        controller.signal
      )
      // P1 (R2): Re-verify mount, non-aborted state, and live allowedSources before triggering download/toast
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        seq !== pdfExportSeqRef.current ||
        !isSourceAllowed(exportSource)
      ) {
        return
      }
      triggerPdfDownload(blob, '365d4u-payment-bills.pdf')
      toast.success(t('PDF 已导出', 'PDF exported'))
    } catch (err) {
      if (
        !mountedRef.current ||
        controller.signal.aborted ||
        seq !== pdfExportSeqRef.current ||
        !isSourceAllowed(exportSource)
      ) {
        return
      }
      toast.error(formatPaymentBillPdfError(err, locale))
    } finally {
      if (mountedRef.current && seq === pdfExportSeqRef.current) {
        pdfExportRef.current = null
        setExportingPdf(false)
      }
    }
  }

  // P1-2: Unified immediate capability revocation + reload for status-change 409 across ALL 4 write entries
  const revokeActiveBillCapabilities = React.useCallback(
    (target: PaymentBillRef, nextStatus?: PaymentBillDetail['payment_status']) => {
      setDetail(prev =>
        prev && prev.source === target.source && prev.ref === target.ref
          ? {
              ...prev,
              ...(nextStatus ? { payment_status: nextStatus } : {}),
              payment_url: null,
              capabilities: {
                ...prev.capabilities,
                can_copy_payment_url: false,
                can_edit_contact: false,
                can_resend: false,
                can_void: false,
                can_manage_payment_limit: false,
              },
            }
          : prev
      )
    },
    []
  )

  const handleStatusConflict409 = React.useCallback(
    async (err: unknown, opTarget: PaymentBillRef, treatAny409AsStatusChange: boolean): Promise<boolean> => {
      if (!(err instanceof AdminApiError) || err.status !== 409) return false
      const isStatusChange =
        isInvoiceStatusChangeConflict(err.code) || treatAny409AsStatusChange
      if (!isStatusChange) return false

      const conflictMsg =
        invoiceContactConflictMessage(err, locale) ||
        t('账单状态已变更，操作未执行，正在刷新最新状态。', 'Bill status changed. Refreshing latest details.')

      onMutated()
      if (!isSameActiveTarget(opTarget)) return true

      // Immediately revoke copy/open/write actions BEFORE awaiting follow-up GET (even if slow or 503!)
      setVoidDialogTarget(null)
      setVoidError(null)
      setStaleAfterWrite(true)
      setStatusConflictNotice(conflictMsg)
      revokeActiveBillCapabilities(opTarget)
      toast.warning(conflictMsg)

      const activeToken = sessionTokenRef.current
      await loadDetail(opTarget, {
        expectedToken: activeToken,
        preserveOnError: true,
        preserveStatusConflict: true,
      })
      return true
    },
    [isSameActiveTarget, loadDetail, locale, onMutated, revokeActiveBillCapabilities, t]
  )

  const handleSaveContact = async (e: React.FormEvent) => {
    e.preventDefault()
    if (
      !matchedDetail ||
      matchedDetail.source !== 'medusa_invoice' ||
      !matchedDetail.capabilities.can_edit_contact ||
      actionsLockedByStale ||
      anyWriteInFlight
    ) {
      return
    }
    const opToken = sessionTokenRef.current
    const opTarget: PaymentBillRef = { source: matchedDetail.source, ref: matchedDetail.ref }
    const key = billRefKey(opTarget)
    const version = Number(matchedDetail.contact_version ?? 0)

    setBillOp(key, 'contact')
    setContactError(null)
    setStatusConflictNotice(null)

    try {
      await adminApi.updateManualInvoiceContact(opTarget.ref, {
        email: editEmail.trim(),
        note: editNote.trim(),
        contact_version: version,
      })
      onMutated()
      // P1-1: Ignore if closed or switched to another bill, but synchronize if same bill was reopened!
      if (!isSameActiveTarget(opTarget)) return
      const activeToken = sessionTokenRef.current
      if (activeToken === opToken) {
        toast.success(t('收件邮箱与备注已更新', 'Email and note updated'))
      }
      await loadDetail(opTarget, { expectedToken: activeToken, preserveOnError: true })
    } catch (err) {
      // P1-2: Status-change 409 (INVOICE_PAID / ON_HOLD / REFUNDED / CANCELED)
      if (await handleStatusConflict409(err, opTarget, false)) return

      const conflictMsg = invoiceContactConflictMessage(err, locale)
      if (conflictMsg) {
        onMutated()
        if (!isSameActiveTarget(opTarget)) return
        const activeToken = sessionTokenRef.current
        setContactError(conflictMsg)
        toast.warning(conflictMsg)
        await loadDetail(opTarget, {
          expectedToken: activeToken,
          preserveOnError: true,
          preserveContactError: true,
        })
      } else if (isCurrentSession(opToken, opTarget)) {
        setContactError(
          formatPaymentBillsError(err, locale, {
            zh: '保存邮箱与备注失败，请稍后重试。',
            en: 'Failed to update email and note. Please try again.',
          })
        )
      }
    } finally {
      setBillOp(key, null)
    }
  }

  const handleResend = async () => {
    if (
      !matchedDetail ||
      matchedDetail.source !== 'medusa_invoice' ||
      !matchedDetail.capabilities.can_resend ||
      actionsLockedByStale ||
      anyWriteInFlight
    ) {
      return
    }
    const recipient = (matchedDetail.recipient_email || '').trim()
    if (!recipient || editEmail.trim() !== recipient) return

    const opToken = sessionTokenRef.current
    const opTarget: PaymentBillRef = { source: matchedDetail.source, ref: matchedDetail.ref }
    const key = billRefKey(opTarget)
    const sig = `${opTarget.ref}:${recipient}:${matchedDetail.contact_version ?? 0}`
    let idempotencyKey: string
    if (resendIdempRef.current && resendIdempRef.current.sig === sig) {
      idempotencyKey = resendIdempRef.current.key
    } else {
      idempotencyKey = generateLowercaseUuid()
      resendIdempRef.current = { sig, key: idempotencyKey }
    }

    setBillOp(key, 'resend')
    try {
      await adminApi.resendManualInvoiceEmail(opTarget.ref, idempotencyKey)
      onMutated()
      if (!isSameActiveTarget(opTarget)) return
      const activeToken = sessionTokenRef.current
      resendIdempRef.current = null
      if (activeToken === opToken) {
        toast.success(t(`已重发邮件至 ${recipient}`, `Email resent to ${recipient}`))
      }
      await loadDetail(opTarget, { expectedToken: activeToken, preserveOnError: true })
    } catch (err) {
      // P1-2: Resend status-change 409 immediately revokes copy/writes & refreshes!
      if (await handleStatusConflict409(err, opTarget, true)) return
      if (isCurrentSession(opToken, opTarget)) {
        toast.error(
          formatPaymentBillsError(err, locale, {
            zh: '重发邮件失败，请稍后重试。',
            en: 'Failed to resend email. Please try again.',
          })
        )
      }
    } finally {
      setBillOp(key, null)
    }
  }

  const handleOpenVoidDialog = () => {
    if (
      !matchedDetail ||
      matchedDetail.source !== 'medusa_invoice' ||
      !matchedDetail.capabilities.can_void ||
      actionsLockedByStale ||
      anyWriteInFlight
    ) {
      return
    }
    setVoidError(null)
    setVoidDialogTarget({
      sessionToken: sessionTokenRef.current,
      ref: { source: matchedDetail.source, ref: matchedDetail.ref },
      displayNumber: formatBillNumber(matchedDetail.source, matchedDetail.display_number),
      grossCents: matchedDetail.gross_cents,
      currencyCode: matchedDetail.currency_code,
    })
  }

  const handleConfirmVoid = async () => {
    if (!voidDialogTarget) return
    const { sessionToken: opToken, ref: opTarget, displayNumber } = voidDialogTarget
    if (!isCurrentSession(opToken, opTarget)) {
      setVoidDialogTarget(null)
      return
    }
    const key = billRefKey(opTarget)
    if (inFlightOpByBill[key]) return

    setBillOp(key, 'void')
    setVoidError(null)
    try {
      await adminApi.voidManualInvoice(opTarget.ref)
      voidedBillsRef.current.add(key)
      onMutated()
      // P1-1: Cross-bill / closed drawer untouched; same-bill reopen immediately revoked & reloaded!
      if (!isSameActiveTarget(opTarget)) return

      const activeToken = sessionTokenRef.current
      // P1-2: Immediately strip payment_url and revoke ALL write capabilities before awaiting follow-up GET!
      revokeActiveBillCapabilities(opTarget, 'canceled')
      setVoidDialogTarget(null)
      toast.success(t(`账单 ${displayNumber} 已作废`, `Bill ${displayNumber} voided`))
      await loadDetail(opTarget, { expectedToken: activeToken, preserveOnError: true })
    } catch (err) {
      // P1-2: Void status-change 409 closes dialog, immediately revokes copy/writes, & refreshes!
      if (await handleStatusConflict409(err, opTarget, true)) return
      if (isCurrentSession(opToken, opTarget)) {
        setVoidError(
          formatPaymentBillsError(err, locale, {
            zh: '作废账单失败，请稍后重试。',
            en: 'Failed to void bill. Please try again.',
          })
        )
      }
    } finally {
      setBillOp(key, null)
    }
  }

  const handleToggleOceanLimit = async (checked: boolean) => {
    if (
      !matchedDetail ||
      matchedDetail.source !== 'medusa_invoice' ||
      !matchedDetail.capabilities.can_manage_payment_limit ||
      actionsLockedByStale ||
      anyWriteInFlight
    ) {
      return
    }
    const opToken = sessionTokenRef.current
    const opTarget: PaymentBillRef = { source: matchedDetail.source, ref: matchedDetail.ref }
    const key = billRefKey(opTarget)

    setBillOp(key, 'ocean')
    try {
      await adminApi.updateManualInvoicePaymentPolicy(opTarget.ref, checked)
      onMutated()
      // P1-1: Cross-bill / closed drawer untouched; same-bill reopen immediately synced & reloaded!
      if (!isSameActiveTarget(opTarget)) return

      const activeToken = sessionTokenRef.current
      setDetail(prev =>
        prev && prev.source === opTarget.source && prev.ref === opTarget.ref
          ? { ...prev, no_ocean_limit: checked }
          : prev
      )
      if (activeToken === opToken) {
        toast.success(
          checked
            ? t('已豁免本单 Oceanpayment 限额', 'Oceanpayment limit exempted')
            : t('已恢复本单 Oceanpayment 限额', 'Oceanpayment limit restored')
        )
      }
      await loadDetail(opTarget, { expectedToken: activeToken, preserveOnError: true })
    } catch (err) {
      // P1-2: Ocean limit status-change 409 immediately revokes copy/writes & refreshes!
      if (await handleStatusConflict409(err, opTarget, true)) return
      if (isCurrentSession(opToken, opTarget)) {
        toast.error(
          formatPaymentBillsError(err, locale, {
            zh: '更新支付限额设置失败，请稍后重试。',
            en: 'Failed to update payment limit setting. Please try again.',
          })
        )
      }
    } finally {
      setBillOp(key, null)
    }
  }

  const handleLoadEarlierAudit = async () => {
    if (
      !matchedDetail ||
      matchedDetail.source !== 'medusa_invoice' ||
      !matchedDetail.audit_next_cursor ||
      loadingMoreAudit
    ) {
      return
    }
    const opToken = sessionTokenRef.current
    const opTarget: PaymentBillRef = { source: matchedDetail.source, ref: matchedDetail.ref }
    const cursor = matchedDetail.audit_next_cursor
    setLoadingMoreAudit(true)
    try {
      const older = await adminApi.getPaymentBillDetail('medusa_invoice', opTarget.ref, {
        audit_before: cursor,
      })
      if (!isCurrentSession(opToken, opTarget)) return
      setDetail(prev => {
        if (!prev || prev.source !== 'medusa_invoice' || prev.ref !== opTarget.ref) return prev
        const existingIds = new Set(prev.audit_history.map(e => e.id))
        const appended = (older.audit_history || []).filter(e => !existingIds.has(e.id))
        return {
          ...prev,
          audit_history: [...prev.audit_history, ...appended],
          audit_next_cursor: older.audit_next_cursor,
        }
      })
    } catch (err) {
      if (!isCurrentSession(opToken, opTarget)) return
      toast.error(
        formatPaymentBillsError(err, locale, {
          zh: '加载更早活动记录失败，请稍后重试。',
          en: 'Failed to load earlier activity. Please try again.',
        })
      )
    } finally {
      if (mountedRef.current) setLoadingMoreAudit(false)
    }
  }

  const capturesByPayment = React.useMemo(() => {
    const map = new Map<string, PaymentBillDetail['captures']>()
    for (const c of matchedDetail?.captures || []) {
      const list = map.get(c.payment_id) || []
      list.push(c)
      map.set(c.payment_id, list)
    }
    return map
  }, [matchedDetail?.captures])

  const refundsByPayment = React.useMemo(() => {
    const map = new Map<string, PaymentBillDetail['refunds']>()
    for (const r of matchedDetail?.refunds || []) {
      const list = map.get(r.payment_id) || []
      list.push(r)
      map.set(r.payment_id, list)
    }
    return map
  }, [matchedDetail?.refunds])

  const paymentIdsSet = React.useMemo(
    () => new Set((matchedDetail?.payments || []).map(p => p.id)),
    [matchedDetail?.payments]
  )

  const unlinkedRefunds = React.useMemo(
    () => (matchedDetail?.refunds || []).filter(r => !paymentIdsSet.has(r.payment_id)),
    [matchedDetail?.refunds, paymentIdsSet]
  )

  const renderAttemptCard = (item: PaymentBillAttempt, isAttempt: boolean) => {
    const caps = isAttempt ? [] : capturesByPayment.get(item.id) || []
    const refs = isAttempt ? [] : refundsByPayment.get(item.id) || []
    return (
      <div
        key={item.id}
        className="rounded-lg border border-[#E5E2DC] dark:border-border bg-background p-3.5 space-y-2.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-foreground">
              {translateBillGateway(item.provider_id, locale)}
            </span>
            {item.status && (
              <Badge variant="outline" className="text-[10px]">
                {item.status}
              </Badge>
            )}
          </div>
          <span className="text-xs font-semibold tabular-nums text-foreground">
            {formatMoney(item.amount_cents, item.currency_code)}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
          {(item.gateway_order_no || item.intent_no) && (
            <div className="flex items-center gap-1 min-w-0">
              <span className="shrink-0">{t('支付方单号', 'Gateway Order #')}:</span>
              <span className="font-mono text-foreground truncate">
                {item.gateway_order_no || item.intent_no}
              </span>
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground shrink-0 cursor-pointer"
                onClick={() =>
                  void copyText(
                    `gw-${item.id}`,
                    (item.gateway_order_no || item.intent_no)!,
                    t('支付方单号已复制', 'Gateway order # copied')
                  )
                }
                aria-label={t('复制支付方单号', 'Copy gateway order #')}
              >
                {copiedKey === `gw-${item.id}` ? (
                  <Check className="h-3 w-3 text-emerald-600" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
              </button>
            </div>
          )}
          {item.transaction_id && (
            <div className="flex items-center gap-1 min-w-0">
              <span className="shrink-0">{t('流水号', 'Tx ID')}:</span>
              <span className="font-mono text-foreground truncate">{item.transaction_id}</span>
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground shrink-0 cursor-pointer"
                onClick={() =>
                  void copyText(`tx-${item.id}`, item.transaction_id!, t('流水号已复制', 'Tx ID copied'))
                }
                aria-label={t('复制流水号', 'Copy transaction ID')}
              >
                {copiedKey === `tx-${item.id}` ? (
                  <Check className="h-3 w-3 text-emerald-600" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
              </button>
            </div>
          )}
          {item.paypal_order_id && (
            <div className="flex items-center gap-1 min-w-0">
              <span className="shrink-0">PayPal Order:</span>
              <span className="font-mono text-foreground truncate">{item.paypal_order_id}</span>
            </div>
          )}
          {item.payment_session_id && (
            <div className="truncate">
              <span>{t('会话', 'Session')}: </span>
              <span className="font-mono">{truncateId(item.payment_session_id)}</span>
            </div>
          )}
          {item.captured_at && (
            <div className="tabular-nums">
              {t('入账', 'Captured')}: {formatShanghaiDateTime(item.captured_at, locale, { withSeconds: true })}
            </div>
          )}
          {item.created_at && (
            <div className="tabular-nums">
              {t('创建', 'Created')}: {formatShanghaiDateTime(item.created_at, locale, { withSeconds: true })}
            </div>
          )}
        </div>

        {caps.length > 0 && (
          <div className="space-y-1 pt-1 border-t border-[#E5E2DC] dark:border-border">
            <div className="text-[11px] font-medium text-foreground">
              {t(`入账记录 (${caps.length})`, `Captures (${caps.length})`)}
            </div>
            {caps.map(c => (
              <div
                key={c.id}
                className="flex items-center justify-between text-[11px] text-muted-foreground tabular-nums"
              >
                <span className="font-mono truncate">{c.id}</span>
                <div className="flex items-center gap-3 shrink-0">
                  <span>{formatShanghaiDateTime(c.created_at, locale)}</span>
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                    {formatMoney(c.amount_cents, item.currency_code)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}

        {refs.length > 0 && (
          <div className="space-y-1 pt-1 border-t border-[#E5E2DC] dark:border-border">
            <div className="text-[11px] font-medium text-foreground">
              {t(`退款记录 (${refs.length})`, `Refunds (${refs.length})`)}
            </div>
            {refs.map(r => (
              <div
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <Badge variant={r.status === 'manual' ? 'secondary' : 'outline'} className="text-[10px]">
                    {r.status === 'manual' ? t('人工登记退款', 'Manual Refund') : r.status}
                  </Badge>
                  {r.provider_refund_id && (
                    <span className="font-mono truncate">{r.provider_refund_id}</span>
                  )}
                  {r.note && <span className="truncate">· {r.note}</span>}
                </div>
                <div className="flex items-center gap-3 shrink-0">
                  <span>{formatShanghaiDateTime(r.created_at, locale)}</span>
                  <span className="font-semibold text-red-600 dark:text-red-400">
                    -{formatMoney(r.amount_cents, item.currency_code)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}

        {item.receipt && <OceanReceiptBlock receipt={item.receipt} t={t} />}
      </div>
    )
  }

  const savedRecipientEmail = (matchedDetail?.recipient_email || '').trim()
  const hasUnsavedEmailChange = editEmail.trim() !== savedRecipientEmail

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          className="w-full sm:max-w-2xl p-0 flex flex-col bg-card border-l border-[#E5E2DC] dark:border-border"
          data-testid="payment-bill-detail-sheet"
        >
          <SheetHeader className="px-6 py-4 border-b border-[#E5E2DC] dark:border-border">
            <div className="flex items-center justify-between gap-3 pr-6">
              <div className="min-w-0 flex items-center gap-2 flex-wrap">
                <SheetTitle className="text-base font-semibold text-foreground tabular-nums">
                  {matchedDetail
                    ? formatBillNumber(matchedDetail.source, matchedDetail.display_number)
                    : t('账单详情', 'Bill Detail')}
                </SheetTitle>
                {matchedDetail && isPathC ? (
                  <Badge
                    variant="outline"
                    className="text-[11px] border-[#0B0B0B]/20 bg-[#F7F6F3] text-[#0B0B0B] dark:border-border dark:bg-muted dark:text-foreground"
                    data-testid="detail-self-serve-badge"
                  >
                    {translateBillSource('self_serve_deposit', locale)}
                  </Badge>
                ) : matchedDetail && isPathD ? (
                  <Badge
                    variant="outline"
                    className="text-[11px] border-[#0B0B0B]/25 bg-[#F7F6F3] text-[#0B0B0B] dark:border-border dark:bg-muted dark:text-foreground"
                    data-testid="detail-standard-checkout-badge"
                  >
                    {translateBillSource('standard_checkout', locale)}
                  </Badge>
                ) : matchedDetail ? (
                  <Badge variant="muted" className="text-[11px]">
                    {translateBillOrigin(matchedDetail.origin, locale)}
                  </Badge>
                ) : null}
                {(isPathC || isPathD) && (
                  <Badge
                    variant="muted"
                    className="text-[11px]"
                    data-testid={isPathD ? 'detail-standard-checkout-readonly-badge' : 'detail-self-serve-readonly-badge'}
                  >
                    {t('只读详情', 'Read-Only')}
                  </Badge>
                )}
                {isPathB && (
                  <Badge
                    variant="outline"
                    className="text-[11px] border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                    data-testid="detail-woo-readonly-badge"
                  >
                    {t('Woo 账单（只读）', 'Woo Bill (Read-Only)')}
                  </Badge>
                )}
              </div>
              {matchedDetail && billRef && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 px-2"
                  disabled={loading || refreshing || anyWriteInFlight}
                  onClick={() =>
                    void loadDetail(billRef, {
                      expectedToken: sessionTokenRef.current,
                      preserveOnError: true,
                      preserveStatusConflict: Boolean(statusConflictNotice),
                      preserveContactError: Boolean(contactError),
                    })
                  }
                  aria-label={t('刷新详情', 'Refresh detail')}
                  data-testid="detail-header-refresh-btn"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
            <SheetDescription className="sr-only">
              {t('支付账单详情抽屉', 'Payment bill detail drawer')}
            </SheetDescription>
          </SheetHeader>

          <ScrollArea className="flex-1">
            <div className="p-6 space-y-5">
              {loading && !matchedDetail ? (
                <div className="space-y-3" data-testid="detail-loading">
                  <Skeleton className="h-24 w-full rounded-xl" />
                  <Skeleton className="h-16 w-full rounded-xl" />
                  <Skeleton className="h-32 w-full rounded-xl" />
                </div>
              ) : (error || refreshError) && !matchedDetail ? (
                <div className="space-y-3">
                  {statusConflictNotice && (
                    <Alert variant="warning" data-testid="detail-status-conflict-notice">
                      <AlertTriangle className="h-4 w-4" />
                      <AlertTitle>{t('账单状态已变更', 'Bill Status Changed')}</AlertTitle>
                      <AlertDescription className="text-xs">{statusConflictNotice}</AlertDescription>
                    </Alert>
                  )}
                  <Alert variant="destructive" data-testid={refreshError ? 'detail-refresh-error' : 'detail-error'}>
                    <AlertTriangle className="h-4 w-4" />
                    <AlertTitle>{t('加载失败', 'Failed to Load')}</AlertTitle>
                    <AlertDescription className="flex items-center justify-between gap-2">
                      <span>{refreshError || error}</span>
                      {billRef && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="bg-background"
                          onClick={() =>
                            void loadDetail(billRef, {
                              expectedToken: sessionTokenRef.current,
                              preserveStatusConflict: Boolean(statusConflictNotice),
                              preserveContactError: Boolean(contactError),
                            })
                          }
                          data-testid="detail-reload-btn"
                        >
                          {t('重新加载', 'Reload')}
                        </Button>
                      )}
                    </AlertDescription>
                  </Alert>
                </div>
              ) : matchedDetail && isPathC ? (
                /* Path C: Self-Serve Deposit Structured Read-Only View */
                (() => {
                  const deposit = matchedDetail.self_serve_deposit
                  const paymentMethodLabel = getBillPaymentMethodLabel(matchedDetail, locale)
                  const gatewayOrderRef = getBillGatewayOrderRef(matchedDetail)
                  const txId = matchedDetail.transaction_id || matchedDetail.paypal_order_id
                  const notesText = displayOrUnfilled(
                    deposit?.customization_notes ?? matchedDetail.note,
                    locale
                  )
                  return (
                    <div className="space-y-4" data-testid="detail-self-serve-content">
                      {/* Top Summary Card */}
                      <div className="rounded-xl border border-[#E5E2DC] dark:border-border bg-[#F7F6F3] dark:bg-muted/30 p-4 space-y-4">
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1.5">
                            <div
                              className="text-sm font-semibold text-foreground tabular-nums"
                              data-testid="detail-self-serve-order-no"
                            >
                              {formatBillNumber(matchedDetail.source, matchedDetail.display_number)}
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <StatusDotPill
                                tone={billStatusTone(matchedDetail.payment_status)}
                                label={translateBillStatus(matchedDetail.payment_status, locale)}
                              />
                              <Badge
                                variant="outline"
                                className="text-[11px] border-[#0B0B0B]/20 bg-white text-[#0B0B0B] dark:border-border dark:bg-background dark:text-foreground"
                              >
                                {translateBillSource('self_serve_deposit', locale)}
                              </Badge>
                            </div>
                          </div>
                          <div className="text-right tabular-nums">
                            <div className="text-[11px] text-muted-foreground">
                              {t('实付定金', 'Deposit Paid')}
                            </div>
                            <div
                              className="text-2xl font-bold tracking-tight text-foreground"
                              data-testid="detail-self-serve-gross"
                            >
                              {formatMoney(matchedDetail.gross_cents, matchedDetail.currency_code)}
                            </div>
                          </div>
                        </div>

                        {/* Deposit Monetary Breakdown */}
                        <div className="grid grid-cols-3 gap-2.5 pt-3 border-t border-[#E5E2DC] dark:border-border text-xs tabular-nums">
                          <div>
                            <div className="text-[11px] text-muted-foreground">
                              {t('实付定金', 'Deposit Paid')}
                            </div>
                            <div className="font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
                              {formatMoney(matchedDetail.captured_cents, matchedDetail.currency_code)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-muted-foreground">
                              {t('已退金额', 'Refunded')}
                            </div>
                            <div
                              className={
                                matchedDetail.refunded_cents > 0
                                  ? 'font-semibold text-red-600 dark:text-red-400 mt-0.5'
                                  : 'font-semibold text-foreground mt-0.5'
                              }
                              data-testid="detail-self-serve-refunded"
                            >
                              {formatMoney(matchedDetail.refunded_cents, matchedDetail.currency_code)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-muted-foreground">
                              {t('净收金额', 'Net Received')}
                            </div>
                            <div
                              className="font-semibold text-foreground mt-0.5"
                              data-testid="detail-self-serve-net"
                            >
                              {formatMoney(matchedDetail.net_cents, matchedDetail.currency_code)}
                            </div>
                          </div>
                        </div>

                        {/* Payment Method, Paid Time & Transaction ID */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 pt-3 border-t border-[#E5E2DC] dark:border-border text-xs">
                          <div>
                            <span className="text-muted-foreground">{t('支付方式', 'Payment Method')}: </span>
                            <span
                              className="font-medium text-foreground"
                              data-testid="detail-self-serve-payment-method"
                            >
                              {paymentMethodLabel}
                            </span>
                          </div>
                          <div className="tabular-nums">
                            <span className="text-muted-foreground">{t('收款时间 (UTC+8)', 'Paid At (UTC+8)')}: </span>
                            <span className="font-medium text-foreground" data-testid="detail-paid-at">
                              {formatShanghaiDateTime(matchedDetail.paid_at, locale, { withSeconds: true })}
                            </span>
                          </div>
                          {gatewayOrderRef && (
                            <div className="sm:col-span-2 flex items-center gap-1.5 min-w-0" data-testid="detail-self-serve-gateway-order-no">
                              <span className="text-muted-foreground shrink-0">
                                {t('支付方单号', 'Gateway Order #')}:
                              </span>
                              <span className="font-mono font-medium text-foreground truncate">
                                {gatewayOrderRef}
                              </span>
                              <button
                                type="button"
                                className="text-muted-foreground hover:text-foreground shrink-0 cursor-pointer"
                                onClick={() =>
                                  void copyText(
                                    'self-serve-gw',
                                    gatewayOrderRef,
                                    t('支付方单号已复制', 'Gateway order # copied')
                                  )
                                }
                                aria-label={t('复制支付方单号', 'Copy gateway order #')}
                              >
                                {copiedKey === 'self-serve-gw' ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </div>
                          )}
                          {txId && (
                            <div className="sm:col-span-2 flex items-center gap-1.5 min-w-0">
                              <span className="text-muted-foreground shrink-0">
                                {t('交易流水号', 'Transaction ID')}:
                              </span>
                              <span className="font-mono text-foreground truncate">{txId}</span>
                              <button
                                type="button"
                                className="text-muted-foreground hover:text-foreground shrink-0 cursor-pointer"
                                onClick={() =>
                                  void copyText(
                                    'self-serve-tx',
                                    txId,
                                    t('流水号已复制', 'Transaction ID copied')
                                  )
                                }
                                aria-label={t('复制流水号', 'Copy transaction ID')}
                              >
                                {copiedKey === 'self-serve-tx' ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Reference Product Info Card */}
                      <div
                        className="rounded-xl border border-[#E5E2DC] dark:border-border bg-background p-4 space-y-3"
                        data-testid="detail-self-serve-reference-card"
                      >
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                          <Gem className="h-3.5 w-3.5 text-muted-foreground" />
                          <span>{t('参考款信息', 'Reference Design')}</span>
                        </div>
                        <div className="flex items-start gap-3.5">
                          <ReferenceThumbnail
                            url={deposit?.reference_product_thumbnail_url}
                            alt={displayOrUnfilled(deposit?.reference_product_title || matchedDetail.title, locale)}
                            emptyLabel={t('暂无参考图', 'No image')}
                          />
                          <div className="min-w-0 flex-1 space-y-2 text-xs">
                            <div>
                              <div className="text-[11px] text-muted-foreground">
                                {t('参考款标题', 'Reference Title')}
                              </div>
                              <div
                                className="font-semibold text-foreground break-words mt-0.5"
                                data-testid="detail-self-serve-ref-title"
                              >
                                {displayOrUnfilled(
                                  deposit?.reference_product_title || matchedDetail.title,
                                  locale
                                )}
                              </div>
                            </div>
                            <div>
                              <div className="text-[11px] text-muted-foreground">
                                {t('参考款货号（SKU）', 'Reference SKU')}
                              </div>
                              <div
                                className="font-mono text-foreground mt-0.5 break-all"
                                data-testid="detail-self-serve-ref-sku"
                              >
                                {displayOrUnfilled(deposit?.reference_product_sku, locale)}
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Customer & Customization Brief Card */}
                      <div
                        className="rounded-xl border border-[#E5E2DC] dark:border-border bg-background p-4 space-y-3.5"
                        data-testid="detail-self-serve-brief-card"
                      >
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                          <User className="h-3.5 w-3.5 text-muted-foreground" />
                          <span>{t('客户与定制需求', 'Customer & Customization Brief')}</span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                          <div>
                            <div className="text-[11px] text-muted-foreground">
                              {t('客户姓名', 'Customer Name')}
                            </div>
                            <div
                              className="font-medium text-foreground mt-0.5 break-words"
                              data-testid="detail-self-serve-customer-name"
                            >
                              {displayOrUnfilled(matchedDetail.customer_name, locale)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-muted-foreground">
                              {t('客户邮箱', 'Email')}
                            </div>
                            <div
                              className="font-medium text-foreground mt-0.5 break-all"
                              data-testid="detail-self-serve-customer-email"
                            >
                              {displayOrUnfilled(
                                deposit?.customer_email || matchedDetail.recipient_email,
                                locale
                              )}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-muted-foreground">
                              {t('联系电话', 'Phone')}
                            </div>
                            <div
                              className="font-medium text-foreground mt-0.5 break-words tabular-nums"
                              data-testid="detail-self-serve-customer-phone"
                            >
                              {displayOrUnfilled(deposit?.customer_phone, locale)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-muted-foreground">
                              {t('首选联系方式', 'Preferred Contact')}
                            </div>
                            <div
                              className="font-medium text-foreground mt-0.5 break-words"
                              data-testid="detail-self-serve-preferred-contact"
                            >
                              {displayOrUnfilled(deposit?.preferred_contact, locale)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-muted-foreground">
                              {t('材质偏好', 'Metal Preference')}
                            </div>
                            <div
                              className="font-medium text-foreground mt-0.5 break-words"
                              data-testid="detail-self-serve-metal-preference"
                            >
                              {displayOrUnfilled(deposit?.metal_preference, locale)}
                            </div>
                          </div>
                          <div>
                            <div className="text-[11px] text-muted-foreground">
                              {t('尺寸说明', 'Size Note')}
                            </div>
                            <div
                              className="font-medium text-foreground mt-0.5 break-words"
                              data-testid="detail-self-serve-size-note"
                            >
                              {displayOrUnfilled(deposit?.size_note, locale)}
                            </div>
                          </div>
                        </div>

                        <div className="pt-3 border-t border-[#E5E2DC] dark:border-border text-xs">
                          <div className="text-[11px] text-muted-foreground">
                            {t('客户定制备注', 'Customization Notes')}
                          </div>
                          <div
                            className="mt-1 rounded-lg border border-[#E5E2DC] dark:border-border bg-[#F7F6F3]/70 dark:bg-muted/30 p-3 whitespace-pre-wrap break-words text-foreground leading-relaxed"
                            data-testid="detail-self-serve-notes"
                          >
                            {notesText}
                          </div>
                        </div>
                      </div>

                      {/* Current Order Shipping Address (separate from payer-submitted contact) */}
                      <OrderShippingAddressCard
                        address={matchedDetail.shipping_address}
                        orderStatus={matchedDetail.order_status}
                        testId="detail-self-serve-shipping-address-card"
                      />

                      {/* Original Deposit Payer Contact (narrowed strictly by submitted_contact.source) */}
                      <SubmittedPaymentContactBlock
                        submittedContact={matchedDetail.submitted_contact}
                        variant="deposit_card"
                        testIdSuffix="self-serve-deposit"
                      />

                      {/* Linked Order Allocations (read-only for self_serve_deposit) */}
                      <PaymentBillClaimPanel
                        bill={matchedDetail}
                        disabled
                        onClaimed={onMutated}
                        onRefreshBill={() => {
                          if (billRef) {
                            void loadDetail(billRef, { expectedToken: sessionTokenRef.current })
                          }
                        }}
                      />
                    </div>
                  )
                })()
              ) : matchedDetail ? (
                <>
                  {/* P1-2: Post-write refresh failure alert (never swallowed when detail exists!) */}
                  {refreshError && (
                    <Alert variant="destructive" data-testid="detail-refresh-error">
                      <AlertTriangle className="h-4 w-4" />
                      <AlertTitle>
                        {t('刷新最新详情失败', 'Failed to Refresh Latest Details')}
                      </AlertTitle>
                      <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span>
                          {t(
                            `无法加载最新状态（${refreshError}）。为防止误操作，写操作与复制链接已暂停，请重新加载。`,
                            `Unable to load the latest status (${refreshError}). Actions are paused until reloaded.`
                          )}
                        </span>
                        {billRef && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="bg-background"
                            disabled={refreshing}
                            onClick={() =>
                              void loadDetail(billRef, {
                                expectedToken: sessionTokenRef.current,
                                preserveOnError: true,
                                preserveStatusConflict: Boolean(statusConflictNotice),
                                preserveContactError: Boolean(contactError),
                              })
                            }
                            data-testid="detail-reload-btn"
                          >
                            {t('重新加载', 'Reload')}
                          </Button>
                        )}
                      </AlertDescription>
                    </Alert>
                  )}

                  {/* P1-2: Persisted status-change 409 explanation even after edit form disappears */}
                  {statusConflictNotice && (
                    <Alert variant="warning" data-testid="detail-status-conflict-notice">
                      <AlertTriangle className="h-4 w-4" />
                      <AlertTitle>{t('账单状态已变更', 'Bill Status Changed')}</AlertTitle>
                      <AlertDescription className="text-xs">{statusConflictNotice}</AlertDescription>
                    </Alert>
                  )}

                  {/* Top Summary Card */}
                  <div className="rounded-xl border border-[#E5E2DC] dark:border-border bg-[#F7F6F3]/50 dark:bg-muted/20 p-4 space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="text-sm font-semibold text-foreground break-words">
                          {matchedDetail.title || formatBillNumber(matchedDetail.source, matchedDetail.display_number)}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <StatusDotPill
                            tone={billStatusTone(matchedDetail.payment_status)}
                            label={translateBillStatus(matchedDetail.payment_status, locale)}
                          />
                          {matchedDetail.risk_status === 'review' ? (
                            <StatusDotPill tone="amber" label={t('需复核', 'Review')} />
                          ) : (
                            <Badge variant="muted" className="text-[11px]">
                              {t('风险正常', 'Risk Clear')}
                            </Badge>
                          )}
                        </div>
                      </div>
                      <div className="text-right tabular-nums">
                        <div className="text-2xl font-bold tracking-tight text-foreground">
                          {formatMoney(matchedDetail.gross_cents, matchedDetail.currency_code)}
                        </div>
                        <div className="text-[11px] text-muted-foreground uppercase">
                          {matchedDetail.currency_code}
                        </div>
                      </div>
                    </div>

                    {/* 4 Monetary Totals */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-[#E5E2DC] dark:border-border text-xs tabular-nums">
                      <div>
                        <div className="text-[11px] text-muted-foreground">{t('毛额', 'Gross')}</div>
                        <div className="font-semibold text-foreground">
                          {formatMoney(matchedDetail.gross_cents, matchedDetail.currency_code)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-muted-foreground">{t('已收', 'Captured')}</div>
                        <div className="font-semibold text-emerald-700 dark:text-emerald-400">
                          {formatMoney(matchedDetail.captured_cents, matchedDetail.currency_code)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-muted-foreground">{t('已退', 'Refunded')}</div>
                        <div
                          className={
                            matchedDetail.refunded_cents > 0
                              ? 'font-semibold text-red-600 dark:text-red-400'
                              : 'font-semibold text-foreground'
                          }
                        >
                          {formatMoney(matchedDetail.refunded_cents, matchedDetail.currency_code)}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-muted-foreground">{t('净收', 'Net')}</div>
                        <div className="font-semibold text-foreground">
                          {formatMoney(matchedDetail.net_cents, matchedDetail.currency_code)}
                        </div>
                      </div>
                    </div>

                    {/* Timestamps & Identifiers */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 pt-2 border-t border-[#E5E2DC] dark:border-border text-xs">
                      <div className="tabular-nums">
                        <span className="text-muted-foreground">{t('实付时间 (UTC+8)', 'Paid At (UTC+8)')}: </span>
                        <span className="font-medium text-foreground" data-testid="detail-paid-at">
                          {formatShanghaiDateTime(matchedDetail.paid_at, locale, { withSeconds: true })}
                        </span>
                        <span className="ml-1.5 text-[10px] text-muted-foreground">
                          ({translateBillTimeBasis(matchedDetail.time_basis, locale)})
                        </span>
                      </div>
                      <div className="tabular-nums">
                        <span className="text-muted-foreground">{t('创建时间', 'Created')}: </span>
                        <span className="text-foreground">
                          {formatShanghaiDateTime(matchedDetail.created_at, locale)}
                        </span>
                      </div>
                      {(matchedDetail.creator_name || matchedDetail.created_by) && (
                        <div>
                          <span className="text-muted-foreground">{t('创建人', 'Created By')}: </span>
                          <span className="text-foreground">
                            {matchedDetail.creator_name || matchedDetail.created_by}
                          </span>
                        </div>
                      )}
                      {matchedDetail.customer_no && (
                        <div data-testid="detail-customer-no">
                          <span className="text-muted-foreground">{t('客户编号', 'Customer No')}: </span>
                          {permissions.canAccessCustomers ? (
                            <Link
                              href={`/customer-profiles?cus=${encodeURIComponent(matchedDetail.customer_no)}`}
                              className="font-mono font-semibold text-foreground hover:underline"
                            >
                              {matchedDetail.customer_no}
                            </Link>
                          ) : (
                            <span className="font-mono font-semibold text-foreground">
                              {matchedDetail.customer_no}
                            </span>
                          )}
                        </div>
                      )}
                      {matchedDetail.target_order_id && (
                        <div data-testid="detail-target-order">
                          <span className="text-muted-foreground">{t('指定目标订单', 'Target Order')}: </span>
                          {resolvedTargetOrder ? (
                            <Link
                              href={`/unified-orders?openId=${encodeURIComponent(resolvedTargetOrder.id)}`}
                              className="inline-flex items-center gap-1 font-mono font-semibold text-foreground hover:underline"
                              data-testid="detail-target-order-link"
                            >
                              {resolvedTargetOrder.order_no}
                              <ExternalLink className="h-3 w-3 text-muted-foreground" />
                            </Link>
                          ) : (
                            <span className="font-medium text-foreground">
                              {t('已指定目标产品订单', 'Target product order assigned')}
                            </span>
                          )}
                        </div>
                      )}
                      {getBillGatewayOrderRef(matchedDetail) && (
                        <div className="sm:col-span-2 flex items-center gap-1.5 min-w-0" data-testid="detail-gateway-order-no">
                          <span className="text-muted-foreground shrink-0">
                            {t('支付方单号', 'Gateway Order #')}:
                          </span>
                          <span className="font-mono font-medium text-foreground truncate">
                            {getBillGatewayOrderRef(matchedDetail)}
                          </span>
                          <button
                            type="button"
                            className="text-muted-foreground hover:text-foreground shrink-0 cursor-pointer"
                            onClick={() =>
                              void copyText(
                                'detail-gw',
                                getBillGatewayOrderRef(matchedDetail)!,
                                t('支付方单号已复制', 'Gateway order # copied')
                              )
                            }
                            aria-label={t('复制支付方单号', 'Copy gateway order #')}
                          >
                            {copiedKey === 'detail-gw' ? (
                              <Check className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      )}
                      {isPathD && (
                        <div>
                          <span className="text-muted-foreground">{t('支付方式', 'Payment Method')}: </span>
                          <span className="font-medium text-foreground">
                            {getBillPaymentMethodLabel(matchedDetail, locale)}
                          </span>
                        </div>
                      )}
                      {getBillGatewayOrderRef(matchedDetail) && (
                        <div className="sm:col-span-2 flex items-center gap-1.5 min-w-0" data-testid="detail-gateway-order-no">
                          <span className="text-muted-foreground shrink-0">
                            {t('支付方单号', 'Gateway Order #')}:
                          </span>
                          <span className="font-mono font-medium text-foreground truncate">
                            {getBillGatewayOrderRef(matchedDetail)}
                          </span>
                          <button
                            type="button"
                            className="text-muted-foreground hover:text-foreground shrink-0 cursor-pointer"
                            onClick={() =>
                              void copyText(
                                'detail-gw',
                                getBillGatewayOrderRef(matchedDetail)!,
                                t('支付方单号已复制', 'Gateway order # copied')
                              )
                            }
                            aria-label={t('复制支付方单号', 'Copy gateway order #')}
                          >
                            {copiedKey === 'detail-gw' ? (
                              <Check className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      )}
                      {isPathD && (matchedDetail.transaction_id || matchedDetail.paypal_order_id) && (
                        <div className="sm:col-span-2 flex items-center gap-1.5 min-w-0">
                          <span className="text-muted-foreground shrink-0">
                            {t('网关交易号', 'Transaction ID')}:
                          </span>
                          <span className="font-mono text-foreground truncate">
                            {matchedDetail.transaction_id || matchedDetail.paypal_order_id}
                          </span>
                          <button
                            type="button"
                            className="text-muted-foreground hover:text-foreground shrink-0 cursor-pointer"
                            onClick={() =>
                              void copyText(
                                'standard-checkout-tx',
                                (matchedDetail.transaction_id || matchedDetail.paypal_order_id)!,
                                t('交易号已复制', 'Transaction ID copied')
                              )
                            }
                            aria-label={t('复制交易号', 'Copy transaction ID')}
                          >
                            {copiedKey === 'standard-checkout-tx' ? (
                              <Check className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        </div>
                      )}
                      {matchedDetail.medusa_order_id && (
                        <div className="truncate">
                          <span className="text-muted-foreground">{t('关联订单号', 'Order ID')}: </span>
                          <span className="font-mono text-foreground">{matchedDetail.medusa_order_id}</span>
                        </div>
                      )}
                      {matchedDetail.woo_order_number && (
                        <div>
                          <span className="text-muted-foreground">{t('Woo 单号', 'Woo #')}: </span>
                          <span className="font-mono text-foreground">{matchedDetail.woo_order_number}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Risk / Legacy Review Alert */}
                  {(matchedDetail.risk_status === 'review' ||
                    matchedDetail.risk_reasons.length > 0 ||
                    matchedDetail.legacy_receipt_review) && (
                    <Alert variant="warning" data-testid="detail-risk-alert">
                      <ShieldAlert className="h-4 w-4" />
                      <AlertTitle>
                        {matchedDetail.legacy_receipt_review
                          ? t('Woo 账单需人工复核', 'Woo Bill Needs Review')
                          : t('风险复核提示', 'Risk Review Flagged')}
                      </AlertTitle>
                      <AlertDescription>
                        {matchedDetail.risk_reasons.length > 0 ? (
                          <ul className="list-disc pl-4 space-y-0.5 text-xs">
                            {matchedDetail.risk_reasons.map(reason => (
                              <li key={reason}>{translateBillRiskReason(reason, locale)}</li>
                            ))}
                          </ul>
                        ) : (
                          <span className="text-xs">
                            {t('该笔支付记录存在异常标记，请核对下方流水。', 'Check the transactions below.')}
                          </span>
                        )}
                      </AlertDescription>
                    </Alert>
                  )}

                  {/* Action Bar (strictly gated by source, capabilities, fresh state, and in-flight void lock) */}
                  <div className="flex flex-wrap items-center gap-2" data-testid="detail-action-bar">
                    {isPathA &&
                      !actionsLockedByStale &&
                      !voiding &&
                      matchedDetail.capabilities.can_copy_payment_url &&
                      matchedDetail.payment_url && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            className="bg-primary text-primary-foreground hover:bg-primary/90"
                            onClick={() =>
                              void copyText(
                                'payment_url',
                                matchedDetail.payment_url!,
                                t('支付链接已复制', 'Payment link copied')
                              )
                            }
                            data-testid="detail-copy-payment-url"
                          >
                            {copiedKey === 'payment_url' ? (
                              <Check className="h-3.5 w-3.5" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            <span>{t('复制支付链接', 'Copy Link')}</span>
                          </Button>
                          {permissions.canManageShortLinks && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={copyingShortUrl}
                              onClick={() => void handleCopyShortUrl(matchedDetail)}
                              data-testid="detail-copy-short-url"
                            >
                              {copyingShortUrl ? (
                                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                              ) : copiedKey === 'payment_short_url' ? (
                                <Check className="h-3.5 w-3.5 text-emerald-600" />
                              ) : (
                                <Link2 className="h-3.5 w-3.5" />
                              )}
                              <span>
                                {copyingShortUrl
                                  ? t('生成中...', 'Copying...')
                                  : copiedKey === 'payment_short_url'
                                    ? t('已复制短链', 'Short Link Copied')
                                    : t('复制短链', 'Copy Short Link')}
                              </span>
                            </Button>
                          )}
                          <Button type="button" size="sm" variant="outline" asChild>
                            <a href={matchedDetail.payment_url} target="_blank" rel="noreferrer">
                              <ExternalLink className="h-3.5 w-3.5" />
                              <span>{t('打开支付页', 'Open Page')}</span>
                            </a>
                          </Button>
                        </>
                      )}

                    {isBillPdfExportable(matchedDetail) && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={exportingPdf}
                        onClick={() => void handleExportPdf()}
                        data-testid="detail-export-pdf"
                      >
                        <FileDown className="h-3.5 w-3.5" />
                        <span>{exportingPdf ? t('导出中...', 'Exporting...') : t('导出 PDF', 'Export PDF')}</span>
                      </Button>
                    )}

                    {isPathA && !actionsLockedByStale && matchedDetail.capabilities.can_resend && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={anyWriteInFlight || !savedRecipientEmail || hasUnsavedEmailChange}
                        onClick={() => void handleResend()}
                        data-testid="detail-resend-email"
                      >
                        <Mail className="h-3.5 w-3.5" />
                        <span>{resending ? t('发送中...', 'Sending...') : t('重发邮件', 'Resend Email')}</span>
                      </Button>
                    )}

                    {isPathA && !actionsLockedByStale && matchedDetail.capabilities.can_void && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={anyWriteInFlight}
                        className="border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800 dark:border-red-800/70 dark:text-red-300 dark:hover:bg-red-950/60 dark:hover:text-red-200"
                        onClick={handleOpenVoidDialog}
                        data-testid="detail-void-btn"
                      >
                        <Ban className="h-3.5 w-3.5" />
                        <span>{t('作废账单', 'Void Bill')}</span>
                      </Button>
                    )}
                  </div>

                  {/* Linked Orders & Claim Allocation Panel (read-only for standard_checkout or when custom mutations disabled) */}
                  <PaymentBillClaimPanel
                    bill={matchedDetail}
                    disabled={
                      isPathD ||
                      actionsLockedByStale ||
                      anyWriteInFlight ||
                      !customOrderMutationsEnabled
                    }
                    onClaimed={() => {
                      if (billRef) {
                        void loadDetail(billRef, { expectedToken: sessionTokenRef.current })
                      }
                      onMutated()
                    }}
                    onRefreshBill={() => {
                      if (billRef) {
                        void loadDetail(billRef, { expectedToken: sessionTokenRef.current })
                      }
                    }}
                  />

                  {/* Single-Bill Oceanpayment Limit Switch (Path A + capability + fresh state) */}
                  {isPathA && !actionsLockedByStale && matchedDetail.capabilities.can_manage_payment_limit && (
                    <div
                      className="flex items-center justify-between gap-3 rounded-lg border border-[#E5E2DC] dark:border-border bg-background px-4 py-3"
                      data-testid="detail-ocean-limit-row"
                    >
                      <div className="space-y-0.5">
                        <div className="text-xs font-medium text-foreground">
                          {t('单笔 Oceanpayment 限额豁免', 'Oceanpayment Limit Exemption')}
                        </div>
                        <div className="text-[11px] text-muted-foreground">
                          {matchedDetail.no_ocean_limit
                            ? t('当前已豁免，允许大额银行卡支付', 'Exempted: allows Oceanpayment above threshold')
                            : t('按店铺默认限额校验', 'Standard threshold enforced')}
                        </div>
                      </div>
                      <Switch
                        checked={matchedDetail.no_ocean_limit === true}
                        disabled={anyWriteInFlight || togglingOcean}
                        onCheckedChange={checked => void handleToggleOceanLimit(checked)}
                        aria-label={t('单笔 Oceanpayment 限额豁免', 'Oceanpayment Limit Exemption')}
                        data-testid="detail-ocean-limit-switch"
                      />
                    </div>
                  )}

                  {/* Line Items */}
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-foreground">
                      {t('商品明细', 'Line Items')}
                    </div>
                    <div className="rounded-lg border border-[#E5E2DC] dark:border-border overflow-hidden">
                      {matchedDetail.items.length === 0 ? (
                        <div className="p-3 text-xs text-muted-foreground">—</div>
                      ) : (
                        <div className="divide-y divide-[#E5E2DC] dark:divide-border">
                          {matchedDetail.items.map((item, idx) => (
                            <div
                              key={`${item.title}-${idx}`}
                              className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs bg-background"
                            >
                              <div className="min-w-0">
                                <div className="font-medium text-foreground break-words">
                                  {item.title}
                                </div>
                                <div className="text-[11px] text-muted-foreground tabular-nums">
                                  {item.quantity} ×{' '}
                                  {formatBillMoneyOrDash(item.unit_price_cents, matchedDetail.currency_code)}
                                </div>
                              </div>
                              <div className="font-semibold text-foreground tabular-nums shrink-0">
                                {formatBillMoneyOrDash(item.total_cents, matchedDetail.currency_code)}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Contact & Note */}
                  <div className="rounded-lg border border-[#E5E2DC] dark:border-border bg-background p-4 space-y-3">
                    <div className="text-xs font-semibold text-foreground">
                      {t('收件人 / 核实付款邮箱与备注', 'Contact & Note')}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div>
                        <div className="text-[11px] text-muted-foreground">
                          {isPathB ? t('下单邮箱', 'Order Email') : t('收件邮箱', 'Recipient Email')}
                        </div>
                        <div className="font-medium text-foreground break-all mt-0.5">
                          {matchedDetail.recipient_email || '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-muted-foreground">
                          {t('核实付款邮箱', 'Verified Payer Email')}
                        </div>
                        <div className="font-medium text-foreground break-all mt-0.5">
                          {matchedDetail.payer_email || '—'}
                        </div>
                      </div>
                    </div>

                    {isPathA && !actionsLockedByStale && matchedDetail.capabilities.can_edit_contact ? (
                      <form
                        onSubmit={handleSaveContact}
                        className="space-y-3 pt-2 border-t border-[#E5E2DC] dark:border-border"
                      >
                        {contactError && (
                          <Alert variant="warning" data-testid="detail-contact-error">
                            <AlertDescription className="text-xs">{contactError}</AlertDescription>
                          </Alert>
                        )}
                        <div className="space-y-1">
                          <Label htmlFor="detail-edit-email" className="text-xs">
                            {t('更新收件邮箱', 'Recipient Email')}
                          </Label>
                          <Input
                            id="detail-edit-email"
                            type="email"
                            maxLength={254}
                            value={editEmail}
                            onChange={e => setEditEmail(e.target.value)}
                            placeholder="customer@example.com"
                            disabled={anyWriteInFlight}
                            className="h-9 text-xs"
                            data-testid="detail-edit-email"
                          />
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="detail-edit-note" className="text-xs">
                            {t('客户可见备注', 'Customer Note')}
                          </Label>
                          <Textarea
                            id="detail-edit-note"
                            rows={2}
                            maxLength={MAX_MANUAL_INVOICE_NOTE_LENGTH}
                            value={editNote}
                            onChange={e => setEditNote(e.target.value)}
                            disabled={anyWriteInFlight}
                            className="text-xs"
                            data-testid="detail-edit-note"
                          />
                        </div>
                        <div className="flex items-center justify-end">
                          <Button
                            type="submit"
                            size="sm"
                            disabled={anyWriteInFlight}
                            data-testid="detail-save-contact"
                          >
                            {savingContact ? t('保存中...', 'Saving...') : t('保存邮箱与备注', 'Save Contact')}
                          </Button>
                        </div>
                      </form>
                    ) : (
                      matchedDetail.note && (
                        <div className="pt-2 border-t border-[#E5E2DC] dark:border-border text-xs">
                          <div className="text-[11px] text-muted-foreground">{t('备注', 'Note')}</div>
                          <div className="mt-0.5 whitespace-pre-wrap text-foreground">
                            {matchedDetail.note}
                          </div>
                        </div>
                      )
                    )}
                  </div>

                  {/* Billing & Shipping Addresses */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <AddressCard
                      title={t('账单地址', 'Billing Address')}
                      address={matchedDetail.billing_address}
                      emptyLabel="—"
                    />
                    <AddressCard
                      title={t('收货地址', 'Shipping Address')}
                      address={matchedDetail.shipping_address}
                      emptyLabel="—"
                    />
                  </div>

                  {/* Path B: Woo Legacy Receipt Events Timeline */}
                  {isPathB && (
                    <div className="space-y-2.5" data-testid="detail-woo-receipt-events">
                      <div className="text-xs font-semibold text-foreground">
                        {t(
                          `支付记录 (${matchedDetail.receipt_events.length})`,
                          `Payment Records (${matchedDetail.receipt_events.length})`
                        )}
                      </div>
                      {matchedDetail.receipt_events.length === 0 ? (
                        <div className="rounded-lg border border-[#E5E2DC] dark:border-border p-3 text-xs text-muted-foreground">
                          —
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {matchedDetail.receipt_events.map((ev, idx) => (
                            <div
                              key={`${ev.transaction_id}-${ev.state}-${idx}`}
                              className="rounded-lg border border-[#E5E2DC] dark:border-border bg-background p-3.5 space-y-1.5"
                              data-testid={`woo-receipt-event-${idx}`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <StatusDotPill
                                    tone={receiptEventTone(ev.state)}
                                    label={translateReceiptEventState(ev.state, locale)}
                                  />
                                  <span className="text-xs font-medium text-foreground">
                                    {translateBillGateway(ev.method, locale)}
                                  </span>
                                </div>
                                <span className="text-xs font-semibold tabular-nums text-foreground">
                                  {formatMoney(ev.amount_cents, matchedDetail.currency_code)}
                                </span>
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
                                <div className="flex items-center gap-1 min-w-0">
                                  <span>{t('流水号', 'Tx ID')}:</span>
                                  <span className="font-mono text-foreground truncate">
                                    {ev.transaction_id || '—'}
                                  </span>
                                  {ev.transaction_id && (
                                    <button
                                      type="button"
                                      className="text-muted-foreground hover:text-foreground cursor-pointer"
                                      onClick={() =>
                                        void copyText(
                                          `woo-tx-${idx}`,
                                          ev.transaction_id,
                                          t('流水号已复制', 'Tx ID copied')
                                        )
                                      }
                                    >
                                      {copiedKey === `woo-tx-${idx}` ? (
                                        <Check className="h-3 w-3 text-emerald-600" />
                                      ) : (
                                        <Copy className="h-3 w-3" />
                                      )}
                                    </button>
                                  )}
                                </div>
                                <span className="tabular-nums">
                                  {formatShanghaiDateTime(ev.created_at, locale, { withSeconds: true })}
                                  {' · '}
                                  {translateBillTimeBasis(ev.time_basis, locale)}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Path A & Path D (Standard Checkout): Payments, Captures, Refunds & Attempts */}
                  {(isPathA || isPathD) && (
                    <>
                      {isPathA && matchedDetail.receipt_events.length > 0 && (
                        <section className="space-y-2.5" data-testid="detail-payment-callbacks">
                          <h3 className="text-xs font-semibold text-foreground">
                            {t('支付时间线（北京时间）', 'Payment timeline (UTC+8)')}
                          </h3>
                          <ol className="divide-y rounded-lg border border-border px-3.5">
                            {matchedDetail.receipt_events.map((event, index) => (
                              <li className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs"
                                key={`${event.transaction_id}-${event.state}-${index}`}>
                                <span className="tabular-nums">
                                  {formatShanghaiDateTime(event.created_at, locale, { withSeconds: true })}
                                </span>
                                <StatusDotPill tone={receiptEventTone(event.state)}
                                  label={event.state === 'pending' ? t('预授权（On Hold）', 'On Hold')
                                    : t('支付成功', 'Payment successful')} />
                              </li>
                            ))}
                          </ol>
                        </section>
                      )}
                      <div className="space-y-2.5">
                        <div className="text-xs font-semibold text-foreground">
                          {t(
                            `支付与入账记录 (${matchedDetail.payments.length})`,
                            `Payments & Captures (${matchedDetail.payments.length})`
                          )}
                        </div>
                        {matchedDetail.payments.length === 0 ? (
                          <div className="rounded-lg border border-[#E5E2DC] dark:border-border p-3 text-xs text-muted-foreground">
                            {t('暂无已确认支付记录', 'No confirmed payment records')}
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {matchedDetail.payments.map(p => renderAttemptCard(p, false))}
                          </div>
                        )}

                        {unlinkedRefunds.length > 0 && (
                          <div
                            className="rounded-lg border border-[#E5E2DC] dark:border-border bg-background p-3.5 space-y-2"
                            data-testid="detail-manual-refunds-block"
                          >
                            <div className="text-xs font-semibold text-foreground">
                              {t(
                                `退款与人工退款明细 (${unlinkedRefunds.length})`,
                                `Refunds & Manual Refunds (${unlinkedRefunds.length})`
                              )}
                            </div>
                            {unlinkedRefunds.map(r => {
                              const matchedLink = (matchedDetail.payment_links || []).find(
                                l => l.id === r.id
                              )
                              const manualMeta = matchedLink?.manual_refund
                              return (
                                <div
                                  key={r.id}
                                  className="flex flex-wrap items-start justify-between gap-2 text-xs tabular-nums border-t border-[#E5E2DC]/60 pt-2 first:border-t-0 first:pt-0 dark:border-border"
                                >
                                  <div className="min-w-0 space-y-0.5">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <Badge
                                        variant={r.status === 'manual' ? 'secondary' : 'outline'}
                                        className="text-[10px]"
                                      >
                                        {r.status === 'manual'
                                          ? t('人工登记退款', 'Manual Refund')
                                          : r.status}
                                      </Badge>
                                      {manualMeta?.refund_channel && (
                                        <span className="text-[11px] font-medium text-foreground">
                                          {translateManualRefundChannel(manualMeta.refund_channel, locale)}
                                        </span>
                                      )}
                                      {r.provider_refund_id && (
                                        <span className="font-mono text-[11px] text-muted-foreground">
                                          {r.provider_refund_id}
                                        </span>
                                      )}
                                    </div>
                                    {r.note && (
                                      <div className="text-[11px] text-muted-foreground break-words">
                                        {r.note}
                                      </div>
                                    )}
                                  </div>
                                  <div className="text-right shrink-0 space-y-0.5">
                                    <div className="font-semibold text-red-600 dark:text-red-400">
                                      -{formatMoney(r.amount_cents, matchedDetail.currency_code)}
                                    </div>
                                    {r.created_at && (
                                      <div className="text-[10px] text-muted-foreground">
                                        {formatShanghaiDateTime(r.created_at, locale)}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        )}

                        {matchedDetail.ocean_verified_receipt &&
                          !matchedDetail.payments.some(
                            p => p.receipt?.payment_id === matchedDetail.ocean_verified_receipt?.payment_id
                          ) && <OceanReceiptBlock receipt={matchedDetail.ocean_verified_receipt} t={t} />}
                      </div>

                      {matchedDetail.attempts.length > 0 && (
                        <div className="space-y-2.5">
                          <div className="text-xs font-semibold text-foreground">
                            {t(
                              `支付尝试 (${matchedDetail.attempts.length})`,
                              `Payment Attempts (${matchedDetail.attempts.length})`
                            )}
                          </div>
                          <div className="space-y-2">
                            {matchedDetail.attempts.map(a => renderAttemptCard(a, true))}
                          </div>
                        </div>
                      )}
                    </>
                  )}

                  {/* Path A Only: Notifications & Audit History */}
                  {isPathA && (
                    <>

                      {matchedDetail.notifications.length > 0 && (
                        <div className="space-y-2">
                          <div className="text-xs font-semibold text-foreground">
                            {t(
                              `邮件通知记录 (${matchedDetail.notifications.length})`,
                              `Email Notifications (${matchedDetail.notifications.length})`
                            )}
                          </div>
                          <div className="rounded-lg border border-[#E5E2DC] dark:border-border divide-y divide-[#E5E2DC] dark:divide-border overflow-hidden">
                            {matchedDetail.notifications.map((n, idx) => (
                              <div
                                key={`${n.type}-${idx}`}
                                className="px-3.5 py-2.5 bg-background text-xs flex flex-wrap items-center justify-between gap-2"
                              >
                                <div className="min-w-0 space-y-0.5">
                                  <div className="flex items-center gap-2">
                                    <span className="font-medium text-foreground">{n.type}</span>
                                    {n.state && (
                                      <Badge variant="outline" className="text-[10px]">
                                        {n.state}
                                      </Badge>
                                    )}
                                  </div>
                                  <div className="text-[11px] text-muted-foreground truncate">
                                    {n.recipient || '—'} · {t(`${n.attempts} 次尝试`, `${n.attempts} attempts`)}
                                  </div>
                                  {n.last_error && (
                                    <div className="text-[11px] text-red-600 dark:text-red-400 break-words">
                                      {n.last_error}
                                    </div>
                                  )}
                                </div>
                                <div className="text-[11px] text-muted-foreground tabular-nums shrink-0">
                                  {formatShanghaiDateTime(n.sent_at, locale)}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Audit History with Cursor Pagination */}
                      <div className="space-y-2.5" data-testid="detail-audit-section">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                            <History className="h-3.5 w-3.5 text-muted-foreground" />
                            <span>
                              {t(
                                `审计历史 (${matchedDetail.audit_history.length})`,
                                `Audit History (${matchedDetail.audit_history.length})`
                              )}
                            </span>
                          </div>
                          {matchedDetail.audit_history.length > 0 && (
                            <div className="flex items-center gap-1.5">
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-6 px-2 text-[11px]"
                                onClick={() =>
                                  setExpandedAuditIds(
                                    new Set(matchedDetail.audit_history.map(e => e.id))
                                  )
                                }
                              >
                                {t('全部展开', 'Expand All')}
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-6 px-2 text-[11px]"
                                onClick={() => setExpandedAuditIds(new Set())}
                              >
                                {t('全部收起', 'Collapse')}
                              </Button>
                            </div>
                          )}
                        </div>

                        {matchedDetail.audit_history.length === 0 ? (
                          <div className="rounded-lg border border-[#E5E2DC] dark:border-border p-3 text-xs text-muted-foreground">
                            —
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {matchedDetail.audit_history.map(event => {
                              const diffs = extractAuditDiffEntries(
                                event.before_value,
                                event.after_value
                              )
                              const isExpanded = expandedAuditIds.has(event.id)
                              const actorLabel =
                                event.actor === 'payment_link'
                                  ? t('客户支付页', 'Customer')
                                  : event.actor_name || event.actor
                              return (
                                <div
                                  key={event.id}
                                  className="rounded-lg border border-[#E5E2DC] dark:border-border bg-background p-3 space-y-1.5"
                                  data-testid={`audit-event-${event.id}`}
                                >
                                  <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0">
                                      <div className="text-xs font-medium text-foreground">
                                        {formatAuditEventTitle(event, locale)}
                                      </div>
                                      <div className="text-[11px] text-muted-foreground">
                                        {actorLabel ? `${actorLabel} · ` : ''}
                                        {translateAuditSource(event.source, locale)}
                                      </div>
                                    </div>
                                    <span className="text-[11px] text-muted-foreground tabular-nums shrink-0">
                                      {formatShanghaiDateTime(event.occurred_at, locale, {
                                        withSeconds: true,
                                      })}
                                    </span>
                                  </div>

                                  {diffs.length > 0 && (
                                    <div>
                                      <button
                                        type="button"
                                        className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer"
                                        onClick={() =>
                                          setExpandedAuditIds(prev => {
                                            const next = new Set(prev)
                                            if (next.has(event.id)) next.delete(event.id)
                                            else next.add(event.id)
                                            return next
                                          })
                                        }
                                      >
                                        {isExpanded ? (
                                          <ChevronDown className="h-3 w-3" />
                                        ) : (
                                          <ChevronRight className="h-3 w-3" />
                                        )}
                                        <span>
                                          {t(`${diffs.length} 项字段变化`, `${diffs.length} changed fields`)}
                                        </span>
                                      </button>
                                      {isExpanded && (
                                        <div className="mt-2 space-y-1 rounded-md bg-[#F7F6F3] dark:bg-muted/40 p-2 text-[11px]">
                                          {diffs.map(d => (
                                            <div key={d.key} className="grid grid-cols-1 gap-0.5">
                                              <span className="font-medium text-foreground">
                                                {translateAuditFieldLabel(d.key, locale)}
                                              </span>
                                              <div className="text-muted-foreground break-all">
                                                {event.before_value !== null ? (
                                                  <>
                                                    <span>
                                                      {formatAuditFieldValue(
                                                        d.key,
                                                        d.before,
                                                        locale,
                                                        matchedDetail.currency_code
                                                      )}
                                                    </span>
                                                    <span className="mx-1.5 text-foreground">→</span>
                                                  </>
                                                ) : null}
                                                <span className="text-foreground">
                                                  {formatAuditFieldValue(
                                                    d.key,
                                                    d.after,
                                                    locale,
                                                    matchedDetail.currency_code
                                                  )}
                                                </span>
                                              </div>
                                            </div>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  )}
                                </div>
                              )
                            })}
                          </div>
                        )}

                        {matchedDetail.audit_next_cursor && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="w-full"
                            disabled={loadingMoreAudit}
                            onClick={() => void handleLoadEarlierAudit()}
                            data-testid="detail-load-earlier-audit"
                          >
                            {loadingMoreAudit
                              ? t('加载中...', 'Loading...')
                              : t('加载更早记录', 'Load Earlier Activity')}
                          </Button>
                        )}
                      </div>
                    </>
                  )}
                </>
              ) : null}
            </div>
          </ScrollArea>

          {matchedDetail && isPathC && (
            <SheetFooter
              className="px-6 py-4 border-t border-[#E5E2DC] dark:border-border bg-card"
              data-testid="detail-self-serve-footer"
            >
              <div className="flex w-full items-center justify-between gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onOpenChange(false)}
                >
                  {t('关闭', 'Close')}
                </Button>
                {matchedDetail.medusa_order_id && permissions.canAccessOrders && (
                  <Button
                    size="sm"
                    asChild
                    className="bg-primary text-primary-foreground hover:bg-primary/90"
                    data-testid="detail-view-linked-order-btn"
                  >
                    <a
                      href={withBasePath(
                        `/orders/${encodeURIComponent(matchedDetail.medusa_order_id)}`
                      )}
                    >
                      <span>{t('查看对应订单', 'View Linked Order')}</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </a>
                  </Button>
                )}
              </div>
            </SheetFooter>
          )}
        </SheetContent>
      </Sheet>

      {/* Void Confirmation Dialog (bound to immutable snapshot of sessionToken + source/ref) */}
      <Dialog
        open={Boolean(voidDialogTarget)}
        onOpenChange={nextOpen => {
          if (!nextOpen && !voiding) {
            setVoidDialogTarget(null)
            setVoidError(null)
          }
        }}
      >
        <DialogContent data-testid="void-bill-dialog">
          <DialogHeader>
            <DialogTitle>{t('确认作废支付账单', 'Confirm Void Payment Bill')}</DialogTitle>
            <DialogDescription>
              {voidDialogTarget
                ? t(
                    `确认作废账单 ${voidDialogTarget.displayNumber}（${formatMoney(voidDialogTarget.grossCents, voidDialogTarget.currencyCode)}）？作废后客户将无法通过原支付链接付款。`,
                    `Void bill ${voidDialogTarget.displayNumber} (${formatMoney(voidDialogTarget.grossCents, voidDialogTarget.currencyCode)})? The customer will no longer be able to pay via this link.`
                  )
                : ''}
            </DialogDescription>
          </DialogHeader>
          {voidError && (
            <Alert variant="destructive">
              <AlertDescription className="text-xs">{voidError}</AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={voiding}
              onClick={() => setVoidDialogTarget(null)}
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={voiding}
              onClick={() => void handleConfirmVoid()}
              data-testid="void-bill-confirm"
            >
              {voiding ? t('作废中...', 'Voiding...') : t('确认作废', 'Void Bill')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
