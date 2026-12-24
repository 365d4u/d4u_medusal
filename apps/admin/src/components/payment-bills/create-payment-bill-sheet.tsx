'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import type { PaymentBillDetail } from '@d4u/contracts'
import { adminApi, AdminApiError } from '@/lib/api-client'
import type { LegacyInvoiceRecord } from '@/lib/admin-types'
import { formatMajorMoney, formatMoney, parseMajorToCents } from '@/lib/format'
import {
  buildBillShortLinkPayload,
  formatShortLinkErrorMessage,
} from '@/lib/short-links-helpers'
import {
  generateLowercaseUuid,
  MAX_MANUAL_INVOICE_ITEMS,
  MAX_MANUAL_INVOICE_NOTE_LENGTH,
  MAX_MANUAL_INVOICE_TOTAL_CENTS,
  validateManualInvoiceDraft,
  type ManualInvoiceDraftItem,
} from '@/lib/shipping-bills-helpers'
import {
  billStatusTone,
  formatBillNumber,
  translateBillStatus,
} from '@/lib/payment-bills-helpers'
import {
  formatUnifiedOrderError,
  translateFulfillmentMode,
  unifiedOrdersApi,
  type UnifiedOrderSummary,
} from '@/lib/unified-orders-api'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { StatusDotPill } from '@/components/orders/order-visuals'

function makeDefaultItem(initialTitle?: string, initialAmountUsd?: string): ManualInvoiceDraftItem {
  return {
    title: initialTitle?.trim() || 'Custom Piece',
    unit_price: initialAmountUsd?.trim() || '',
    quantity: '1',
    thumbnail: '',
  }
}

function makeEmptyExtraItem(): ManualInvoiceDraftItem {
  return {
    title: '',
    unit_price: '',
    quantity: '1',
    thumbnail: '',
  }
}

export interface CreatePaymentBillTargetOrder {
  id: string
  order_no: string
  title?: string
  customer_no?: string | null
}

interface PendingCreateIntent {
  fingerprint: string
  key: string
  status: 'in_flight' | 'failed'
  items: ManualInvoiceDraftItem[]
  multiLineMode: boolean
  email: string
  note: string
  targetOrder: CreatePaymentBillTargetOrder | null
  lastError: string
}

interface ReceiptState {
  displayId: string
  fallbackAmountMajor: number
  fallbackCurrency: string
  fallbackStatus: string
  fallbackEmail: string | null
  fallbackTargetOrder: CreatePaymentBillTargetOrder | null
  detailLoading: boolean
  detailError: string | null
  authoritativeDetail: PaymentBillDetail | null
}

export interface CreatePaymentBillSheetProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated: (invoice: LegacyInvoiceRecord) => void
  onViewCreatedBill: (displayId: string) => void
  initialTitle?: string
  initialAmountUsd?: string
  initialEmail?: string
  initialNote?: string
  initialTargetOrder?: CreatePaymentBillTargetOrder | null
}

const TARGET_ORDER_SEARCH_DEBOUNCE_MS = 260

export function CreatePaymentBillSheet({
  open,
  onOpenChange,
  onCreated,
  onViewCreatedBill,
  initialTitle,
  initialAmountUsd,
  initialEmail,
  initialNote,
  initialTargetOrder = null,
}: CreatePaymentBillSheetProps) {
  const { locale, t } = useAdminI18n()
  const { permissions, transitionCapabilities } = useStaffSession()
  const customOrderMutationsEnabled =
    transitionCapabilities.custom_order_admin_mutations_enabled

  const [items, setItems] = React.useState<ManualInvoiceDraftItem[]>([
    makeDefaultItem(initialTitle, initialAmountUsd),
  ])
  const [multiLineMode, setMultiLineMode] = React.useState(false)
  const [email, setEmail] = React.useState(initialEmail ?? '')
  const [note, setNote] = React.useState(initialNote ?? '')
  const [selectedTargetOrder, setSelectedTargetOrder] =
    React.useState<CreatePaymentBillTargetOrder | null>(
      customOrderMutationsEnabled ? initialTargetOrder : null
    )
  const [targetOrderQuery, setTargetOrderQuery] = React.useState('')
  const [targetOrderResults, setTargetOrderResults] = React.useState<UnifiedOrderSummary[]>([])
  const [searchingTargetOrders, setSearchingTargetOrders] = React.useState(false)
  const [targetOrderSearchError, setTargetOrderSearchError] = React.useState<string | null>(null)
  const [targetOrderPickerOpen, setTargetOrderPickerOpen] = React.useState(false)
  const [submitting, setSubmitting] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [pendingRecovery, setPendingRecovery] = React.useState<PendingCreateIntent | null>(null)
  const [receipt, setReceipt] = React.useState<ReceiptState | null>(null)
  const [copied, setCopied] = React.useState(false)
  const [copyingShortUrl, setCopyingShortUrl] = React.useState(false)
  const [copiedShortUrl, setCopiedShortUrl] = React.useState(false)
  const [cachedShortUrl, setCachedShortUrl] = React.useState<{
    targetUrl: string
    shortUrl: string
  } | null>(null)

  // P1-3: Decouple unconfirmed Idempotency-Key & submission intent from sheet open/close
  const mountedRef = React.useRef(true)
  const openRef = React.useRef(open)
  openRef.current = open
  const formGenRef = React.useRef(1)
  const activeIntentKeyRef = React.useRef<string | null>(null)
  const idempRef = React.useRef<{ fingerprint: string; key: string } | null>(null)
  const pendingIntentRef = React.useRef<PendingCreateIntent | null>(null)
  const detailAbortRef = React.useRef<AbortController | null>(null)
  const targetOrderAbortRef = React.useRef<AbortController | null>(null)

  const initialTargetOrderId = initialTargetOrder?.id ?? null
  const initialTargetOrderNo = initialTargetOrder?.order_no ?? null
  const initialTargetOrderTitle = initialTargetOrder?.title
  const initialTargetOrderCustomerNo = initialTargetOrder?.customer_no ?? null

  const resetToFreshForm = React.useCallback(
    (clearPendingIntent: boolean) => {
      detailAbortRef.current?.abort()
      detailAbortRef.current = null
      targetOrderAbortRef.current?.abort()
      targetOrderAbortRef.current = null
      formGenRef.current += 1
      activeIntentKeyRef.current = null
      setItems([makeDefaultItem(initialTitle, initialAmountUsd)])
      setMultiLineMode(false)
      setEmail(initialEmail ?? '')
      setNote(initialNote ?? '')
      setSelectedTargetOrder(
        customOrderMutationsEnabled && initialTargetOrderId && initialTargetOrderNo
          ? {
              id: initialTargetOrderId,
              order_no: initialTargetOrderNo,
              title: initialTargetOrderTitle,
              customer_no: initialTargetOrderCustomerNo,
            }
          : null
      )
      setTargetOrderQuery('')
      setTargetOrderResults([])
      setTargetOrderSearchError(null)
      setTargetOrderPickerOpen(false)
      setError(null)
      setReceipt(null)
      setCopied(false)
      setCopyingShortUrl(false)
      setCopiedShortUrl(false)
      setCachedShortUrl(null)
      setPendingRecovery(null)
      if (clearPendingIntent) {
        idempRef.current = null
        pendingIntentRef.current = null
      }
    },
    [
      initialTitle,
      initialAmountUsd,
      initialEmail,
      initialNote,
      customOrderMutationsEnabled,
      initialTargetOrderId,
      initialTargetOrderNo,
      initialTargetOrderTitle,
      initialTargetOrderCustomerNo,
    ]
  )

  // Handle open/close transitions without losing unconfirmed pending intents or leaking late receipts
  const prevOpenRef = React.useRef(open)
  React.useEffect(() => {
    const wasOpen = prevOpenRef.current
    prevOpenRef.current = open

    if (wasOpen && !open) {
      // Closing the sheet: abort any receipt detail fetch & detach active form intent so late completions cannot hijack a different draft
      detailAbortRef.current?.abort()
      detailAbortRef.current = null
      targetOrderAbortRef.current?.abort()
      targetOrderAbortRef.current = null
      formGenRef.current += 1
      activeIntentKeyRef.current = null
      setReceipt(null)
      setCopied(false)
      setCopyingShortUrl(false)
      setCopiedShortUrl(false)
      setCachedShortUrl(null)
      // Preserve pendingIntentRef & idempRef when an unconfirmed submission is in-flight or failed so reopening recovers the exact same intent!
      if (!pendingIntentRef.current) {
        setItems([makeDefaultItem()])
        setMultiLineMode(false)
        setEmail('')
        setNote('')
        setSelectedTargetOrder(null)
        setTargetOrderQuery('')
        setTargetOrderResults([])
        setTargetOrderSearchError(null)
        setTargetOrderPickerOpen(false)
        setError(null)
        setPendingRecovery(null)
      }
      return
    }

    if (!wasOpen && open) {
      // Opening the sheet: restore unconfirmed pending intent if any (binding activeIntentKeyRef so in-flight 201 transitions straight into receipt!)
      const pending = pendingIntentRef.current
      if (pending) {
        formGenRef.current += 1
        activeIntentKeyRef.current = pending.key
        setItems(pending.items.map(row => ({ ...row })))
        setMultiLineMode(pending.multiLineMode)
        setEmail(pending.email)
        setNote(pending.note)
        setSelectedTargetOrder(pending.targetOrder)
        setTargetOrderPickerOpen(false)
        setError(pending.lastError || null)
        setPendingRecovery(pending)
        setReceipt(null)
        idempRef.current = { fingerprint: pending.fingerprint, key: pending.key }
      } else {
        resetToFreshForm(false)
      }
    }
  }, [open, resetToFreshForm])

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      detailAbortRef.current?.abort()
      targetOrderAbortRef.current?.abort()
      formGenRef.current += 1
    }
  }, [])

  React.useEffect(() => {
    if (
      !open ||
      !customOrderMutationsEnabled ||
      !targetOrderPickerOpen ||
      !permissions.canAccessUnifiedOrders ||
      Boolean(receipt)
    ) {
      targetOrderAbortRef.current?.abort()
      return
    }
    const trimmed = targetOrderQuery.trim()
    const controller = new AbortController()
    targetOrderAbortRef.current?.abort()
    targetOrderAbortRef.current = controller

    const timer = window.setTimeout(async () => {
      setSearchingTargetOrders(true)
      setTargetOrderSearchError(null)
      try {
        const res = await unifiedOrdersApi.list(
          {
            q: trimmed || undefined,
            limit: 8,
            offset: 0,
          },
          controller.signal
        )
        if (!controller.signal.aborted) {
          setTargetOrderResults(
            (res.orders || []).filter(o => o.status !== 'cancelled' && !o.is_test)
          )
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setTargetOrderResults([])
          setTargetOrderSearchError(formatUnifiedOrderError(err, locale))
        }
      } finally {
        if (!controller.signal.aborted) setSearchingTargetOrders(false)
      }
    }, trimmed ? TARGET_ORDER_SEARCH_DEBOUNCE_MS : 0)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [
    open,
    customOrderMutationsEnabled,
    targetOrderPickerOpen,
    permissions.canAccessUnifiedOrders,
    receipt,
    targetOrderQuery,
    locale,
  ])

  const loadAuthoritativeReceiptDetail = React.useCallback(
    async (displayId: string, expectedGen: number) => {
      detailAbortRef.current?.abort()
      const controller = new AbortController()
      detailAbortRef.current = controller

      setReceipt(prev =>
        prev && prev.displayId === displayId
          ? { ...prev, detailLoading: true, detailError: null }
          : prev
      )

      try {
        const detail = await adminApi.getPaymentBillDetail('medusa_invoice', displayId, {
          signal: controller.signal,
        })
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          !openRef.current ||
          expectedGen !== formGenRef.current
        ) {
          return
        }
        if (detail.source !== 'medusa_invoice' || detail.ref !== displayId) {
          setReceipt(prev =>
            prev && prev.displayId === displayId
              ? {
                  ...prev,
                  detailLoading: false,
                  detailError: t('账单编号不匹配，已隐藏支付链接入口', 'Bill number mismatch'),
                  authoritativeDetail: null,
                }
              : prev
          )
          return
        }
        setReceipt(prev =>
          prev && prev.displayId === displayId
            ? {
                ...prev,
                detailLoading: false,
                detailError: null,
                authoritativeDetail: detail,
              }
            : prev
        )
      } catch (err) {
        if (
          controller.signal.aborted ||
          !mountedRef.current ||
          !openRef.current ||
          expectedGen !== formGenRef.current
        ) {
          return
        }
        setReceipt(prev =>
          prev && prev.displayId === displayId
            ? {
                ...prev,
                detailLoading: false,
                detailError:
                  err instanceof Error
                    ? err.message
                    : t('无法读取账单详情，已隐藏复制与打开入口', 'Unable to load bill details'),
                authoritativeDetail: null,
              }
            : prev
        )
      }
    },
    [t]
  )

  const updateItem = (idx: number, field: keyof ManualInvoiceDraftItem, value: string) => {
    setItems(prev => prev.map((row, i) => (i === idx ? { ...row, [field]: value } : row)))
    setError(null)
  }

  const handleAddLineItem = () => {
    if (items.length >= MAX_MANUAL_INVOICE_ITEMS) return
    setMultiLineMode(true)
    setItems(prev => [...prev, makeEmptyExtraItem()])
  }

  const handleRemoveLineItem = (idx: number) => {
    if (items.length <= 1) return
    setItems(prev => {
      const next = prev.filter((_, i) => i !== idx)
      if (next.length === 1 && next[0].quantity === '1') {
        setMultiLineMode(false)
      }
      return next
    })
  }

  const liveTotalCents = React.useMemo(() => {
    let total = 0
    for (const row of items) {
      const unitCents = parseMajorToCents(row.unit_price, {
        maxCents: MAX_MANUAL_INVOICE_TOTAL_CENTS,
      })
      const qty = Number(row.quantity.trim())
      if (unitCents !== null && Number.isInteger(qty) && qty >= 1 && qty <= 1000) {
        total += unitCents * qty
      }
    }
    return total
  }, [items])

  const hasBlockedStaleTargetDraft =
    !customOrderMutationsEnabled &&
    Boolean(selectedTargetOrder || pendingRecovery?.targetOrder)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (submitting) return
    if (hasBlockedStaleTargetDraft) {
      setError(
        t(
          '当前暂不支持关联产品订单创建账单，请点击「放弃并新建常规账单」重新创建。',
          'Linking a payment bill to a product order is currently unavailable. Discard this draft and start a fresh bill.'
        )
      )
      return
    }
    const check = validateManualInvoiceDraft(
      {
        items,
        email,
        note,
        target_order_id: customOrderMutationsEnabled ? (selectedTargetOrder?.id ?? null) : null,
      },
      locale,
      { allowTargetOrder: customOrderMutationsEnabled }
    )
    if (!check.ok) {
      setError(check.error)
      return
    }

    const fingerprint = JSON.stringify(check.payload)
    let idempotencyKey: string
    if (idempRef.current && idempRef.current.fingerprint === fingerprint) {
      idempotencyKey = idempRef.current.key
    } else {
      idempotencyKey = generateLowercaseUuid()
      idempRef.current = { fingerprint, key: idempotencyKey }
    }

    const targetOrderSnapshot = selectedTargetOrder ? { ...selectedTargetOrder } : null
    const draftSnapshot: Omit<PendingCreateIntent, 'status' | 'lastError'> = {
      fingerprint,
      key: idempotencyKey,
      items: items.map(row => ({ ...row })),
      multiLineMode,
      email,
      note,
      targetOrder: targetOrderSnapshot,
    }

    // Bind current form to this exact submission intent BEFORE awaiting network
    activeIntentKeyRef.current = idempotencyKey
    pendingIntentRef.current = {
      ...draftSnapshot,
      status: 'in_flight',
      lastError: '',
    }

    setSubmitting(true)
    setError(null)
    try {
      const { invoice } = await adminApi.createManualInvoice(check.payload, idempotencyKey)

      // Confirmed creation: clear this intent's idempotency key & recovery banner even if drawer is currently closed!
      if (idempRef.current?.key === idempotencyKey) {
        idempRef.current = null
      }
      if (pendingIntentRef.current?.key === idempotencyKey) {
        pendingIntentRef.current = null
      }
      if (mountedRef.current) {
        setPendingRecovery(prev => (prev?.key === idempotencyKey ? null : prev))
      }

      const billNumber = formatBillNumber('medusa_invoice', invoice.display_id)
      toast.success(t(`已创建支付账单 ${billNumber}`, `Created payment bill ${billNumber}`))
      onCreated(invoice)

      // P1-3: If the open drawer STILL represents this exact submission intent (including Back -> Forward reopen!),
      // transition it immediately into the completed Receipt view so the old draft can NEVER be re-submitted with a new key!
      // Conversely, if the drawer is closed or user started a fresh different draft, do NOT pollute it.
      if (!mountedRef.current || !openRef.current || activeIntentKeyRef.current !== idempotencyKey) {
        return
      }

      const currentFormGen = formGenRef.current
      activeIntentKeyRef.current = null
      setPendingRecovery(null)
      setError(null)

      const displayId = String(invoice.display_id)
      // P1-4: Do NOT hardcode status='unpaid' or expose invoice.payment_url before verifying authoritative detail
      setReceipt({
        displayId,
        fallbackAmountMajor: invoice.amount,
        fallbackCurrency: invoice.currency_code || 'usd',
        fallbackStatus: invoice.status || 'unpaid',
        fallbackEmail: invoice.invoice_email || null,
        fallbackTargetOrder: targetOrderSnapshot,
        detailLoading: true,
        detailError: null,
        authoritativeDetail: null,
      })

      void loadAuthoritativeReceiptDetail(displayId, currentFormGen)
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : t('创建账单失败', 'Failed to create bill')
      // Preserve pending intent with the EXACT same Idempotency-Key across sheet close/reopen
      const preserved: PendingCreateIntent = {
        ...draftSnapshot,
        status: 'failed',
        lastError: errMsg,
      }
      if (!pendingIntentRef.current || pendingIntentRef.current.key === idempotencyKey) {
        pendingIntentRef.current = preserved
      }
      if (mountedRef.current && openRef.current && activeIntentKeyRef.current === idempotencyKey) {
        setError(errMsg)
        setPendingRecovery(preserved)
      }
    } finally {
      if (mountedRef.current) {
        setSubmitting(false)
      }
    }
  }

  const handleCopyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      toast.success(t('支付链接已复制', 'Payment link copied'))
      setTimeout(() => setCopied(false), 2000)
    } catch {
      toast.error(t('复制失败，请手动复制输入框链接', 'Copy failed; please copy manually'))
    }
  }

  const handleCopyShortUrl = async (detail: PaymentBillDetail) => {
    const paymentUrl = detail.payment_url?.trim()
    if (!paymentUrl || copyingShortUrl) return
    setCopyingShortUrl(true)
    try {
      let shortUrl =
        cachedShortUrl && cachedShortUrl.targetUrl === paymentUrl
          ? cachedShortUrl.shortUrl
          : null
      if (!shortUrl) {
        const entityRef = formatBillNumber(detail.source, detail.display_number)
        const res = await adminApi.createShortLink(
          buildBillShortLinkPayload({
            targetUrl: paymentUrl,
            entityRef,
            title: detail.title || entityRef,
          })
        )
        shortUrl = res.short_url
        if (mountedRef.current) {
          setCachedShortUrl({ targetUrl: paymentUrl, shortUrl })
        }
      }
      await navigator.clipboard.writeText(shortUrl)
      if (mountedRef.current) {
        setCopiedShortUrl(true)
        toast.success(t(`已复制短链 ${shortUrl}`, `Copied short link ${shortUrl}`))
        setTimeout(() => {
          if (mountedRef.current) setCopiedShortUrl(false)
        }, 2000)
      }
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

  const handleSheetOpenChange = (nextOpen: boolean) => {
    // P1-3: Prevent accidental Esc/overlay/close while POST is in flight
    if (!nextOpen && submitting) return
    onOpenChange(nextOpen)
  }

  const authDetail = receipt?.authoritativeDetail ?? null
  const canShowAuthoritativeLink = Boolean(
    authDetail &&
      authDetail.source === 'medusa_invoice' &&
      authDetail.capabilities.can_copy_payment_url &&
      authDetail.payment_url
  )
  const receiptStatus = authDetail?.payment_status ?? receipt?.fallbackStatus ?? 'unpaid'
  const receiptEmail = authDetail?.recipient_email ?? receipt?.fallbackEmail ?? null

  return (
    <Sheet open={open} onOpenChange={handleSheetOpenChange}>
      <SheetContent
        side="right"
        onEscapeKeyDown={e => {
          if (submitting) e.preventDefault()
        }}
        onPointerDownOutside={e => {
          if (submitting) e.preventDefault()
        }}
        onInteractOutside={e => {
          if (submitting) e.preventDefault()
        }}
        className="w-full sm:max-w-lg p-0 flex flex-col bg-card border-l border-[#E5E2DC] dark:border-border"
        data-testid="create-payment-bill-sheet"
      >
        <SheetHeader className="px-6 py-4 border-b border-[#E5E2DC] dark:border-border">
          <SheetTitle className="text-base font-semibold text-foreground">
            {t('新建支付账单', 'New Payment Bill')}
          </SheetTitle>
          <SheetDescription className="sr-only">
            {t('创建美元支付账单并生成收款链接', 'Create a USD payment bill and payment link')}
          </SheetDescription>
        </SheetHeader>

        <ScrollArea className="flex-1">
          <div className="p-6">
            {receipt ? (
              <div
                className="space-y-4 rounded-xl border border-[#E5E2DC] dark:border-border bg-[#F7F6F3]/50 dark:bg-muted/20 p-5"
                data-testid="created-bill-receipt"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
                    <div>
                      <div className="text-sm font-semibold text-foreground tabular-nums">
                        {t('账单', 'Bill')} {formatBillNumber('medusa_invoice', receipt.displayId)}
                      </div>
                      <div className="text-xs text-muted-foreground mt-0.5 tabular-nums">
                        {authDetail
                          ? formatMoney(authDetail.gross_cents, authDetail.currency_code)
                          : formatMajorMoney(receipt.fallbackAmountMajor, receipt.fallbackCurrency)}
                      </div>
                    </div>
                  </div>
                  <StatusDotPill
                    tone={billStatusTone(receiptStatus)}
                    label={translateBillStatus(receiptStatus, locale)}
                  />
                </div>

                {/* P2-4: Show factual recipient email only; never assume email was queued without confirmation */}
                {receiptEmail && (
                  <div className="text-xs text-muted-foreground" data-testid="created-bill-email-info">
                    {t(
                      `收件邮箱：${receiptEmail}（实际投递状态请查看账单详情中的邮件通知记录）`,
                      `Recipient email: ${receiptEmail} (check Email Notifications in bill details for delivery status)`
                    )}
                  </div>
                )}

                {receipt.fallbackTargetOrder && (
                  <div
                    className="flex items-center gap-1.5 text-xs text-muted-foreground"
                    data-testid="created-bill-target-order-info"
                  >
                    <Link2 className="h-3.5 w-3.5 shrink-0" />
                    <span>{t('指定入账订单：', 'Target product order: ')}</span>
                    <span className="font-mono font-semibold text-foreground">
                      {receipt.fallbackTargetOrder.order_no}
                    </span>
                  </div>
                )}

                {receipt.detailLoading ? (
                  <div className="space-y-2 py-1" data-testid="created-bill-receipt-loading">
                    <Skeleton className="h-9 w-full" />
                    <Skeleton className="h-8 w-40" />
                  </div>
                ) : receipt.detailError ? (
                  <Alert variant="warning" data-testid="created-bill-detail-error">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertTitle>{t('无法校验账单状态', 'Unable to Verify Bill Status')}</AlertTitle>
                    <AlertDescription className="space-y-2 text-xs">
                      <div>
                        {t(
                          `加载详情失败（${receipt.detailError}），已关闭支付链接复制与打开入口。`,
                          `Failed to load details (${receipt.detailError}). Payment link actions are hidden.`
                        )}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="bg-background h-7 text-xs"
                        onClick={() =>
                          void loadAuthoritativeReceiptDetail(receipt.displayId, formGenRef.current)
                        }
                        data-testid="created-bill-retry-detail"
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>{t('重试获取详情', 'Retry Verification')}</span>
                      </Button>
                    </AlertDescription>
                  </Alert>
                ) : canShowAuthoritativeLink && authDetail?.payment_url ? (
                  <div className="space-y-2">
                    <Label className="text-xs text-muted-foreground">
                      {t('客户支付链接', 'Payment Link')}
                    </Label>
                    <Input
                      readOnly
                      value={authDetail.payment_url}
                      onFocus={e => e.currentTarget.select()}
                      className="font-mono text-xs bg-background"
                      data-testid="created-bill-payment-url"
                    />
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <Button
                        type="button"
                        size="sm"
                        className="bg-primary text-primary-foreground hover:bg-primary/90"
                        onClick={() => void handleCopyUrl(authDetail.payment_url!)}
                        data-testid="created-bill-copy-url"
                      >
                        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        <span>{copied ? t('已复制', 'Copied') : t('复制支付链接', 'Copy Link')}</span>
                      </Button>
                      {permissions.canManageShortLinks && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={copyingShortUrl}
                          onClick={() => void handleCopyShortUrl(authDetail)}
                          data-testid="created-bill-copy-short-url"
                        >
                          {copyingShortUrl ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : copiedShortUrl ? (
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                          ) : (
                            <Link2 className="h-3.5 w-3.5" />
                          )}
                          <span>
                            {copyingShortUrl
                              ? t('生成中...', 'Copying...')
                              : copiedShortUrl
                                ? t('已复制短链', 'Short Link Copied')
                                : t('复制短链', 'Copy Short Link')}
                          </span>
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        asChild
                        data-testid="created-bill-open-url"
                      >
                        <a href={authDetail.payment_url} target="_blank" rel="noreferrer">
                          <ExternalLink className="h-3.5 w-3.5" />
                          <span>{t('打开支付页', 'Open Page')}</span>
                        </a>
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div
                    className="rounded-md border border-[#E5E2DC] dark:border-border bg-background px-3 py-2 text-xs text-muted-foreground"
                    data-testid="created-bill-no-link-notice"
                  >
                    {t(
                      '当前账单状态不支持复制支付链接。',
                      'Payment link copying is not available for this bill status.'
                    )}
                  </div>
                )}

                <Separator />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      const num = receipt.displayId
                      resetToFreshForm(true)
                      onViewCreatedBill(num)
                    }}
                    data-testid="created-bill-view-detail"
                  >
                    {t('查看账单详情', 'View Bill Details')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => resetToFreshForm(true)}
                    data-testid="created-bill-create-another"
                  >
                    {t('继续新建', 'Create Another')}
                  </Button>
                </div>
              </div>
            ) : (
              <form id="create-payment-bill-form" onSubmit={handleSubmit} className="space-y-5">
                {pendingRecovery && (
                  <Alert variant="warning" data-testid="create-bill-pending-recovery">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertTitle>
                      {pendingRecovery.status === 'in_flight'
                        ? t('正在提交上一笔账单', 'Submission In Progress')
                        : t('检测到未确认的提交草稿', 'Unconfirmed Draft Restored')}
                    </AlertTitle>
                    <AlertDescription className="space-y-2 text-xs">
                      <div>
                        {pendingRecovery.status === 'in_flight'
                          ? t(
                              '该笔创建请求仍在等待服务端确认，请稍候，完成后将自动展示回执。',
                              'This bill submission is still awaiting server confirmation. The receipt will appear automatically once confirmed.'
                            )
                          : t(
                              '上次创建未收到明确结果。保持原内容重试将复用同一请求键以防重复建单；如需重新开新单请点击下方换键。',
                              'Previous submission was not confirmed. Retrying unchanged reuses the same Idempotency-Key to prevent duplicates, or start a fresh bill with a new key.'
                            )}
                      </div>
                      {pendingRecovery.status === 'failed' && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 bg-background text-xs"
                          disabled={submitting}
                          onClick={() => resetToFreshForm(true)}
                          data-testid="create-bill-start-fresh"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>{t('放弃并新建另一笔', 'Start Fresh Bill')}</span>
                        </Button>
                      )}
                    </AlertDescription>
                  </Alert>
                )}

                {hasBlockedStaleTargetDraft && (
                  <Alert variant="warning" data-testid="create-bill-target-order-disabled-notice">
                    <AlertTriangle className="h-4 w-4" />
                    <AlertTitle>
                      {t('该草稿包含已停用的关联订单设置', 'Linked Order Draft Requires Fresh Bill')}
                    </AlertTitle>
                    <AlertDescription className="space-y-2 text-xs">
                      <div>
                        {t(
                          `原草稿关联了产品订单 ${(selectedTargetOrder ?? pendingRecovery?.targetOrder)?.order_no || ''}，当前过渡期暂不支持创建指定订单账单。为避免误建为无目标账单，请放弃原草稿后重新创建常规账单。`,
                          `This draft targeted order ${(selectedTargetOrder ?? pendingRecovery?.targetOrder)?.order_no || ''}, but linked-order bills are currently unavailable. Discard this draft to create a regular standalone bill.`
                        )}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 bg-background text-xs"
                        disabled={submitting}
                        onClick={() => resetToFreshForm(true)}
                        data-testid="create-bill-discard-stale-target"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>{t('放弃并新建常规账单', 'Discard & Start Regular Bill')}</span>
                      </Button>
                    </AlertDescription>
                  </Alert>
                )}

                {error && (
                  <Alert variant="destructive" data-testid="create-bill-error">
                    <AlertDescription>{error}</AlertDescription>
                  </Alert>
                )}

                {!multiLineMode ? (
                  <div className="space-y-4">
                    <div className="space-y-1.5">
                      <Label htmlFor="bill-title">{t('品名', 'Item Name')}</Label>
                      <Input
                        id="bill-title"
                        value={items[0].title}
                        maxLength={200}
                        required
                        onChange={e => updateItem(0, 'title', e.target.value)}
                        placeholder="Custom Piece"
                        disabled={submitting}
                        data-testid="create-bill-title"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="bill-amount">{t('金额 (USD)', 'Amount (USD)')}</Label>
                      <Input
                        id="bill-amount"
                        type="text"
                        inputMode="decimal"
                        required
                        value={items[0].unit_price}
                        onChange={e => updateItem(0, 'unit_price', e.target.value)}
                        placeholder="0.00"
                        disabled={submitting}
                        className="tabular-nums"
                        data-testid="create-bill-amount"
                      />
                      <p className="text-[11px] text-muted-foreground">
                        {t('范围 $0.01 – $1,000,000.00，最多两位小数', 'Range $0.01 – $1,000,000.00, max 2 decimals')}
                      </p>
                    </div>

                    <div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleAddLineItem}
                        disabled={submitting}
                        data-testid="create-bill-add-line"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>{t('添加明细行', 'Add Line Item')}</span>
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3" data-testid="create-bill-multiline">
                    <div className="flex items-center justify-between">
                      <Label>
                        {t(
                          `账单明细 (${items.length}/${MAX_MANUAL_INVOICE_ITEMS})`,
                          `Line Items (${items.length}/${MAX_MANUAL_INVOICE_ITEMS})`
                        )}
                      </Label>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={handleAddLineItem}
                        disabled={submitting || items.length >= MAX_MANUAL_INVOICE_ITEMS}
                        data-testid="create-bill-add-line"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        <span>{t('添加明细行', 'Add Row')}</span>
                      </Button>
                    </div>

                    <div className="space-y-2.5">
                      {items.map((row, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg border border-[#E5E2DC] dark:border-border bg-[#F7F6F3]/60 dark:bg-muted/30 p-3 space-y-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-medium text-muted-foreground tabular-nums">
                              #{idx + 1}
                            </span>
                            {items.length > 1 && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-6 px-1.5 text-muted-foreground hover:text-destructive"
                                onClick={() => handleRemoveLineItem(idx)}
                                disabled={submitting}
                                aria-label={t('移除此行', 'Remove row')}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            )}
                          </div>
                          <Input
                            value={row.title}
                            maxLength={200}
                            required
                            onChange={e => updateItem(idx, 'title', e.target.value)}
                            placeholder={t('商品或服务名称（≤200字）', 'Item title (≤200 chars)')}
                            disabled={submitting}
                            className="bg-background"
                            data-testid={`create-bill-line-title-${idx}`}
                          />
                          <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-1">
                              <Label className="text-[11px] text-muted-foreground">
                                {t('单价 (USD)', 'Unit Price (USD)')}
                              </Label>
                              <Input
                                type="text"
                                inputMode="decimal"
                                required
                                value={row.unit_price}
                                onChange={e => updateItem(idx, 'unit_price', e.target.value)}
                                placeholder="0.00"
                                disabled={submitting}
                                className="bg-background tabular-nums"
                                data-testid={`create-bill-line-price-${idx}`}
                              />
                            </div>
                            <div className="space-y-1">
                              <Label className="text-[11px] text-muted-foreground">
                                {t('数量', 'Qty')}
                              </Label>
                              <Input
                                type="number"
                                min={1}
                                max={1000}
                                step={1}
                                required
                                value={row.quantity}
                                onChange={e => updateItem(idx, 'quantity', e.target.value)}
                                disabled={submitting}
                                className="bg-background tabular-nums"
                                data-testid={`create-bill-line-qty-${idx}`}
                              />
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="flex items-center justify-between rounded-lg border border-[#E5E2DC] dark:border-border bg-background px-3.5 py-2.5 text-sm">
                      <span className="text-muted-foreground">{t('预计总额', 'Estimated Total')}</span>
                      <span
                        className="font-semibold text-foreground tabular-nums"
                        data-testid="create-bill-live-total"
                      >
                        {formatMoney(liveTotalCents, 'usd')}
                      </span>
                    </div>
                  </div>
                )}

                <Separator />

                {/* Optional Target Product Order Selector (hidden when custom order mutations disabled) */}
                {customOrderMutationsEnabled && (permissions.canAccessUnifiedOrders || selectedTargetOrder) ? (
                  <div className="space-y-2" data-testid="create-bill-target-order-section">
                    <div className="flex items-center justify-between gap-2">
                      <Label htmlFor="create-bill-target-order-search">
                        {t('关联产品订单', 'Link Product Order')}{' '}
                        <span className="text-xs font-normal text-muted-foreground">
                          ({t('可选', 'optional')})
                        </span>
                      </Label>
                      {selectedTargetOrder ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                          disabled={submitting}
                          onClick={() => {
                            setSelectedTargetOrder(null)
                            setTargetOrderPickerOpen(false)
                            setError(null)
                          }}
                          data-testid="create-bill-clear-target-order"
                        >
                          <X className="h-3 w-3" />
                          <span>{t('一键清空', 'Clear')}</span>
                        </Button>
                      ) : permissions.canAccessUnifiedOrders && !targetOrderPickerOpen ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 px-2.5 text-xs"
                          disabled={submitting}
                          onClick={() => setTargetOrderPickerOpen(true)}
                          data-testid="create-bill-open-target-order-picker"
                        >
                          <Link2 className="h-3 w-3" />
                          <span>{t('选择产品订单', 'Select Order')}</span>
                        </Button>
                      ) : null}
                    </div>

                    {selectedTargetOrder ? (
                      <div
                        className="flex items-center justify-between gap-2 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2.5 dark:border-border dark:bg-muted/40"
                        data-testid="create-bill-selected-target-order"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded bg-[#0B0B0B] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white dark:bg-primary dark:text-primary-foreground">
                              {selectedTargetOrder.order_no}
                            </span>
                            {selectedTargetOrder.customer_no && (
                              <span className="font-mono text-[11px] text-muted-foreground">
                                {selectedTargetOrder.customer_no}
                              </span>
                            )}
                          </div>
                          {selectedTargetOrder.title && (
                            <div className="truncate text-xs text-foreground">
                              {selectedTargetOrder.title}
                            </div>
                          )}
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 px-2 text-xs bg-background shrink-0"
                          disabled={submitting}
                          onClick={() => {
                            setSelectedTargetOrder(null)
                            setTargetOrderPickerOpen(true)
                          }}
                          data-testid="create-bill-change-target-order"
                        >
                          {t('更换', 'Change')}
                        </Button>
                      </div>
                    ) : targetOrderPickerOpen && permissions.canAccessUnifiedOrders ? (
                      <div className="space-y-2 rounded-lg border border-[#E5E2DC] bg-[#F7F6F3]/60 p-2.5 dark:border-border dark:bg-muted/30">
                        <div className="relative">
                          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                          <Input
                            id="create-bill-target-order-search"
                            value={targetOrderQuery}
                            onChange={e => setTargetOrderQuery(e.target.value)}
                            placeholder={t(
                              '按 CD 单号 / 客户号 / 标题搜索',
                              'Search by CD order #, customer #, or title'
                            )}
                            className="h-8 bg-background pl-8 pr-8 text-xs"
                            disabled={submitting}
                            data-testid="create-bill-target-order-search"
                          />
                          {targetOrderQuery && (
                            <button
                              type="button"
                              onClick={() => setTargetOrderQuery('')}
                              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground cursor-pointer"
                              aria-label={t('清空', 'Clear')}
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>

                        {targetOrderSearchError ? (
                          <div className="text-xs text-red-600">{targetOrderSearchError}</div>
                        ) : (
                          <div className="max-h-36 overflow-y-auto rounded-md border border-[#E5E2DC] bg-background divide-y divide-border dark:border-border">
                            {searchingTargetOrders ? (
                              <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                <span>{t('检索订单中...', 'Searching orders...')}</span>
                              </div>
                            ) : targetOrderResults.length === 0 ? (
                              <div className="px-3 py-2 text-xs text-muted-foreground">
                                {t('未找到可选产品订单', 'No eligible orders found')}
                              </div>
                            ) : (
                              targetOrderResults.map(order => (
                                <button
                                  key={order.id}
                                  type="button"
                                  disabled={submitting}
                                  onClick={() => {
                                    setSelectedTargetOrder({
                                      id: order.id,
                                      order_no: order.order_no,
                                      title: order.title,
                                      customer_no: order.customer_no,
                                    })
                                    setTargetOrderPickerOpen(false)
                                    setError(null)
                                  }}
                                  data-testid={`create-bill-pick-order-${order.order_no}`}
                                  className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:bg-[#F7F6F3] dark:hover:bg-muted/50 cursor-pointer"
                                >
                                  <div className="min-w-0 flex items-center gap-1.5">
                                    <span className="font-mono font-semibold text-foreground shrink-0">
                                      {order.order_no}
                                    </span>
                                    <Badge variant="outline" className="text-[10px] px-1.5 py-0 shrink-0">
                                      {translateFulfillmentMode(order.fulfillment_mode, locale)}
                                    </Badge>
                                    <span className="truncate text-muted-foreground">
                                      {order.title}
                                    </span>
                                  </div>
                                  {order.customer_no && (
                                    <span className="font-mono text-[11px] text-muted-foreground shrink-0">
                                      {order.customer_no}
                                    </span>
                                  )}
                                </button>
                              ))
                            )}
                          </div>
                        )}
                      </div>
                    ) : null}

                    <p className="text-[11px] text-muted-foreground">
                      {selectedTargetOrder
                        ? t(
                            '付款成功后将自动入账到该产品订单；也可点击「一键清空」改为不指定订单，收款后事后分配。',
                            'Payment will be automatically allocated to this order once paid, or clear to allocate later.'
                          )
                        : t(
                            '不指定订单时，客户付款后可在账单详情中事后分配至 1 笔或多笔产品订单。',
                            'Leave unassigned to allocate this payment to one or more orders after payment.'
                          )}
                    </p>
                  </div>
                ) : null}

                <div className="space-y-1.5">
                  <Label htmlFor="bill-email">
                    {t('客户邮箱', 'Customer Email')}{' '}
                    <span className="text-xs font-normal text-muted-foreground">
                      ({t('选填', 'optional')})
                    </span>
                  </Label>
                  <Input
                    id="bill-email"
                    type="email"
                    maxLength={254}
                    value={email}
                    onChange={e => {
                      setEmail(e.target.value)
                      setError(null)
                    }}
                    placeholder="customer@example.com"
                    disabled={submitting}
                    data-testid="create-bill-email"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    {t('留空仅生成支付链接，不发送邮件', 'Leave blank to generate a payment link only without sending email')}
                  </p>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="bill-note">
                    {t('客户可见备注', 'Customer Note')}{' '}
                    <span className="text-xs font-normal text-muted-foreground">
                      ({t('选填', 'optional')})
                    </span>
                  </Label>
                  <Textarea
                    id="bill-note"
                    rows={3}
                    maxLength={MAX_MANUAL_INVOICE_NOTE_LENGTH}
                    value={note}
                    onChange={e => {
                      setNote(e.target.value)
                      setError(null)
                    }}
                    placeholder={t('展示在客户支付页面的说明（≤2000字）', 'Shown on customer payment page (≤2000 chars)')}
                    disabled={submitting}
                    data-testid="create-bill-note"
                  />
                </div>
              </form>
            )}
          </div>
        </ScrollArea>

        {!receipt && (
          <div className="flex items-center justify-end gap-2 border-t border-[#E5E2DC] dark:border-border bg-card px-6 py-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => handleSheetOpenChange(false)}
              disabled={submitting}
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="submit"
              form="create-payment-bill-form"
              disabled={submitting || hasBlockedStaleTargetDraft}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
              data-testid="create-bill-submit"
            >
              {submitting ? t('创建中...', 'Creating...') : t('创建支付账单', 'Create Payment Bill')}
            </Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}
