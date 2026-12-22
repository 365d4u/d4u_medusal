'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Ban,
  Calendar,
  Check,
  Copy,
  FileText,
  Mail,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type {
  LegacyInvoiceRecord,
  ManualInvoiceDetailResponse,
  ManualInvoiceSummary,
} from '@/lib/admin-types'
import { formatDateTime, formatMajorMoney, formatMoney, parseMajorToCents } from '@/lib/format'
import { formatBillNumber, translateBillGateway } from '@/lib/payment-bills-helpers'
import {
  canChangeManualInvoice,
  generateLowercaseUuid,
  getTodayBeijingDate,
  invoiceContactConflictMessage,
  MAX_MANUAL_INVOICE_ITEMS,
  MAX_MANUAL_INVOICE_NOTE_LENGTH,
  MAX_MANUAL_INVOICE_TOTAL_CENTS,
  translateManualInvoiceStatus,
  validateManualInvoiceDraft,
  type ManualInvoiceDraftItem,
} from '@/lib/shipping-bills-helpers'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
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
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { StatusDotPill } from '@/components/orders/order-visuals'

const PAGE_SIZE = 20

const EMPTY_ITEM: ManualInvoiceDraftItem = {
  title: '',
  unit_price: '',
  quantity: '1',
  thumbnail: '',
}

function getInvoiceLink(inv: LegacyInvoiceRecord): string | null {
  if (inv.payment_url) return inv.payment_url
  if (inv.payment_path) return inv.payment_path
  return null
}

type TerminalStatus = 'canceled' | 'cancelled' | 'paid' | 'refunded'

function invoiceStatusTone(status: string): 'emerald' | 'amber' | 'zinc' | 'red' | 'blue' {
  if (status === 'failed') return 'red'
  if (status === 'on_hold') return 'blue'
  if (status === 'refunded') return 'zinc'
  if (status === 'paid' || status === 'approved') return 'emerald'
  if (status === 'canceled' || status === 'cancelled') return 'zinc'
  return 'amber'
}

export function ManualInvoicesTab() {
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()

  // Filters & list state
  const [dateFilter, setDateFilter] = React.useState(() => getTodayBeijingDate())
  const [paidOnly, setPaidOnly] = React.useState(false)
  const [searchInput, setSearchInput] = React.useState('')
  const [submittedSearch, setSubmittedSearch] = React.useState('')
  const [offset, setOffset] = React.useState(0)
  const [invoices, setInvoices] = React.useState<LegacyInvoiceRecord[]>([])
  const [count, setCount] = React.useState(0)
  const [summary, setSummary] = React.useState<ManualInvoiceSummary | null>(null)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const [copiedId, setCopiedId] = React.useState<string | null>(null)
  const listSeqRef = React.useRef(0)

  // Create Dialog state + stable Idempotency-Key per draft submission
  const [createOpen, setCreateOpen] = React.useState(false)
  const [draftItems, setDraftItems] = React.useState<ManualInvoiceDraftItem[]>([{ ...EMPTY_ITEM }])
  const [draftEmail, setDraftEmail] = React.useState('')
  const [draftNote, setDraftNote] = React.useState('')
  const [creating, setCreating] = React.useState(false)
  const [createError, setCreateError] = React.useState<string | null>(null)
  const createIdempRef = React.useRef<{ fingerprint: string; key: string } | null>(null)

  // Detail Sheet state with strict (openSessionSeq, display_id) + AbortController isolation (P0-1)
  const [selectedNumber, setSelectedNumber] = React.useState<string | null>(null)
  const [detail, setDetail] = React.useState<ManualInvoiceDetailResponse | null>(null)
  const [detailLoading, setDetailLoading] = React.useState(false)
  const [detailError, setDetailError] = React.useState<string | null>(null)
  const [detailRefreshError, setDetailRefreshError] = React.useState<string | null>(null)
  const detailSessionRef = React.useRef(0)
  const activeDisplayIdRef = React.useRef<string | null>(null)
  const detailAbortRef = React.useRef<AbortController | null>(null)

  // Contact edit state & P2-1 conflict refresh lock
  const [editEmail, setEditEmail] = React.useState('')
  const [editNote, setEditNote] = React.useState('')
  const [contactError, setContactError] = React.useState<string | null>(null)
  const [contactLockedByConflict, setContactLockedByConflict] = React.useState(false)
  const [contactRefreshError, setContactRefreshError] = React.useState<string | null>(null)

  // R3 P1 + P2: Per-invoice display_id write serialization & monotonic writeEpoch surviving Sheet close/reopen!
  type InvoiceWriteKind = 'save_contact' | 'resend' | 'void'
  interface InvoiceWriteCoord {
    inFlightKind: InvoiceWriteKind | null
    writeEpoch: number
    terminalStatus?: TerminalStatus
  }
  const mountedRef = React.useRef(true)
  const invoiceWriteCoordRef = React.useRef<Map<string, InvoiceWriteCoord>>(new Map())
  const [, setWriteCoordTick] = React.useState(0)

  const getInvoiceCoord = React.useCallback((displayId: string): InvoiceWriteCoord => {
    return invoiceWriteCoordRef.current.get(displayId) ?? { inFlightKind: null, writeEpoch: 0 }
  }, [])

  const beginInvoiceWrite = React.useCallback(
    (displayId: string, kind: InvoiceWriteKind): number | null => {
      const cur = invoiceWriteCoordRef.current.get(displayId) ?? { inFlightKind: null, writeEpoch: 0 }
      if (cur.inFlightKind !== null) return null
      if (cur.terminalStatus) return null
      const nextEpoch = cur.writeEpoch + 1
      invoiceWriteCoordRef.current.set(displayId, {
        inFlightKind: kind,
        writeEpoch: nextEpoch,
        terminalStatus: cur.terminalStatus,
      })
      if (mountedRef.current) setWriteCoordTick(t => t + 1)
      return nextEpoch
    },
    []
  )

  const markInvoiceTerminal = React.useCallback(
    (displayId: string, status: TerminalStatus) => {
      const cur = invoiceWriteCoordRef.current.get(displayId) ?? { inFlightKind: null, writeEpoch: 0 }
      invoiceWriteCoordRef.current.set(displayId, {
        ...cur,
        terminalStatus: status,
      })
      if (mountedRef.current) setWriteCoordTick(t => t + 1)
    },
    []
  )

  const finishInvoiceWrite = React.useCallback(
    (displayId: string, expectedEpoch: number, terminalStatus?: TerminalStatus) => {
      const cur = invoiceWriteCoordRef.current.get(displayId)
      if (!cur || cur.writeEpoch !== expectedEpoch) return
      invoiceWriteCoordRef.current.set(displayId, {
        inFlightKind: null,
        writeEpoch: cur.writeEpoch,
        terminalStatus: terminalStatus ?? cur.terminalStatus,
      })
      if (mountedRef.current) setWriteCoordTick(t => t + 1)
    },
    []
  )

  // Resend & immutable Void snapshot state (P0-1)
  const resendIdempRef = React.useRef<{ sig: string; key: string } | null>(null)
  const [voidSnapshot, setVoidSnapshot] = React.useState<{
    openSessionSeq: number
    displayId: string
    amount: number
    currencyCode: string
  } | null>(null)
  const [voidError, setVoidError] = React.useState<string | null>(null)

  const isActiveDetailSession = React.useCallback(
    (expectedSession: number, expectedDisplayId: string) =>
      expectedSession === detailSessionRef.current &&
      activeDisplayIdRef.current === expectedDisplayId,
    []
  )

  const closeDetailSheet = React.useCallback(() => {
    detailAbortRef.current?.abort()
    detailAbortRef.current = null
    detailSessionRef.current += 1
    activeDisplayIdRef.current = null
    setSelectedNumber(null)
    setDetail(null)
    setDetailLoading(false)
    setDetailError(null)
    setDetailRefreshError(null)
    setContactError(null)
    setContactLockedByConflict(false)
    setContactRefreshError(null)
    resendIdempRef.current = null
    setVoidSnapshot(null)
    setVoidError(null)
  }, [])

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      detailAbortRef.current?.abort()
      detailSessionRef.current += 1
      activeDisplayIdRef.current = null
    }
  }, [])

  const loadInvoices = React.useCallback(async () => {
    if (!permissions.canAccessManualInvoices) return
    const seq = ++listSeqRef.current
    setLoading(true)
    setError(null)
    try {
      const res = await adminApi.listManualInvoices({
        ...(submittedSearch ? { search: submittedSearch } : {}),
        ...(dateFilter ? { date: dateFilter } : {}),
        paid_only: paidOnly,
        limit: PAGE_SIZE,
        offset,
      })
      if (seq !== listSeqRef.current) return
      setInvoices(res.invoices || [])
      setCount(res.count ?? (res.invoices || []).length)
      setSummary(res.summary ?? null)
    } catch (err) {
      if (seq !== listSeqRef.current) return
      setInvoices([])
      setCount(0)
      setError(err instanceof Error ? err.message : t('加载人工账单失败', 'Failed to load invoices'))
    } finally {
      if (seq === listSeqRef.current) setLoading(false)
    }
  }, [permissions.canAccessManualInvoices, submittedSearch, dateFilter, paidOnly, offset, t])

  React.useEffect(() => {
    void loadInvoices()
  }, [loadInvoices])

  const loadInvoiceDetail = React.useCallback(
    async (
      invoiceNumber: string,
      expectedSession: number,
      opts?: { preserveExistingDetailOnError?: boolean }
    ): Promise<{ ok: boolean; aborted?: boolean; error?: string }> => {
      if (!isActiveDetailSession(expectedSession, invoiceNumber)) {
        return { ok: false, aborted: true }
      }
      detailAbortRef.current?.abort()
      const controller = new AbortController()
      detailAbortRef.current = controller

      setDetailLoading(true)
      setDetailError(null)
      setContactError(null)
      try {
        const res = await adminApi.getManualInvoiceDetail(invoiceNumber, controller.signal)
        if (controller.signal.aborted || !isActiveDetailSession(expectedSession, invoiceNumber)) {
          return { ok: false, aborted: true }
        }
        if (String(res.invoice.display_id) !== invoiceNumber) {
          const mismatchMsg = t('账单详情编号不匹配，已忽略响应', 'Invoice detail number mismatch')
          if (!opts?.preserveExistingDetailOnError) setDetailError(mismatchMsg)
          return { ok: false, error: mismatchMsg }
        }
        const coord = getInvoiceCoord(invoiceNumber)
        const status = res.invoice.status
        // A pending payment may still fail. Only remember states that permanently close the link.
        if (status === 'refunded' || status === 'paid' || status === 'canceled' || status === 'cancelled') {
          markInvoiceTerminal(invoiceNumber, status)
        }
        const normalizedRes =
          coord.terminalStatus && canChangeManualInvoice(status)
            ? { ...res, invoice: { ...res.invoice, status: coord.terminalStatus } }
            : res
        setDetail(normalizedRes)
        setEditEmail(normalizedRes.invoice.invoice_email ?? '')
        setEditNote(normalizedRes.invoice.note ?? '')
        setContactLockedByConflict(false)
        setContactRefreshError(null)
        setDetailRefreshError(null)
        return { ok: true }
      } catch (err) {
        if (controller.signal.aborted || !isActiveDetailSession(expectedSession, invoiceNumber)) {
          return { ok: false, aborted: true }
        }
        const msg =
          err instanceof Error ? err.message : t('加载账单详情失败', 'Failed to load invoice detail')
        if (!opts?.preserveExistingDetailOnError) {
          setDetailError(msg)
        }
        return { ok: false, error: msg }
      } finally {
        if (isActiveDetailSession(expectedSession, invoiceNumber)) {
          setDetailLoading(false)
        }
      }
    },
    [getInvoiceCoord, isActiveDetailSession, markInvoiceTerminal, t]
  )

  const openDetail = (inv: LegacyInvoiceRecord) => {
    const num = String(inv.display_id)
    detailAbortRef.current?.abort()
    detailAbortRef.current = null
    const session = ++detailSessionRef.current
    activeDisplayIdRef.current = num
    setSelectedNumber(num)
    setDetail(null)
    setDetailError(null)
    setDetailRefreshError(null)
    setContactError(null)
    setContactLockedByConflict(false)
    setContactRefreshError(null)
    setVoidSnapshot(null)
    setVoidError(null)
    resendIdempRef.current = null
    void loadInvoiceDetail(num, session)
  }

  const handleCopy = async (id: string, url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      setCopiedId(id)
      toast.success(t('账单支付链接已复制', 'Invoice link copied'))
      setTimeout(() => setCopiedId(prev => (prev === id ? null : prev)), 2000)
    } catch {
      toast.info(url)
    }
  }

  // Create Dialog helpers
  const resetCreateForm = () => {
    setDraftItems([{ ...EMPTY_ITEM }])
    setDraftEmail('')
    setDraftNote('')
    setCreateError(null)
    createIdempRef.current = null
  }

  const openCreateDialog = () => {
    resetCreateForm()
    setCreateOpen(true)
  }

  const updateDraftItem = (idx: number, field: keyof ManualInvoiceDraftItem, val: string) => {
    setDraftItems(prev => prev.map((row, i) => (i === idx ? { ...row, [field]: val } : row)))
  }

  const addDraftItem = () => {
    if (draftItems.length >= MAX_MANUAL_INVOICE_ITEMS) return
    setDraftItems(prev => [...prev, { ...EMPTY_ITEM }])
  }

  const removeDraftItem = (idx: number) => {
    if (draftItems.length <= 1) return
    setDraftItems(prev => prev.filter((_, i) => i !== idx))
  }

  const liveTotalCents = React.useMemo(() => {
    let total = 0
    for (const row of draftItems) {
      const unitCents = parseMajorToCents(row.unit_price, { maxCents: MAX_MANUAL_INVOICE_TOTAL_CENTS })
      const qty = Number(row.quantity.trim())
      if (unitCents !== null && Number.isInteger(qty) && qty >= 1 && qty <= 1000) {
        total += unitCents * qty
      }
    }
    return total
  }, [draftItems])

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const check = validateManualInvoiceDraft(
      { items: draftItems, email: draftEmail, note: draftNote },
      locale
    )
    if (!check.ok) {
      setCreateError(check.error)
      return
    }

    const fingerprint = JSON.stringify(check.payload)
    let idempotencyKey: string
    if (createIdempRef.current && createIdempRef.current.fingerprint === fingerprint) {
      idempotencyKey = createIdempRef.current.key
    } else {
      idempotencyKey = generateLowercaseUuid()
      createIdempRef.current = { fingerprint, key: idempotencyKey }
    }

    setCreating(true)
    setCreateError(null)
    try {
      const { invoice } = await adminApi.createManualInvoice(check.payload, idempotencyKey)
      createIdempRef.current = null
      const number = formatBillNumber('medusa_invoice', invoice.display_id)
      toast.success(t(`已创建人工账单 ${number}`, `Created invoice ${number}`))
      setCreateOpen(false)
      resetCreateForm()
      setOffset(0)
      await loadInvoices()
      openDetail(invoice)
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : t('创建账单失败', 'Failed to create invoice'))
    } finally {
      setCreating(false)
    }
  }

  const handleSaveContact = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!detail || !selectedNumber || contactLockedByConflict || !canChangeManualInvoice(detail.invoice.status)) return
    const targetNumber = selectedNumber
    if (String(detail.invoice.display_id) !== targetNumber) return
    const writeEpoch = beginInvoiceWrite(targetNumber, 'save_contact')
    if (writeEpoch === null) return

    const version = Number(detail.invoice.contact_version ?? 0)
    const emailPayload = editEmail.trim()
    const notePayload = editNote.trim()
    setContactError(null)
    setContactRefreshError(null)
    try {
      const { invoice } = await adminApi.updateManualInvoiceContact(targetNumber, {
        email: emailPayload,
        note: notePayload,
        contact_version: version,
      })
      void loadInvoices()
      if (!mountedRef.current) return
      const curCoord = getInvoiceCoord(targetNumber)
      // R3 P2: Never allow a stale writeEpoch or non-terminal save response to overwrite a canceled/paid invoice!
      if (curCoord.writeEpoch !== writeEpoch || curCoord.terminalStatus) {
        return
      }
      if (activeDisplayIdRef.current !== targetNumber) return
      toast.success(t('账单收件邮箱与备注已更新', 'Invoice contact updated'))
      resendIdempRef.current = null
      setDetail(prev => {
        if (!prev || String(prev.invoice.display_id) !== targetNumber) return prev
        if (!canChangeManualInvoice(prev.invoice.status)) return prev
        return { ...prev, invoice: { ...prev.invoice, ...invoice } }
      })
      setEditEmail(invoice.invoice_email ?? '')
      setEditNote(invoice.note ?? '')
      // Refresh full detail (including if Sheet was closed & reopened during in-flight save) BEFORE unlocking!
      await loadInvoiceDetail(targetNumber, detailSessionRef.current, {
        preserveExistingDetailOnError: true,
      })
    } catch (err) {
      if (!mountedRef.current) return
      const curCoord = getInvoiceCoord(targetNumber)
      if (curCoord.writeEpoch !== writeEpoch || activeDisplayIdRef.current !== targetNumber) return
      const conflictMessage = invoiceContactConflictMessage(err, locale)
      if (conflictMessage) {
        setContactLockedByConflict(true)
        toast.warning(conflictMessage)
        void loadInvoices()
        const currentSession = detailSessionRef.current
        const refreshRes = await loadInvoiceDetail(targetNumber, currentSession, {
          preserveExistingDetailOnError: true,
        })
        if (!isActiveDetailSession(currentSession, targetNumber)) return
        if (!refreshRes.ok && !refreshRes.aborted) {
          const errMsg =
            refreshRes.error ||
            t('刷新账单失败，请重试。刷新前无法修改账单。', 'Could not refresh the invoice. Retry to see the latest details.')
          setContactRefreshError(errMsg)
          toast.error(errMsg)
        }
      } else {
        setContactError(err instanceof Error ? err.message : t('保存失败', 'Update failed'))
      }
    } finally {
      finishInvoiceWrite(targetNumber, writeEpoch)
    }
  }

  const handleRetryConflictRefresh = async () => {
    if (!selectedNumber) return
    const session = detailSessionRef.current
    const targetNumber = selectedNumber
    const refreshRes = await loadInvoiceDetail(targetNumber, session, {
      preserveExistingDetailOnError: true,
    })
    if (!isActiveDetailSession(session, targetNumber)) return
    if (refreshRes.ok) {
      toast.success(t('已刷新最新账单数据。', 'Invoice details refreshed.'))
    } else if (!refreshRes.aborted) {
      setContactRefreshError(
        refreshRes.error || t('刷新失败，请重试', 'Refresh failed, please retry')
      )
    }
  }

  const handleRetryDetailRefresh = async () => {
    if (!selectedNumber) return
    const session = detailSessionRef.current
    const targetNumber = selectedNumber
    const refreshRes = await loadInvoiceDetail(targetNumber, session, {
      preserveExistingDetailOnError: true,
    })
    if (!isActiveDetailSession(session, targetNumber)) return
    if (refreshRes.ok) {
      toast.success(t('已刷新最新账单详情', 'Refreshed latest invoice details'))
    } else if (!refreshRes.aborted) {
      setDetailRefreshError(
        refreshRes.error || t('刷新账单详情失败，请重试', 'Failed to refresh invoice detail, please retry')
      )
    }
  }

  const handleResendEmail = async () => {
    if (!detail || !selectedNumber || contactLockedByConflict || !canChangeManualInvoice(detail.invoice.status)) return
    const targetNumber = selectedNumber
    if (String(detail.invoice.display_id) !== targetNumber) return
    const recipient = (detail.invoice.invoice_email || '').trim()
    // R2/R3 P1: Never resend while email input has unsaved changes or any write is in flight (even across reopen)!
    if (!recipient || editEmail.trim() !== recipient) return
    const writeEpoch = beginInvoiceWrite(targetNumber, 'resend')
    if (writeEpoch === null) return

    const session = detailSessionRef.current
    const sig = `${targetNumber}:${recipient}:${detail.invoice.contact_version ?? 0}`
    let idempotencyKey: string
    if (resendIdempRef.current && resendIdempRef.current.sig === sig) {
      idempotencyKey = resendIdempRef.current.key
    } else {
      idempotencyKey = generateLowercaseUuid()
      resendIdempRef.current = { sig, key: idempotencyKey }
    }

    try {
      await adminApi.resendManualInvoiceEmail(targetNumber, idempotencyKey)
      if (!mountedRef.current || activeDisplayIdRef.current !== targetNumber) return
      resendIdempRef.current = null
      toast.success(t(`已加入重发队列 (${recipient})`, `Resend queued for ${recipient}`))
      const refreshRes = await loadInvoiceDetail(targetNumber, detailSessionRef.current, {
        preserveExistingDetailOnError: true,
      })
      if (!isActiveDetailSession(session, targetNumber)) return
      if (!refreshRes.ok && !refreshRes.aborted) {
        setDetailRefreshError(
          refreshRes.error ||
            t('重发已提交，但刷新最新详情失败，请重试。', 'Resend queued, but refreshing detail failed. Please retry.')
        )
      }
    } catch (err) {
      if (!mountedRef.current || activeDisplayIdRef.current !== targetNumber) return
      toast.error(err instanceof Error ? err.message : t('重发邮件失败', 'Resend failed'))
    } finally {
      finishInvoiceWrite(targetNumber, writeEpoch)
    }
  }

  const handleOpenVoidDialog = () => {
    if (!detail || !selectedNumber || contactLockedByConflict) return
    const displayId = String(detail.invoice.display_id)
    const coord = getInvoiceCoord(displayId)
    if (
      displayId !== selectedNumber ||
      !canChangeManualInvoice(detail.invoice.status) ||
      coord.inFlightKind !== null ||
      coord.terminalStatus
    ) {
      return
    }
    setVoidError(null)
    setVoidSnapshot({
      openSessionSeq: detailSessionRef.current,
      displayId,
      amount: detail.invoice.amount,
      currencyCode: detail.invoice.currency_code,
    })
  }

  const handleConfirmVoid = async () => {
    if (!voidSnapshot) return
    const { openSessionSeq, displayId } = voidSnapshot
    // P0-1: Strict verification that active session, active displayId, and rendered detail all match the immutable confirmation snapshot!
    if (
      !isActiveDetailSession(openSessionSeq, displayId) ||
      !detail ||
      contactLockedByConflict ||
      !canChangeManualInvoice(detail.invoice.status) ||
      String(detail.invoice.display_id) !== displayId
    ) {
      setVoidSnapshot(null)
      toast.error(t('账单会话已变更，已取消作废操作', 'Invoice context changed; void cancelled'))
      return
    }
    const writeEpoch = beginInvoiceWrite(displayId, 'void')
    if (writeEpoch === null) {
      toast.error(
        t('当前账单有正在进行的操作，请稍候完成后再试', 'Another action is in progress for this invoice')
      )
      return
    }
    setVoidError(null)
    let markedCanceled = false
    try {
      const { invoice } = await adminApi.voidManualInvoice(displayId)
      markedCanceled = true
      markInvoiceTerminal(displayId, 'canceled')
      void loadInvoices()
      if (!mountedRef.current || activeDisplayIdRef.current !== displayId) return
      // R2/R3 P2: Apply returned canceled invoice state IMMEDIATELY so status & Void button update even if detail GET returns 503!
      setDetail(prev =>
        prev && String(prev.invoice.display_id) === displayId
          ? { ...prev, invoice: { ...prev.invoice, ...invoice, status: 'canceled' } }
          : prev
      )
      setVoidSnapshot(null)
      setContactLockedByConflict(false)
      setContactRefreshError(null)
      setDetailRefreshError(null)
      const number = formatBillNumber('medusa_invoice', invoice.display_id)
      toast.success(t(`已作废账单 ${number}`, `Voided invoice ${number}`))
      const refreshRes = await loadInvoiceDetail(displayId, detailSessionRef.current, {
        preserveExistingDetailOnError: true,
      })
      if (!mountedRef.current || activeDisplayIdRef.current !== displayId) return
      if (!refreshRes.ok && !refreshRes.aborted) {
        setDetailRefreshError(
          refreshRes.error ||
            t(
              '账单已作废，但刷新完整详情失败，请点击重试。',
              'Invoice voided, but refreshing full detail failed. Please retry.'
            )
        )
      }
    } catch (err) {
      if (mountedRef.current && isActiveDetailSession(openSessionSeq, displayId)) {
        setVoidError(err instanceof Error ? err.message : t('作废失败', 'Void failed'))
      }
    } finally {
      finishInvoiceWrite(displayId, writeEpoch, markedCanceled ? 'canceled' : undefined)
    }
  }

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setOffset(0)
    setSubmittedSearch(searchInput.trim().replace(/^INV-(?=\d+$)/i, ''))
  }

  if (!permissions.canAccessManualInvoices) return null

  const detailInvoice =
    detail && selectedNumber && String(detail.invoice.display_id) === selectedNumber
      ? detail.invoice
      : null
  const activeWriteCoord = selectedNumber ? getInvoiceCoord(selectedNumber) : null
  const invoiceWriteInFlight =
    activeWriteCoord !== null && activeWriteCoord.inFlightKind !== null
  const savingContact = activeWriteCoord?.inFlightKind === 'save_contact'
  const resending = activeWriteCoord?.inFlightKind === 'resend'
  const voiding = activeWriteCoord?.inFlightKind === 'void'
  const detailLink = detailInvoice ? getInvoiceLink(detailInvoice) : null
  const canEditDetail =
    detailInvoice && canChangeManualInvoice(detailInvoice.status) && !activeWriteCoord?.terminalStatus &&
    permissions.canCreateManualInvoices

  return (
    <div className="space-y-4" data-testid="manual-invoices-tab-panel">
      {/* Compact Summary Strip + Filter Toolbar */}
      <Card>
        <CardContent className="p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div
              className="flex flex-wrap items-center gap-4 text-xs"
              data-testid="manual-invoices-summary-strip"
            >
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <Calendar className="h-3.5 w-3.5" />
                <span className="tabular-nums font-medium text-foreground">
                  {summary?.date || dateFilter}
                </span>
                <Badge variant="muted" className="text-[10px]">
                  {summary?.time_zone || 'Asia/Shanghai'}
                </Badge>
              </div>
              <div className="tabular-nums">
                <span className="text-muted-foreground">{t('当日已付笔数：', 'Paid Count: ')}</span>
                <span className="font-semibold text-foreground" data-testid="manual-invoices-paid-count">
                  {summary ? summary.paid_count : '—'}
                </span>
              </div>
              <div className="tabular-nums">
                <span className="text-muted-foreground">{t('当日已付总额：', 'Paid Total: ')}</span>
                <span
                  className="font-semibold text-emerald-700 dark:text-emerald-400"
                  data-testid="manual-invoices-paid-total"
                >
                  {summary ? formatMajorMoney(summary.total, summary.currency_code) : '—'}
                </span>
              </div>
            </div>

            {permissions.canCreateManualInvoices && (
              <Button
                type="button"
                size="sm"
                className="h-9 bg-primary hover:bg-primary/90 text-primary-foreground"
                onClick={openCreateDialog}
                data-testid="manual-invoices-new-btn"
              >
                <Plus className="h-4 w-4" />
                <span>{t('新建人工账单', 'New Manual Invoice')}</span>
              </Button>
            )}
          </div>

          <Separator />

          <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px] max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={e => setSearchInput(e.target.value)}
                placeholder={t('输入完整账单号（如 INV-200169）或订单 ID', 'Invoice number (e.g. INV-200169) or order ID')}
                className="pl-8 h-9 text-xs"
                data-testid="manual-invoices-search-input"
              />
            </div>

            <Input
              type="date"
              value={dateFilter}
              onChange={e => {
                setDateFilter(e.target.value)
                setOffset(0)
              }}
              className="w-[150px] h-9 text-xs tabular-nums"
              data-testid="manual-invoices-date-input"
            />

            <label className="flex items-center gap-1.5 text-xs text-foreground cursor-pointer select-none px-1">
              <Checkbox
                checked={paidOnly}
                onCheckedChange={c => {
                  setPaidOnly(c === true)
                  setOffset(0)
                }}
                data-testid="manual-invoices-paid-only-checkbox"
              />
              <span>{t('仅看当日已付', 'Paid on date only')}</span>
            </label>

            <Button type="submit" variant="outline" size="sm" className="h-9">
              {t('查询', 'Search')}
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-9"
              onClick={() => void loadInvoices()}
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Invoices Table */}
      <Card className="overflow-hidden">
        <CardContent className="p-0">
          {loading ? (
            <div className="p-5 space-y-2.5">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </div>
          ) : error ? (
            <div className="p-6 text-center text-xs text-red-700 dark:text-red-300 space-y-2">
              <div className="flex items-center justify-center gap-1.5">
                <AlertTriangle className="h-4 w-4" />
                <span>{error}</span>
              </div>
              <Button variant="outline" size="sm" onClick={() => void loadInvoices()}>
                {t('重试', 'Retry')}
              </Button>
            </div>
          ) : invoices.length === 0 ? (
            <div className="p-10 text-center text-xs text-muted-foreground">
              {t('暂无人工账单记录', 'No manual invoices found')}
            </div>
          ) : (
            <Table data-testid="manual-invoices-table">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('账单编号', 'Invoice #')}</TableHead>
                  <TableHead>{t('明细摘要', 'Items')}</TableHead>
                  <TableHead>{t('金额', 'Amount')}</TableHead>
                  <TableHead>{t('状态', 'Status')}</TableHead>
                  <TableHead>{t('收件 / 付款邮箱', 'Recipient / Payer')}</TableHead>
                  <TableHead>{t('创建时间', 'Created')}</TableHead>
                  <TableHead className="text-right">{t('操作', 'Actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invoices.map(inv => {
                  const link = getInvoiceLink(inv)
                  const recipient = inv.invoice_email || ''
                  const payer = inv.email || ''
                  return (
                    <TableRow
                      key={inv.id}
                      onClick={() => openDetail(inv)}
                      className="cursor-pointer"
                      data-testid={`manual-invoice-row-${inv.display_id}`}
                    >
                      <TableCell className="font-semibold tabular-nums">
                        {formatBillNumber('medusa_invoice', inv.display_id)}
                      </TableCell>
                      <TableCell className="text-xs max-w-[240px] truncate">
                        {inv.items?.map(i => `${i.title} × ${i.quantity}`).join(', ') || '—'}
                      </TableCell>
                      <TableCell className="font-semibold tabular-nums text-xs">
                        {formatMajorMoney(inv.amount, inv.currency_code)}
                      </TableCell>
                      <TableCell>
                        <StatusDotPill
                          tone={invoiceStatusTone(inv.status)}
                          label={translateManualInvoiceStatus(inv.status, locale, inv.payment_reason)}
                        />
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        <div className="truncate max-w-[200px]">
                          {recipient || payer || '—'}
                        </div>
                        {recipient && payer && recipient !== payer && (
                          <div className="text-[11px] text-muted-foreground/80 truncate max-w-[200px]">
                            {t('付款人', 'Payer')}: {payer}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground tabular-nums">
                        {formatDateTime(inv.created_at, locale)}
                      </TableCell>
                      <TableCell
                        className="text-right"
                        onClick={e => e.stopPropagation()}
                      >
                        <div className="flex items-center justify-end gap-1.5">
                          {link && (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => void handleCopy(inv.id, link)}
                              data-testid={`manual-invoice-copy-${inv.display_id}`}
                            >
                              {copiedId === inv.id ? (
                                <Check className="h-3.5 w-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                              <span>{t('复制链接', 'Copy Link')}</span>
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}

          <div className="flex items-center justify-between border-t border-border px-4 py-3 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {t(`共 ${count} 条人工账单`, `${count} manual invoices`)}
            </span>
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={offset === 0 || loading}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                {t('上一页', 'Prev')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={offset + PAGE_SIZE >= count || loading}
                onClick={() => setOffset(offset + PAGE_SIZE)}
              >
                {t('下一页', 'Next')}
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Create Manual Invoice Dialog */}
      <Dialog open={createOpen} onOpenChange={open => !creating && setCreateOpen(open)}>
        <DialogContent
          className="sm:max-w-2xl max-h-[90vh] flex flex-col p-0"
          data-testid="create-manual-invoice-dialog"
        >
          <DialogHeader className="px-6 pt-6 pb-2">
            <DialogTitle className="flex items-center gap-2">
              <FileText className="h-4 w-4 text-muted-foreground" />
              <span>{t('新建人工支付账单', 'Create Manual Invoice')}</span>
            </DialogTitle>
            <DialogDescription>
              {t('USD 结算 · 1–30 项明细 · 总额上限 $1,000,000', 'USD · 1–30 line items · Max $1,000,000')}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateSubmit} className="flex flex-col min-h-0 flex-1">
            <ScrollArea className="flex-1 px-6 py-2">
              <div className="space-y-4">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <Label>{t('账单明细 *', 'Line Items *')} ({draftItems.length}/{MAX_MANUAL_INVOICE_ITEMS})</Label>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={draftItems.length >= MAX_MANUAL_INVOICE_ITEMS}
                      onClick={addDraftItem}
                      data-testid="manual-invoice-add-item-btn"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{t('添加明细', 'Add Item')}</span>
                    </Button>
                  </div>

                  {draftItems.map((item, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-border bg-muted/30 p-3 space-y-2.5"
                      data-testid={`manual-invoice-item-row-${idx}`}
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                        <div className="sm:col-span-6 space-y-1">
                          <Label className="text-[11px]">{t('项目名称 *', 'Title *')}</Label>
                          <Input
                            value={item.title}
                            onChange={e => updateDraftItem(idx, 'title', e.target.value)}
                            maxLength={200}
                            placeholder={t('例如：18K 金定制链扣加急费', 'e.g. 18K Clasp Upgrade')}
                            className="h-8 text-xs"
                            data-testid={`manual-invoice-item-title-${idx}`}
                          />
                        </div>
                        <div className="sm:col-span-3 space-y-1">
                          <Label className="text-[11px]">{t('单价 (USD) *', 'Unit Price (USD) *')}</Label>
                          <Input
                            value={item.unit_price}
                            onChange={e => updateDraftItem(idx, 'unit_price', e.target.value)}
                            placeholder="120.00"
                            className="h-8 text-xs tabular-nums"
                            data-testid={`manual-invoice-item-price-${idx}`}
                          />
                        </div>
                        <div className="sm:col-span-2 space-y-1">
                          <Label className="text-[11px]">{t('数量 *', 'Qty *')}</Label>
                          <Input
                            value={item.quantity}
                            onChange={e => updateDraftItem(idx, 'quantity', e.target.value)}
                            placeholder="1"
                            className="h-8 text-xs tabular-nums"
                            data-testid={`manual-invoice-item-qty-${idx}`}
                          />
                        </div>
                        <div className="sm:col-span-1 flex justify-end">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={draftItems.length <= 1}
                            onClick={() => removeDraftItem(idx)}
                            className="h-8 w-8 p-0 text-muted-foreground hover:text-red-600"
                            aria-label={t('删除明细', 'Remove item')}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px]">
                          {t('缩略图 HTTPS 链接（选填）', 'Thumbnail HTTPS URL (Optional)')}
                        </Label>
                        <Input
                          value={item.thumbnail}
                          onChange={e => updateDraftItem(idx, 'thumbnail', e.target.value)}
                          placeholder="https://..."
                          className="h-8 text-xs font-mono"
                          data-testid={`manual-invoice-item-thumb-${idx}`}
                        />
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-between rounded-lg border border-border bg-muted/40 px-4 py-2.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t('账单合计 (USD)', 'Invoice Total (USD)')}
                  </span>
                  <span
                    className={
                      liveTotalCents > MAX_MANUAL_INVOICE_TOTAL_CENTS
                        ? 'text-lg font-bold tabular-nums text-red-600 dark:text-red-400'
                        : 'text-lg font-bold tabular-nums text-foreground'
                    }
                    data-testid="manual-invoice-live-total"
                  >
                    {formatMoney(liveTotalCents, 'usd')}
                  </span>
                </div>

                <div className="space-y-1.5">
                  <Label>{t('客户收件邮箱（选填）', 'Recipient Email (Optional)')}</Label>
                  <Input
                    type="email"
                    value={draftEmail}
                    onChange={e => setDraftEmail(e.target.value)}
                    placeholder="customer@example.com"
                    data-testid="manual-invoice-email-input"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label>{t('账单备注（选填）', 'Note (Optional)')}</Label>
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      {draftNote.trim().length}/{MAX_MANUAL_INVOICE_NOTE_LENGTH}
                    </span>
                  </div>
                  <Textarea
                    value={draftNote}
                    onChange={e => setDraftNote(e.target.value)}
                    maxLength={MAX_MANUAL_INVOICE_NOTE_LENGTH}
                    className="min-h-[68px]"
                    data-testid="manual-invoice-note-input"
                  />
                </div>

                {createError && (
                  <div
                    className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300"
                    data-testid="manual-invoice-create-error"
                  >
                    {createError}
                  </div>
                )}
              </div>
            </ScrollArea>

            <DialogFooter className="border-t border-border px-6 py-4">
              <Button
                type="button"
                variant="outline"
                disabled={creating}
                onClick={() => setCreateOpen(false)}
              >
                {t('取消', 'Cancel')}
              </Button>
              <Button
                type="submit"
                disabled={creating}
                data-testid="manual-invoice-create-submit"
              >
                {creating ? t('创建中...', 'Creating...') : t('创建账单', 'Create Invoice')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Invoice Detail Sheet */}
      <Sheet
        open={Boolean(selectedNumber)}
        onOpenChange={open => {
          if (!open) {
            closeDetailSheet()
          }
        }}
      >
        <SheetContent
          side="right"
          className="w-full sm:max-w-[580px] p-0 flex flex-col"
          data-testid="manual-invoice-detail-sheet"
        >
          <SheetHeader>
            <div className="flex items-center gap-2 flex-wrap">
              <SheetTitle className="tabular-nums">
                {selectedNumber
                  ? formatBillNumber('medusa_invoice', selectedNumber)
                  : t('人工账单详情', 'Invoice Detail')}
              </SheetTitle>
              {detailInvoice && (
                <StatusDotPill
                  tone={invoiceStatusTone(detailInvoice.status)}
                  label={translateManualInvoiceStatus(detailInvoice.status, locale, detailInvoice.payment_reason)}
                />
              )}
              {detailInvoice?.no_ocean_limit && (
                <Badge variant="info" className="text-[10px]">
                  {t('已豁免 Ocean 限额', 'No Ocean Limit')}
                </Badge>
              )}
            </div>
            <SheetDescription className="tabular-nums space-y-0.5">
              <div>
                {detailInvoice
                  ? `${formatMajorMoney(detailInvoice.amount, detailInvoice.currency_code)} · ${formatDateTime(detailInvoice.created_at, locale)}`
                  : ''}
              </div>
              {detailInvoice && (
                <div
                  className="font-mono text-[11px] text-muted-foreground"
                  data-testid="manual-invoice-detail-id"
                >
                  ID: {detailInvoice.id}
                </div>
              )}
            </SheetDescription>
          </SheetHeader>

          <ScrollArea className="flex-1 px-6 py-4">
            {detailLoading && !detailInvoice ? (
              <div className="space-y-3">
                <Skeleton className="h-20 w-full rounded-lg" />
                <Skeleton className="h-32 w-full rounded-lg" />
                <Skeleton className="h-28 w-full rounded-lg" />
              </div>
            ) : detailError && !detailInvoice ? (
              <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300 space-y-2">
                <div>{detailError}</div>
                {selectedNumber && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void loadInvoiceDetail(selectedNumber, detailSessionRef.current)}
                  >
                    {t('重试', 'Retry')}
                  </Button>
                )}
              </div>
            ) : detail && detailInvoice ? (
              <div className="space-y-4 text-xs">
                {/* Payment Link */}
                {detailLink && (
                  <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-1.5">
                    <div className="text-[11px] font-medium text-muted-foreground">
                      {t('支付链接', 'Payment Link')}
                    </div>
                    <div className="flex items-center gap-2">
                      <Input
                        readOnly
                        value={detailLink}
                        className="h-8 bg-background font-mono text-xs"
                        data-testid="manual-invoice-detail-link"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 shrink-0 bg-background"
                        onClick={() => void handleCopy(detailInvoice.id, detailLink)}
                        data-testid="manual-invoice-detail-copy-btn"
                      >
                        {copiedId === detailInvoice.id ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        <span>{t('复制', 'Copy')}</span>
                      </Button>
                    </div>
                  </div>
                )}

                {detailRefreshError && (
                  <div
                    className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-2 text-[11px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200 flex items-center justify-between gap-2"
                    data-testid="manual-invoice-detail-refresh-error"
                  >
                    <span>{detailRefreshError}</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-6 px-2 text-[11px] bg-background shrink-0"
                      disabled={detailLoading}
                      onClick={() => void handleRetryDetailRefresh()}
                      data-testid="manual-invoice-detail-refresh-retry-btn"
                    >
                      {t('重试刷新', 'Retry')}
                    </Button>
                  </div>
                )}

                {/* Overview & Amounts */}
                <div className="grid grid-cols-3 gap-2.5 rounded-lg border border-border p-3 tabular-nums">
                  <div>
                    <div className="text-muted-foreground">{t('账单金额', 'Amount')}</div>
                    <div className="font-semibold text-foreground mt-0.5">
                      {formatMajorMoney(detailInvoice.amount, detailInvoice.currency_code)}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{t('已入账', 'Captured')}</div>
                    <div className="font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
                      {formatMajorMoney(detail.captured_amount, detailInvoice.currency_code)}
                    </div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">{t('已退款', 'Refunded')}</div>
                    <div className="font-semibold text-foreground mt-0.5">
                      {formatMajorMoney(detail.refunded_amount, detailInvoice.currency_code)}
                    </div>
                  </div>
                </div>

                {/* Line Items */}
                <div className="space-y-1.5">
                  <div className="font-semibold text-foreground">
                    {t('账单明细', 'Line Items')} ({detailInvoice.items?.length || 0})
                  </div>
                  <div className="rounded-lg border border-border divide-y divide-border">
                    {(detailInvoice.items || []).map((item, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-2 px-3 py-2">
                        <div className="min-w-0">
                          <div className="font-medium text-foreground truncate">{item.title}</div>
                          <div className="text-[11px] text-muted-foreground tabular-nums">
                            {formatMajorMoney(item.unit_price, detailInvoice.currency_code)} × {item.quantity}
                          </div>
                        </div>
                        <div className="font-semibold tabular-nums shrink-0">
                          {formatMajorMoney(item.unit_price * item.quantity, detailInvoice.currency_code)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Contact & Note (Editable when unpaid + create_invoices) */}
                <div className="space-y-2 rounded-lg border border-border p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">
                      {t('收件人、付款人与备注', 'Contact & Note')}
                    </span>
                    <span className="text-[11px] text-muted-foreground tabular-nums">
                      v{detailInvoice.contact_version ?? 0}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-[11px]">
                    <div>
                      <span className="text-muted-foreground">{t('付款人邮箱：', 'Payer: ')}</span>
                      <span className="font-medium text-foreground">{detailInvoice.email || '—'}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground">{t('创建人：', 'Created by: ')}</span>
                      <span className="font-medium text-foreground">
                        {detailInvoice.creator_name || detailInvoice.created_by || '—'}
                      </span>
                    </div>
                  </div>

                  {detailInvoice.customer_note && (
                    <div
                      className="rounded border border-border bg-muted/30 px-2.5 py-1.5 text-[11px]"
                      data-testid="manual-invoice-customer-note"
                    >
                      <span className="text-muted-foreground">{t('客户可见备注：', 'Customer Note: ')}</span>
                      <span className="text-foreground whitespace-pre-wrap">
                        {detailInvoice.customer_note}
                      </span>
                    </div>
                  )}

                  {contactLockedByConflict && contactRefreshError && (
                    <div
                      className="rounded border border-red-200 bg-red-50 px-3 py-2 text-[11px] text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300 flex items-center justify-between gap-2"
                      data-testid="manual-invoice-conflict-refresh-error"
                    >
                      <span>{contactRefreshError}</span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-6 px-2 text-[11px] bg-background shrink-0"
                        disabled={detailLoading}
                        onClick={() => void handleRetryConflictRefresh()}
                        data-testid="manual-invoice-conflict-retry-btn"
                      >
                        {t('重试刷新', 'Retry')}
                      </Button>
                    </div>
                  )}

                  {canEditDetail ? (
                    <form onSubmit={handleSaveContact} className="space-y-2.5 pt-1">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <Label className="text-[11px]">{t('账单收件邮箱', 'Recipient Email')}</Label>
                          <span
                            className="text-[11px] text-muted-foreground truncate"
                            data-testid="manual-invoice-saved-recipient"
                          >
                            {t('已保存收件人：', 'Saved: ')}
                            <span className="font-medium text-foreground">
                              {(detailInvoice.invoice_email || '').trim() || '—'}
                            </span>
                            {editEmail.trim() !== (detailInvoice.invoice_email || '').trim() && (
                              <span className="ml-1 text-amber-700 dark:text-amber-400">
                                {t('（未保存）', '(unsaved)')}
                              </span>
                            )}
                          </span>
                        </div>
                        <Input
                          type="email"
                          value={editEmail}
                          onChange={e => setEditEmail(e.target.value)}
                          placeholder="customer@example.com"
                          className="h-8 text-xs"
                          disabled={contactLockedByConflict || invoiceWriteInFlight}
                          data-testid="manual-invoice-edit-email-input"
                        />
                      </div>
                      <div className="space-y-1">
                        <Label className="text-[11px]">{t('备注', 'Note')}</Label>
                        <Textarea
                          value={editNote}
                          onChange={e => setEditNote(e.target.value)}
                          maxLength={MAX_MANUAL_INVOICE_NOTE_LENGTH}
                          className="min-h-[60px] text-xs"
                          disabled={contactLockedByConflict || invoiceWriteInFlight}
                          data-testid="manual-invoice-edit-note-input"
                        />
                      </div>
                      {contactError && (
                        <div className="rounded border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300">
                          {contactError}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <Button
                          type="submit"
                          size="sm"
                          disabled={invoiceWriteInFlight || contactLockedByConflict || detailLoading}
                          data-testid="manual-invoice-save-contact-btn"
                        >
                          {savingContact ? t('保存中...', 'Saving...') : t('保存修改', 'Save Contact')}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={
                            invoiceWriteInFlight ||
                            contactLockedByConflict ||
                            !(detailInvoice.invoice_email || '').trim() ||
                            editEmail.trim() !== (detailInvoice.invoice_email || '').trim()
                          }
                          onClick={() => void handleResendEmail()}
                          data-testid="manual-invoice-resend-btn"
                        >
                          <Mail className="h-3.5 w-3.5" />
                          <span>{resending ? t('发送中...', 'Sending...') : t('重发邮件', 'Resend Email')}</span>
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="text-red-600 hover:text-red-700 dark:text-red-400 ml-auto"
                          disabled={detailLoading || invoiceWriteInFlight || contactLockedByConflict}
                          onClick={handleOpenVoidDialog}
                          data-testid="manual-invoice-void-btn"
                        >
                          <Ban className="h-3.5 w-3.5" />
                          <span>{t('作废账单', 'Void Invoice')}</span>
                        </Button>
                      </div>
                    </form>
                  ) : (
                    <div className="space-y-1 pt-1">
                      <div>
                        <span className="text-muted-foreground">{t('收件邮箱：', 'Recipient: ')}</span>
                        <span className="font-medium text-foreground">
                          {detailInvoice.invoice_email || '—'}
                        </span>
                      </div>
                      <div>
                        <span className="text-muted-foreground">{t('备注：', 'Note: ')}</span>
                        <span className="text-foreground">
                          {detailInvoice.note || detailInvoice.customer_note || '—'}
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                {/* Payments & Attempts */}
                <div className="space-y-1.5">
                  <div className="font-semibold text-foreground">
                    {t('支付记录', 'Payments')} ({detail.payments.length})
                  </div>
                  {detail.payments.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-border px-3 py-2 text-muted-foreground">
                      {t('暂无支付记录', 'No payments')}
                    </div>
                  ) : (
                    <div className="rounded-lg border border-border divide-y divide-border">
                      {detail.payments.map(p => (
                        <div key={p.id} className="px-3 py-2 space-y-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium tabular-nums">
                              {formatMajorMoney(p.amount, p.currency_code || detailInvoice.currency_code)} · {translateBillGateway(p.provider_id, locale)}
                            </span>
                            <Badge variant="outline" className="text-[10px]">
                              {p.status || (p.captured_at ? 'captured' : 'pending')}
                            </Badge>
                          </div>
                          <div className="text-[11px] text-muted-foreground font-mono truncate">
                            {p.transaction_id || p.id}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {detail.attempts.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="font-semibold text-foreground">
                      {t('支付尝试', 'Payment Attempts')} ({detail.attempts.length})
                    </div>
                    <div className="rounded-lg border border-border divide-y divide-border">
                      {detail.attempts.map(att => (
                        <div key={att.id} className="flex items-center justify-between px-3 py-2 gap-2">
                          <span className="font-mono text-[11px] truncate">
                            {att.provider_id ? translateBillGateway(att.provider_id, locale) : att.id}
                          </span>
                          <span className="text-[11px] text-muted-foreground tabular-nums">
                            {att.status || '—'} · {formatDateTime(att.created_at, locale)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {detail.refunds.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="font-semibold text-foreground">
                      {t('退款记录', 'Refunds')} ({detail.refunds.length})
                    </div>
                    <div className="rounded-lg border border-border divide-y divide-border">
                      {detail.refunds.map(r => (
                        <div key={r.id} className="flex items-center justify-between px-3 py-2 gap-2">
                          <div>
                            <div className="font-medium tabular-nums">
                              {formatMajorMoney(r.amount, detailInvoice.currency_code)}
                            </div>
                            {r.note && <div className="text-[11px] text-muted-foreground">{r.note}</div>}
                          </div>
                          <span className="text-[11px] text-muted-foreground tabular-nums">
                            {formatDateTime(r.created_at, locale)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {detail.notifications.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="font-semibold text-foreground">
                      {t('邮件与通知', 'Notifications')} ({detail.notifications.length})
                    </div>
                    <div className="rounded-lg border border-border divide-y divide-border">
                      {detail.notifications.map((n, idx) => (
                        <div key={idx} className="px-3 py-2 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-medium truncate">
                              {n.type || n.channel || 'Email'} · {n.recipient || '—'}
                            </div>
                            {n.last_error && (
                              <div className="text-[11px] text-red-600 dark:text-red-400 truncate">
                                {n.last_error}
                              </div>
                            )}
                          </div>
                          <Badge variant="muted" className="text-[10px]">
                            {n.state || '—'}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {detail.history && detail.history.events.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="font-semibold text-foreground">
                      {t('操作历史', 'History')} ({detail.history.events.length})
                    </div>
                    <div className="rounded-lg border border-border divide-y divide-border">
                      {detail.history.events.map((ev, idx) => (
                        <div key={String(ev.id ?? idx)} className="px-3 py-2 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-medium truncate">
                              {ev.operation || 'UPDATE'} · {ev.actor_name || ev.actor || '—'}
                            </div>
                            {ev.summary && (
                              <div className="text-[11px] text-muted-foreground truncate">
                                {ev.summary}
                              </div>
                            )}
                          </div>
                          <span className="text-[11px] text-muted-foreground tabular-nums shrink-0">
                            {formatDateTime(ev.occurred_at, locale)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </ScrollArea>
        </SheetContent>
      </Sheet>

      {/* Void Confirmation Dialog bound to immutable snapshot (P0-1) */}
      <Dialog
        open={Boolean(voidSnapshot)}
        onOpenChange={open => {
          if (!open && !voiding) {
            setVoidSnapshot(null)
            setVoidError(null)
          }
        }}
      >
        <DialogContent className="sm:max-w-md" data-testid="void-manual-invoice-dialog">
          <DialogHeader>
            <DialogTitle>{t('确认作废人工账单', 'Confirm Void Invoice')}</DialogTitle>
            <DialogDescription className="tabular-nums" data-testid="void-manual-invoice-description">
              {voidSnapshot
                ? t(
                    `将作废账单 ${formatBillNumber('medusa_invoice', voidSnapshot.displayId)}（${formatMajorMoney(voidSnapshot.amount, voidSnapshot.currencyCode)}），作废后支付链接将失效。`,
                    `Void invoice ${formatBillNumber('medusa_invoice', voidSnapshot.displayId)} (${formatMajorMoney(voidSnapshot.amount, voidSnapshot.currencyCode)}). Its payment link will stop working.`
                  )
                : ''}
            </DialogDescription>
          </DialogHeader>
          {voidError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300">
              {voidError}
            </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={voiding}
              onClick={() => setVoidSnapshot(null)}
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={voiding || !voidSnapshot}
              onClick={() => void handleConfirmVoid()}
              data-testid="void-manual-invoice-confirm-btn"
            >
              {voiding ? t('作废中...', 'Voiding...') : t('确认作废', 'Confirm Void')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
