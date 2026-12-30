'use client'

import * as React from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Calendar,
  Check,
  Copy,
  FileDown,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react'
import {
  PAYMENT_BILL_PDF_LIMIT,
  PAYMENT_BILL_STATUSES,
  type PaymentBillListItem,
  type PaymentBillRef,
  type PaymentBillRiskStatus,
  type PaymentBillSource,
  type PaymentBillStatus,
  type PaymentBillsListResponse,
  type PaymentBillsQuery,
} from '@d4u/contracts'
import { adminApi } from '@/lib/api-client'
import { formatMoney } from '@/lib/format'
import {
  billStatusTone,
  encodeBillQueryParam,
  formatPaymentBillPdfError,
  formatPaymentBillsError,
  formatBillNumber,
  formatShanghaiDateTime,
  formatTodayPaidDateTzLabel,
  getAuthorizedBillSources,
  billListTimeHint,
  billSearchSubmission,
  getBillGatewayOrderRef,
  getBillPaymentMethodLabel,
  getLinkedOrderRefsFromBill,
  isBillPdfExportable,
  parseBillQueryParam,
  parseBillSourceQueryParam,
  pruneSelectedBillsBySources,
  resolveEffectiveVisibleSources,
  selectPageExportableBills,
  toggleBillSelection,
  translateBillOrigin,
  translateBillSource,
  translateBillStatus,
  triggerPdfDownload,
  truncateId,
  validateCustomDateRange,
} from '@/lib/payment-bills-helpers'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { StatusDotPill } from '@/components/orders/order-visuals'
import { CreatePaymentBillSheet } from '@/components/payment-bills/create-payment-bill-sheet'
import { PaymentBillDetailSheet } from '@/components/payment-bills/payment-bill-detail-sheet'

const PAGE_SIZE = 50
const SUPERSEDED_NAV_TTL_MS = 10_000

type DatePreset = NonNullable<PaymentBillsQuery['date_preset']>
type SortOption = NonNullable<PaymentBillsQuery['sort']>

interface ManagedBillsUrlState {
  source: string | null
  q: string | null
  bill: string | null
  action: string | null
}

function readManagedUrlState(sp: Pick<URLSearchParams, 'get'>): ManagedBillsUrlState {
  const source = sp.get('source')?.trim() || null
  const q = sp.get('q') || null
  const bill = sp.get('bill')?.trim() || null
  const action = sp.get('action')?.trim() || null
  return { source, q, bill, action }
}

function serializeManagedUrlState(state: ManagedBillsUrlState): string {
  const sp = new URLSearchParams()
  if (state.source) sp.set('source', state.source)
  if (state.q) sp.set('q', state.q)
  if (state.bill) sp.set('bill', state.bill)
  if (state.action) sp.set('action', state.action)
  return sp.toString()
}

function PaymentBillsContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()

  // P1-5: Client-side authorized sources aligned with backend staff-access (memoized on primitive booleans)
  const authorizedSources = React.useMemo(
    () =>
      getAuthorizedBillSources({
        isSuperAdmin: permissions.isSuperAdmin,
        canAccessManualInvoices: permissions.canAccessManualInvoices,
        canAccessNativeOrders: permissions.canAccessNativeOrders,
        canAccessCustomOrders: permissions.canAccessCustomOrders,
      }),
    [
      permissions.isSuperAdmin,
      permissions.canAccessManualInvoices,
      permissions.canAccessNativeOrders,
      permissions.canAccessCustomOrders,
    ]
  )

  // Filter & query state (initializes from URL deep links ?source=...&q=...)
  const [searchInput, setSearchInput] = React.useState(() => searchParams.get('q') || '')
  const [submittedQ, setSubmittedQ] = React.useState(() => searchParams.get('q') || '')
  const [datePreset, setDatePreset] = React.useState<DatePreset>('all')
  const [paidFrom, setPaidFrom] = React.useState('')
  const [paidTo, setPaidTo] = React.useState('')
  const [statusFilter, setStatusFilter] = React.useState<'all' | PaymentBillStatus>('all')
  const [sourceFilter, setSourceFilter] = React.useState<'all' | PaymentBillSource>(() =>
    parseBillSourceQueryParam(searchParams.get('source'), authorizedSources)
  )
  const [riskFilter, setRiskFilter] = React.useState<'all' | PaymentBillRiskStatus>('all')
  const [sortBy, setSortBy] = React.useState<SortOption>('paid_desc')
  const [offset, setOffset] = React.useState(0)
  // P1-6: Reactive refresh signal so delayed write callbacks ALWAYS re-query with current filters
  const [refreshTick, setRefreshTick] = React.useState(0)

  // Data state
  const [loading, setLoading] = React.useState(true)
  const [errorObj, setErrorObj] = React.useState<unknown>(null)
  const [data, setData] = React.useState<PaymentBillsListResponse | null>(null)
  const error = errorObj
    ? formatPaymentBillsError(errorObj, locale, {
        zh: '加载支付账单失败，请稍后重试。',
        en: 'Failed to load payment bills. Please try again.',
      })
    : null

  // Cross-page selection (keyed by bill_key, capped at PAYMENT_BILL_PDF_LIMIT = 20)
  const [selectedMap, setSelectedMap] = React.useState<Map<string, PaymentBillRef>>(() => new Map())
  const [exportingBatch, setExportingBatch] = React.useState(false)

  // Copy feedback
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null)
  const [copyingUrlKey, setCopyingUrlKey] = React.useState<string | null>(null)

  // Drawers & deep-link scope guard
  const [createOpen, setCreateOpen] = React.useState(false)
  const [activeBill, setActiveBill] = React.useState<PaymentBillRef | null>(null)
  const [detailOpen, setDetailOpen] = React.useState(false)
  const [forbiddenDeepLink, setForbiddenDeepLink] = React.useState<PaymentBillRef | null>(null)

  const reqSeqRef = React.useRef(0)
  const listAbortRef = React.useRef<AbortController | null>(null)
  const batchPdfSeqRef = React.useRef(0)
  const batchPdfAbortRef = React.useRef<{
    controller: AbortController
    sources: PaymentBillSource[]
  } | null>(null)

  // Stabilize on primitive key so repeated identical list responses NEVER re-trigger fetch loop (P2-4)
  const hasServerVisibleSources = data !== null && Array.isArray(data.visible_sources)
  const serverVisibleSourcesKey = hasServerVisibleSources ? data.visible_sources.join(',') : ''
  const effectiveSources = React.useMemo(() => {
    const serverVisible = hasServerVisibleSources
      ? serverVisibleSourcesKey
        ? (serverVisibleSourcesKey.split(',') as PaymentBillSource[])
        : []
      : null
    return resolveEffectiveVisibleSources(authorizedSources, serverVisible)
  }, [authorizedSources, hasServerVisibleSources, serverVisibleSourcesKey])
  const effectiveSourcesKey = effectiveSources.join(',')
  const effectiveSourcesRef = React.useRef(effectiveSources)
  effectiveSourcesRef.current = effectiveSources

  // P1-2: Synchronously maintained desired URL state & superseded navigation guard
  const initialManagedUrl = React.useMemo(() => readManagedUrlState(searchParams), []) // eslint-disable-line react-hooks/exhaustive-deps
  const desiredUrlStateRef = React.useRef<ManagedBillsUrlState>(initialManagedUrl)
  const pendingCanonicalRef = React.useRef<string | null>(null)
  const supersededCanonicalsRef = React.useRef<Map<string, number>>(new Map())
  const lastCommittedCanonicalRef = React.useRef<string>(
    serializeManagedUrlState(initialManagedUrl)
  )

  const pruneExpiredSuperseded = React.useCallback(() => {
    const now = Date.now()
    for (const [key, expiresAt] of supersededCanonicalsRef.current.entries()) {
      if (expiresAt <= now) {
        supersededCanonicalsRef.current.delete(key)
      }
    }
  }, [])

  const updateUrlParams = React.useCallback(
    (
      patch: {
        bill?: string | null
        action?: string | null
        source?: string | null
        q?: string | null
      },
      mode: 'push' | 'replace' = 'replace'
    ) => {
      pruneExpiredSuperseded()
      const prevDesired = desiredUrlStateRef.current
      const nextDesired: ManagedBillsUrlState = {
        source:
          patch.source === undefined ? prevDesired.source : patch.source ? patch.source : null,
        q: patch.q === undefined ? prevDesired.q : patch.q ? patch.q : null,
        bill: patch.bill === undefined ? prevDesired.bill : patch.bill ? patch.bill : null,
        action:
          patch.action === undefined ? prevDesired.action : patch.action ? patch.action : null,
      }
      const nextCanonical = serializeManagedUrlState(nextDesired)
      desiredUrlStateRef.current = nextDesired

      if (pendingCanonicalRef.current !== null && pendingCanonicalRef.current !== nextCanonical) {
        supersededCanonicalsRef.current.set(
          pendingCanonicalRef.current,
          Date.now() + SUPERSEDED_NAV_TTL_MS
        )
      }
      // Explicitly targeting nextCanonical clears any prior suppression for it (e.g. intentional reopen)
      supersededCanonicalsRef.current.delete(nextCanonical)
      pendingCanonicalRef.current = nextCanonical

      const href = nextCanonical ? `/payment-bills?${nextCanonical}` : '/payment-bills'
      if (mode === 'push') {
        router.push(href, { scroll: false })
      } else {
        router.replace(href, { scroll: false })
      }
    },
    [pruneExpiredSuperseded, router]
  )

  const applyManagedUrlState = React.useCallback(
    (target: ManagedBillsUrlState) => {
      const allowed = effectiveSourcesRef.current
      const nextQ = target.q || ''
      setSearchInput(nextQ)
      setSubmittedQ(nextQ)
      setSourceFilter(parseBillSourceQueryParam(target.source, allowed))
      setOffset(0)

      const parsedBill = parseBillQueryParam(target.bill)
      if (parsedBill) {
        if (target.action !== null) {
          updateUrlParams({ action: null }, 'replace')
        }
        if (!allowed.includes(parsedBill.source)) {
          setForbiddenDeepLink(parsedBill)
          setActiveBill(null)
          setDetailOpen(false)
          setCreateOpen(false)
          return
        }
        setForbiddenDeepLink(null)
        setActiveBill(parsedBill)
        setDetailOpen(true)
        setCreateOpen(false)
        return
      }

      setForbiddenDeepLink(null)
      setDetailOpen(false)
      setActiveBill(null)
      if (target.action === 'new' && permissions.canCreateManualInvoices) {
        setCreateOpen(true)
      } else {
        setCreateOpen(false)
      }
    },
    [permissions.canCreateManualInvoices, updateUrlParams]
  )

  // P2 (R2+R3): Explicit browser Back/Forward (popstate) is always authoritative —
  // directly parse window.location.search, sync local filter/drawer state, abort any
  // in-flight list request, and suppress any interrupted pending navigation.
  React.useEffect(() => {
    const onPopState = () => {
      const normalizedPath = window.location.pathname.replace(/\/+$/, '')
      if (!normalizedPath.endsWith('/payment-bills')) {
        return
      }

      const targetManaged = readManagedUrlState(new URLSearchParams(window.location.search))
      const targetCanonical = serializeManagedUrlState(targetManaged)

      pruneExpiredSuperseded()
      const interruptedPending = pendingCanonicalRef.current
      supersededCanonicalsRef.current.clear()
      if (interruptedPending !== null && interruptedPending !== targetCanonical) {
        supersededCanonicalsRef.current.set(
          interruptedPending,
          Date.now() + SUPERSEDED_NAV_TTL_MS
        )
      }
      pendingCanonicalRef.current = null
      desiredUrlStateRef.current = targetManaged
      lastCommittedCanonicalRef.current = targetCanonical

      const hadInFlightList =
        listAbortRef.current !== null && !listAbortRef.current.signal.aborted
      reqSeqRef.current += 1
      listAbortRef.current?.abort()
      listAbortRef.current = null

      applyManagedUrlState(targetManaged)
      if (hadInFlightList) {
        setRefreshTick(n => n + 1)
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => {
      window.removeEventListener('popstate', onPopState)
    }
  }, [applyManagedUrlState, pruneExpiredSuperseded])

  // P1 (R2): Abort any in-flight batch PDF export on unmount
  React.useEffect(() => {
    return () => {
      batchPdfAbortRef.current?.controller.abort()
      batchPdfAbortRef.current = null
      batchPdfSeqRef.current += 1
    }
  }, [])

  // P1-1: Whenever server narrows visible_sources, converge sourceFilter, active drawer, in-flight PDF, URL params & selection immediately!
  React.useEffect(() => {
    const allowed = effectiveSourcesRef.current
    const urlPatch: { source?: null; bill?: null } = {}

    if (
      batchPdfAbortRef.current &&
      batchPdfAbortRef.current.sources.some(src => !allowed.includes(src))
    ) {
      batchPdfAbortRef.current.controller.abort()
      batchPdfAbortRef.current = null
      batchPdfSeqRef.current += 1
      setExportingBatch(false)
    }

    if (sourceFilter !== 'all' && !allowed.includes(sourceFilter)) {
      setSourceFilter('all')
      if (desiredUrlStateRef.current.source) {
        urlPatch.source = null
      }
    }

    if (activeBill && !allowed.includes(activeBill.source)) {
      setDetailOpen(false)
      setActiveBill(null)
      setForbiddenDeepLink(activeBill)
      if (desiredUrlStateRef.current.bill) {
        urlPatch.bill = null
      }
    }

    if (desiredUrlStateRef.current.source) {
      const parsedSource = parseBillSourceQueryParam(desiredUrlStateRef.current.source, allowed)
      if (parsedSource === 'all') {
        urlPatch.source = null
      }
    }

    if (urlPatch.source === null || urlPatch.bill === null) {
      updateUrlParams(urlPatch, 'replace')
    }

    setSelectedMap(prev => pruneSelectedBillsBySources(prev, allowed))
  }, [effectiveSourcesKey, sourceFilter, activeBill, updateUrlParams])

  // P2-2: Validate custom date preset before querying
  const customDateValidation = React.useMemo(
    () => validateCustomDateRange(paidFrom, paidTo, locale),
    [paidFrom, paidTo, locale]
  )

  // P1-2 + P2-1: Reconcile URL searchParams with local state, ignoring superseded delayed navigations
  const rawSearchString = searchParams.toString()
  const observedManagedUrl = React.useMemo(
    () => readManagedUrlState(new URLSearchParams(rawSearchString)),
    [rawSearchString]
  )
  const observedCanonical = React.useMemo(
    () => serializeManagedUrlState(observedManagedUrl),
    [observedManagedUrl]
  )

  const initialUrlHydratedRef = React.useRef(false)

  React.useEffect(() => {
    pruneExpiredSuperseded()
    const allowed = effectiveSourcesRef.current

    // First mount: hydrate drawer/action/deep-link state from initial URL
    if (!initialUrlHydratedRef.current) {
      initialUrlHydratedRef.current = true
      lastCommittedCanonicalRef.current = observedCanonical
      const parsedBill = parseBillQueryParam(observedManagedUrl.bill)
      if (parsedBill) {
        if (observedManagedUrl.action !== null) {
          updateUrlParams({ action: null }, 'replace')
        }
        if (!allowed.includes(parsedBill.source)) {
          setForbiddenDeepLink(parsedBill)
          setActiveBill(null)
          setDetailOpen(false)
          setCreateOpen(false)
          return
        }
        setForbiddenDeepLink(null)
        setActiveBill(parsedBill)
        setDetailOpen(true)
        setCreateOpen(false)
        return
      }
      if (observedManagedUrl.action === 'new' && permissions.canCreateManualInvoices) {
        setCreateOpen(true)
      }
      return
    }

    // If our latest intentional navigation landed, mark settled without overwriting newer local state
    if (pendingCanonicalRef.current !== null && observedCanonical === pendingCanonicalRef.current) {
      pendingCanonicalRef.current = null
      supersededCanonicalsRef.current.delete(observedCanonical)
      lastCommittedCanonicalRef.current = observedCanonical
      return
    }

    // If a delayed/superseded navigation arrived late (e.g. slow push after Escape or fast q/source switch),
    // ignore it completely and re-assert the latest desired URL so the address bar converges!
    const supersededExpiry = supersededCanonicalsRef.current.get(observedCanonical)
    if (supersededExpiry !== undefined && supersededExpiry > Date.now()) {
      const targetCanonical = serializeManagedUrlState(desiredUrlStateRef.current)
      if (targetCanonical !== observedCanonical) {
        pendingCanonicalRef.current = targetCanonical
        const targetHref = targetCanonical ? `/payment-bills?${targetCanonical}` : '/payment-bills'
        router.replace(targetHref, { scroll: false })
      }
      return
    }

    // Genuine external navigation (Browser Back/Forward or external Link)
    if (observedCanonical === lastCommittedCanonicalRef.current) {
      return
    }
    pendingCanonicalRef.current = null
    lastCommittedCanonicalRef.current = observedCanonical
    desiredUrlStateRef.current = observedManagedUrl
    applyManagedUrlState(observedManagedUrl)
  }, [
    applyManagedUrlState,
    observedCanonical,
    observedManagedUrl,
    permissions.canCreateManualInvoices,
    pruneExpiredSuperseded,
    router,
    updateUrlParams,
  ])

  // P2-4: Derive primitive source param so identical server visible_sources NEVER triggers duplicate initial GET
  const effectiveSourceParam: PaymentBillSource | undefined =
    sourceFilter !== 'all' && effectiveSources.includes(sourceFilter) ? sourceFilter : undefined
  const trimmedQ = submittedQ.trim()
  const customPaidFrom = datePreset === 'custom' ? paidFrom.trim() : ''
  const customPaidTo = datePreset === 'custom' ? paidTo.trim() : ''

  const [customDateAwaitingFetch, setCustomDateAwaitingFetch] = React.useState(false)

  React.useEffect(() => {
    if (!permissions.canAccessPaymentBills) return
    // P2-2: Never fire date_preset=custom until at least one valid date is provided and paid_from <= paid_to
    if (datePreset === 'custom' && !customDateValidation.ready) {
      listAbortRef.current?.abort()
      setLoading(false)
      setCustomDateAwaitingFetch(true)
      return
    }

    const query: PaymentBillsQuery = {
      sort: sortBy,
      limit: PAGE_SIZE,
      offset,
      date_preset: datePreset,
    }
    if (trimmedQ) query.q = trimmedQ
    if (statusFilter !== 'all') query.status = statusFilter
    if (effectiveSourceParam) query.source = effectiveSourceParam
    if (riskFilter !== 'all') query.risk = riskFilter
    if (datePreset === 'custom') {
      if (customPaidFrom) query.paid_from = customPaidFrom
      if (customPaidTo) query.paid_to = customPaidTo
    }

    listAbortRef.current?.abort()
    const controller = new AbortController()
    listAbortRef.current = controller
    const seq = ++reqSeqRef.current
    setLoading(true)
    setErrorObj(null)

    void adminApi
      .listPaymentBills(query, controller.signal)
      .then(res => {
        if (controller.signal.aborted || seq !== reqSeqRef.current) return
        setData(res)
        setCustomDateAwaitingFetch(false)
      })
      .catch(err => {
        if (controller.signal.aborted || seq !== reqSeqRef.current) return
        setErrorObj(err)
      })
      .finally(() => {
        if (listAbortRef.current === controller) {
          listAbortRef.current = null
        }
        if (seq === reqSeqRef.current) {
          setLoading(false)
        }
      })

    return () => {
      controller.abort()
    }
  }, [
    permissions.canAccessPaymentBills,
    datePreset,
    customDateValidation.ready,
    sortBy,
    offset,
    trimmedQ,
    statusFilter,
    effectiveSourceParam,
    riskFilter,
    customPaidFrom,
    customPaidTo,
    refreshTick,
  ])

  const triggerRefresh = React.useCallback(() => {
    setRefreshTick(n => n + 1)
  }, [])

  // P1-6: Stable callbacks never close over stale filters
  const handleBillCreated = React.useCallback(() => {
    setOffset(0)
    setRefreshTick(n => n + 1)
  }, [])

  const handleBillMutated = React.useCallback(() => {
    setRefreshTick(n => n + 1)
  }, [])

  const items = React.useMemo(() => data?.items || [], [data?.items])
  const total = data?.total ?? 0
  const summary = data?.summary ?? null

  const openBillDetail = React.useCallback(
    (ref: PaymentBillRef, mode: 'push' | 'replace' = 'push') => {
      if (!effectiveSourcesRef.current.includes(ref.source)) {
        setForbiddenDeepLink(ref)
        setDetailOpen(false)
        setActiveBill(null)
        return
      }
      setForbiddenDeepLink(null)
      setCreateOpen(false)
      setActiveBill(ref)
      setDetailOpen(true)
      // P2-1: Atomically clear action=new when setting bill=...
      updateUrlParams({ bill: encodeBillQueryParam(ref.source, ref.ref), action: null }, mode)
    },
    [updateUrlParams]
  )

  const openCreateSheet = React.useCallback(() => {
    if (!permissions.canCreateManualInvoices) return
    setForbiddenDeepLink(null)
    setDetailOpen(false)
    setActiveBill(null)
    setCreateOpen(true)
    updateUrlParams({ action: 'new', bill: null }, 'push')
  }, [permissions.canCreateManualInvoices, updateUrlParams])

  const handleDetailOpenChange = (nextOpen: boolean) => {
    setDetailOpen(nextOpen)
    if (!nextOpen) {
      setActiveBill(null)
      // P1-2: Always clear desired bill/action even if the opening push hasn't settled in searchParams yet!
      if (
        desiredUrlStateRef.current.bill !== null ||
        desiredUrlStateRef.current.action !== null ||
        searchParams.has('bill') ||
        searchParams.has('action')
      ) {
        updateUrlParams({ bill: null, action: null }, 'replace')
      }
    }
  }

  const handleCreateOpenChange = (nextOpen: boolean) => {
    setCreateOpen(nextOpen)
    if (!nextOpen) {
      if (desiredUrlStateRef.current.action !== null || searchParams.has('action')) {
        updateUrlParams({ action: null }, 'replace')
      }
    }
  }

  const handleToggleRowSelect = (row: PaymentBillListItem) => {
    if (!effectiveSources.includes(row.source) || !isBillPdfExportable(row)) return
    const { next, limitReached } = toggleBillSelection(selectedMap, row.bill_key, {
      source: row.source,
      ref: row.ref,
    })
    if (limitReached) {
      toast.warning(
        t(
          `单次最多导出 ${PAYMENT_BILL_PDF_LIMIT} 笔账单 PDF`,
          `Up to ${PAYMENT_BILL_PDF_LIMIT} bills per PDF export`
        )
      )
      return
    }
    setSelectedMap(next)
  }

  const exportablePageItems = React.useMemo(
    () => items.filter(row => effectiveSources.includes(row.source) && isBillPdfExportable(row)),
    [items, effectiveSources]
  )

  const allCurrentPageSelected =
    exportablePageItems.length > 0 &&
    exportablePageItems.every(row => selectedMap.has(row.bill_key))

  const handleTogglePageSelectAll = (checked: boolean) => {
    const eligibleRows = items.filter(row => effectiveSources.includes(row.source))
    const { next, limitReached } = selectPageExportableBills(
      selectedMap,
      eligibleRows,
      checked,
      PAYMENT_BILL_PDF_LIMIT
    )
    setSelectedMap(next)
    if (limitReached) {
      toast.warning(
        t(
          `已达到单次导出上限 (${PAYMENT_BILL_PDF_LIMIT} 笔)`,
          `Selection capped at ${PAYMENT_BILL_PDF_LIMIT} bills`
        )
      )
    }
  }

  const handleBatchExportPdf = async () => {
    if (selectedMap.size === 0 || exportingBatch) return
    const allowed = new Set(effectiveSourcesRef.current)
    const refs = Array.from(selectedMap.values()).filter(
      ref => allowed.has(ref.source) && ref.source !== 'self_serve_deposit'
    )
    if (refs.length === 0) {
      setSelectedMap(new Map())
      toast.warning(
        t(
          '当前已选账单不支持导出 PDF 或已超出可见范围。',
          'Selected bills are not eligible for PDF export or are outside your visible scope.'
        )
      )
      return
    }
    batchPdfAbortRef.current?.controller.abort()
    const controller = new AbortController()
    const seq = ++batchPdfSeqRef.current
    const exportSources = Array.from(new Set(refs.map(r => r.source)))
    batchPdfAbortRef.current = { controller, sources: exportSources }
    setExportingBatch(true)
    try {
      const blob = await adminApi.exportPaymentBillsPdf(refs, controller.signal)
      // P1 (R2): Re-verify request was not aborted AND every exported source is still visible before downloading!
      if (
        controller.signal.aborted ||
        seq !== batchPdfSeqRef.current ||
        !refs.every(r => effectiveSourcesRef.current.includes(r.source))
      ) {
        return
      }
      triggerPdfDownload(blob, '365d4u-payment-bills.pdf')
      toast.success(
        t(`已导出 ${refs.length} 笔账单 PDF`, `Exported ${refs.length} bill(s) to PDF`)
      )
    } catch (err) {
      if (
        controller.signal.aborted ||
        seq !== batchPdfSeqRef.current ||
        !refs.every(r => effectiveSourcesRef.current.includes(r.source))
      ) {
        return
      }
      toast.error(formatPaymentBillPdfError(err, locale))
    } finally {
      if (seq === batchPdfSeqRef.current) {
        batchPdfAbortRef.current = null
        setExportingBatch(false)
      }
    }
  }

  const handleCopyText = async (key: string, value: string, message: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopiedKey(key)
      toast.success(message)
      setTimeout(() => setCopiedKey(prev => (prev === key ? null : prev)), 1800)
    } catch {
      toast.error(t('复制失败', 'Copy failed'))
    }
  }

  // Strictly fetch authoritative detail.payment_url when copying from a list row (never fabricate URLs!)
  const handleQuickCopyPaymentUrl = async (row: PaymentBillListItem) => {
    if (!row.capabilities.can_copy_payment_url || copyingUrlKey) return
    setCopyingUrlKey(row.bill_key)
    try {
      const detail = await adminApi.getPaymentBillDetail(row.source, row.ref)
      if (!detail.capabilities.can_copy_payment_url || !detail.payment_url) {
        toast.warning(t('当前账单无可用支付链接', 'No payment link available'))
        return
      }
      await handleCopyText(
        `url-${row.bill_key}`,
        detail.payment_url,
        t('支付链接已复制', 'Payment link copied')
      )
    } catch (err) {
      toast.error(
        formatPaymentBillsError(err, locale, {
          zh: '获取支付链接失败，请稍后重试。',
          en: 'Failed to fetch payment link. Please try again.',
        })
      )
    } finally {
      setCopyingUrlKey(null)
    }
  }

  const resetFilters = () => {
    setSearchInput('')
    setSubmittedQ('')
    setDatePreset('all')
    setPaidFrom('')
    setPaidTo('')
    setStatusFilter('all')
    setSourceFilter('all')
    setRiskFilter('all')
    setSortBy('paid_desc')
    setOffset(0)
    setErrorObj(null)
    if (
      desiredUrlStateRef.current.source !== null ||
      desiredUrlStateRef.current.q !== null ||
      searchParams.has('source') ||
      searchParams.has('q')
    ) {
      updateUrlParams({ source: null, q: null }, 'replace')
    }
  }

  const hasActiveFilters =
    Boolean(submittedQ.trim()) ||
    datePreset !== 'all' ||
    statusFilter !== 'all' ||
    sourceFilter !== 'all' ||
    riskFilter !== 'all' ||
    sortBy !== 'paid_desc'

  if (!permissions.canAccessPaymentBills) {
    return (
      <div className="max-w-lg mx-auto py-12">
        <Alert variant="warning" data-testid="payment-bills-no-access">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>{t('无访问权限', 'Access Restricted')}</AlertTitle>
          <AlertDescription>
            {t(
              '当前账号尚未开通「支付账单」、「订单」或「定制订单」访问权限，请联系管理员配置。',
              'Your account does not have Payment Bills, Orders, or Custom Orders access.'
            )}
          </AlertDescription>
        </Alert>
      </div>
    )
  }

  const visibleStart = total === 0 ? 0 : offset + 1
  const visibleEnd = Math.min(total, offset + items.length)
  const hasPrev = offset > 0
  const hasNext = offset + PAGE_SIZE < total

  const breakdownEntries = effectiveSources.map(src => ({
    source: src,
    label: translateBillSource(src, locale),
    stats: summary?.today_by_source?.[src] ?? { count: 0, gross_cents: 0 },
  }))

  // P2-2: Gate table, filtered summary, bulk bar, and pagination by query readiness (not just error)
  const isCustomDateInvalid = datePreset === 'custom' && Boolean(customDateValidation.error)
  const isCustomDatePending = datePreset === 'custom' && customDateValidation.needsInput
  const isListBlockedByError = Boolean(error) || isCustomDateInvalid
  const isListSuspended = isListBlockedByError || isCustomDatePending

  return (
    <div className="space-y-5" data-testid="payment-bills-page">
      {/* Page Title & Primary Action */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {t('交易与账单', 'Transactions & Bills')}
          </h1>
          {effectiveSources.length === 1 && (
            <Badge variant="muted" className="text-[11px]" data-testid="visible-source-scope-badge">
              {t(
                `当前可见范围：${translateBillSource(effectiveSources[0], locale)}`,
                `Scope: ${translateBillSource(effectiveSources[0], locale)}`
              )}
            </Badge>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={triggerRefresh}
            disabled={loading}
            data-testid="payment-bills-refresh"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t('刷新', 'Refresh')}</span>
          </Button>
          {permissions.canCreateManualInvoices && (
            <Button
              type="button"
              size="sm"
              className="h-9 bg-primary text-primary-foreground hover:bg-primary/90 px-3.5"
              onClick={openCreateSheet}
              data-testid="payment-bills-new-btn"
            >
              <Plus className="h-4 w-4" />
              <span>{t('新建支付账单', 'New Payment Bill')}</span>
            </Button>
          )}
        </div>
      </div>

      {/* P1-5: Scope-restricted deep link banner (no unauthorized GET fired!) */}
      {forbiddenDeepLink && (
        <Alert variant="warning" data-testid="bill-deeplink-forbidden">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>{t('账单超出当前可见范围', 'Bill Outside Your Authorized Scope')}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>
              {t(
                `当前账号无权查看来源为「${translateBillSource(forbiddenDeepLink.source, locale)}」的账单（#${forbiddenDeepLink.ref}）。`,
                `Your account is not authorized to view ${translateBillSource(forbiddenDeepLink.source, locale)} bills (#${forbiddenDeepLink.ref}).`
              )}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 bg-background text-xs"
              onClick={() => {
                setForbiddenDeepLink(null)
                updateUrlParams({ bill: null, action: null }, 'replace')
              }}
              data-testid="bill-deeplink-forbidden-dismiss"
            >
              {t('关闭提示', 'Dismiss')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* Compact Top KPI Strip */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="border-[#E5E2DC] dark:border-border bg-card" data-testid="bills-kpi-today">
          <CardContent className="p-4 sm:p-5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground shrink-0">
                <Calendar className="h-3.5 w-3.5" />
                <span>{t('今日实付', "Today's Paid")}</span>
              </div>
              {summary?.shanghai_date && (
                <Badge
                  variant="muted"
                  className="text-[11px] font-normal tabular-nums"
                  data-testid="bills-shanghai-date"
                >
                  {formatTodayPaidDateTzLabel(summary.shanghai_date, locale)}
                </Badge>
              )}
            </div>

            {loading && !summary ? (
              <Skeleton className="h-9 w-48" />
            ) : summary ? (
              <>
                <div className="flex items-baseline gap-3 flex-wrap tabular-nums">
                  <span
                    className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground"
                    data-testid="bills-today-gross"
                  >
                    {formatMoney(summary.today_paid_gross_cents, 'usd', { compactWhole: true })}
                  </span>
                  <span
                    className="text-sm font-medium text-emerald-700 dark:text-emerald-400"
                    data-testid="bills-today-count"
                  >
                    {t(`${summary.today_paid_count} 笔`, `${summary.today_paid_count} bills`)}
                  </span>
                </div>
                <div
                  className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums"
                  data-testid="bills-today-breakdown"
                >
                  {breakdownEntries.map((entry, idx) => (
                    <React.Fragment key={entry.source}>
                      {idx > 0 && <span className="text-[#E5E2DC] dark:text-border">|</span>}
                      <span data-testid={`bills-today-breakdown-${entry.source}`}>
                        {entry.label}{' '}
                        <strong className="font-medium text-foreground">{entry.stats.count}</strong>{' '}
                        {t('笔', '')} ·{' '}
                        {formatMoney(entry.stats.gross_cents, 'usd', { compactWhole: true })}
                      </span>
                    </React.Fragment>
                  ))}
                </div>
              </>
            ) : (
              <div className="text-sm text-muted-foreground">—</div>
            )}
          </CardContent>
        </Card>

        <Card className="border-[#E5E2DC] dark:border-border bg-card" data-testid="bills-kpi-filtered">
          <CardContent className="p-4 sm:p-5">
            <div className="text-xs font-medium text-muted-foreground mb-3">
              {t('当前筛选统计', 'Filtered Summary')}
            </div>
            {loading && !summary ? (
              <div className="grid grid-cols-4 gap-3">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : summary && !isListSuspended ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('总笔数', 'Total')}</div>
                  <div className="text-lg font-bold text-foreground mt-0.5" data-testid="bills-filtered-count">
                    {summary.filtered_count}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('已付毛额', 'Paid Gross')}</div>
                  <div className="text-lg font-bold text-foreground mt-0.5" data-testid="bills-filtered-paid-gross">
                    {formatMoney(summary.filtered_paid_gross_cents, 'usd', { compactWhole: true })}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('已退款', 'Refunded')}</div>
                  <div
                    className={
                      summary.filtered_refunded_cents > 0
                        ? 'text-lg font-bold text-red-600 dark:text-red-400 mt-0.5'
                        : 'text-lg font-bold text-foreground mt-0.5'
                    }
                    data-testid="bills-filtered-refunded"
                  >
                    {formatMoney(summary.filtered_refunded_cents, 'usd', { compactWhole: true })}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-muted-foreground">{t('需复核', 'Review')}</div>
                  <div
                    className={
                      summary.filtered_review_count > 0
                        ? 'text-lg font-bold text-amber-700 dark:text-amber-400 mt-0.5'
                        : 'text-lg font-bold text-foreground mt-0.5'
                    }
                    data-testid="bills-filtered-review"
                  >
                    {summary.filtered_review_count}
                  </div>
                </div>
              </div>
            ) : (
              <div className="text-sm text-muted-foreground">—</div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Main Card: Filter Toolbar + Bulk Bar + Table / Mobile Cards + Pagination */}
      <div className="rounded-xl border border-[#E5E2DC] dark:border-border bg-card overflow-hidden">
        {/* Search & Filters */}
        <div className="p-3.5 sm:p-4 border-b border-[#E5E2DC] dark:border-border space-y-3 bg-[#F7F6F3]/40 dark:bg-muted/10">
          <div className="flex flex-wrap items-center gap-2">
            {/* Search form */}
            <form
              onSubmit={e => {
                e.preventDefault()
                const { q: trimmed, dates } = billSearchSubmission(searchInput)
                if (dates && datePreset !== 'all') {
                  setDatePreset(dates.preset)
                  setPaidFrom(dates.from)
                  setPaidTo(dates.to)
                }
                setOffset(0)
                setSubmittedQ(trimmed)
                updateUrlParams({ q: trimmed || null }, 'replace')
              }}
              className="flex items-center gap-1.5 flex-1 min-w-[240px] max-w-md"
            >
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  value={searchInput}
                  onChange={e => setSearchInput(e.target.value)}
                  placeholder={t(
                    '单号 / 支付方单号 / CD 订单号 / 客户号 / 邮箱 / 交易号...',
                    'Bill #, gateway order #, CD order #, customer #, email, tx ID...'
                  )}
                  className="pl-8 pr-8 h-9 text-xs bg-background"
                  data-testid="bills-search-input"
                />
                {searchInput && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchInput('')
                      setSubmittedQ('')
                      setOffset(0)
                      updateUrlParams({ q: null }, 'replace')
                    }}
                    className="absolute right-2.5 top-2.5 text-muted-foreground hover:text-foreground cursor-pointer"
                    aria-label={t('清空搜索', 'Clear search')}
                    data-testid="bills-search-clear"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              <Button
                type="submit"
                variant="outline"
                size="sm"
                className="h-9 bg-background"
                data-testid="bills-search-submit"
              >
                {t('搜索', 'Search')}
              </Button>
            </form>

            {/* Date Quick Toggle */}
            <div className="inline-flex items-center rounded-lg border border-[#E5E2DC] dark:border-border bg-background p-0.5">
              {(
                [
                  { id: 'all', zh: '全部', en: 'All' },
                  { id: 'today_shanghai', zh: '今日实付', en: 'Today' },
                  { id: 'last_7d', zh: '近 7 天', en: '7 Days' },
                  { id: 'custom', zh: '自定义', en: 'Custom' },
                ] as Array<{ id: DatePreset; zh: string; en: string }>
              ).map(preset => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    setDatePreset(preset.id)
                    setOffset(0)
                    if (preset.id !== 'custom') {
                      setErrorObj(null)
                    }
                  }}
                  data-testid={`bills-date-${preset.id}`}
                  className={
                    datePreset === preset.id
                      ? 'rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground cursor-pointer'
                      : 'rounded-md px-2.5 py-1 text-xs text-muted-foreground hover:text-foreground cursor-pointer'
                  }
                >
                  {locale === 'en' ? preset.en : preset.zh}
                </button>
              ))}
            </div>
          </div>

          {/* Custom Date Inputs (P2-2: validate before querying) */}
          {datePreset === 'custom' && (
            <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="bills-custom-date-range">
              <span className="text-muted-foreground">{t('实付日期 (UTC+8)', 'Paid Date (UTC+8)')}:</span>
              <Input
                type="date"
                value={paidFrom}
                onChange={e => {
                  setPaidFrom(e.target.value)
                  setOffset(0)
                }}
                className="w-[148px] h-8 text-xs bg-background tabular-nums"
                data-testid="bills-paid-from"
              />
              <span className="text-muted-foreground">–</span>
              <Input
                type="date"
                value={paidTo}
                onChange={e => {
                  setPaidTo(e.target.value)
                  setOffset(0)
                }}
                className="w-[148px] h-8 text-xs bg-background tabular-nums"
                data-testid="bills-paid-to"
              />
              {customDateValidation.needsInput && (
                <span className="text-muted-foreground" data-testid="bills-custom-date-hint">
                  {t('请选择起止日期（至少填写一项）后自动筛选', 'Choose at least one date to apply filter')}
                </span>
              )}
              {customDateValidation.error && (
                <span className="text-red-600 dark:text-red-400 font-medium" data-testid="bills-custom-date-error">
                  {customDateValidation.error}
                </span>
              )}
            </div>
          )}

          {/* Dropdown Filters Row */}
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={statusFilter}
              onValueChange={v => {
                setStatusFilter(v as 'all' | PaymentBillStatus)
                setOffset(0)
              }}
            >
              <SelectTrigger className="w-[138px] h-8 text-xs bg-background" data-testid="bills-filter-status">
                <SelectValue placeholder={t('支付状态', 'Status')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('全部支付状态', 'All Statuses')}</SelectItem>
                {PAYMENT_BILL_STATUSES.map(st => (
                  <SelectItem key={st} value={st}>
                    {translateBillStatus(st, locale)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            {/* P1-5: Only render Source dropdown when staff can view more than 1 source */}
            {effectiveSources.length > 1 && (
              <Select
                value={sourceFilter}
                onValueChange={v => {
                  const nextSource = v as 'all' | PaymentBillSource
                  setSourceFilter(nextSource)
                  setOffset(0)
                  updateUrlParams({ source: nextSource === 'all' ? null : nextSource }, 'replace')
                }}
              >
                <SelectTrigger className="w-[152px] h-8 text-xs bg-background" data-testid="bills-filter-source">
                  <SelectValue placeholder={t('账单来源', 'Source')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('全部来源', 'All Sources')}</SelectItem>
                  {effectiveSources.map(src => (
                    <SelectItem key={src} value={src} data-testid={`bills-source-option-${src}`}>
                      {translateBillSource(src, locale)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            <Select
              value={riskFilter}
              onValueChange={v => {
                setRiskFilter(v as 'all' | PaymentBillRiskStatus)
                setOffset(0)
              }}
            >
              <SelectTrigger className="w-[126px] h-8 text-xs bg-background" data-testid="bills-filter-risk">
                <SelectValue placeholder={t('风险状态', 'Risk')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('全部风险', 'All Risk')}</SelectItem>
                <SelectItem value="review">{t('仅需复核', 'Review Only')}</SelectItem>
                <SelectItem value="clear">{t('正常', 'Clear')}</SelectItem>
              </SelectContent>
            </Select>

            <Select
              value={sortBy}
              onValueChange={v => {
                setSortBy(v as SortOption)
                setOffset(0)
              }}
            >
              <SelectTrigger className="w-[146px] h-8 text-xs bg-background" data-testid="bills-sort-select">
                <SelectValue placeholder={t('排序方式', 'Sort')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="paid_desc">{t('实付时间倒序', 'Paid Time ↓')}</SelectItem>
                <SelectItem value="created_desc">{t('创建时间倒序', 'Created Time ↓')}</SelectItem>
                <SelectItem value="amount_desc">{t('金额从高到低', 'Amount ↓')}</SelectItem>
                <SelectItem value="number_desc">{t('单号倒序', 'Number ↓')}</SelectItem>
              </SelectContent>
            </Select>

            {hasActiveFilters && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 text-xs text-muted-foreground"
                onClick={resetFilters}
                data-testid="bills-reset-filters"
              >
                {t('重置筛选', 'Reset')}
              </Button>
            )}
          </div>
        </div>

        {/* Cross-page Bulk Selection Bar (hidden when list is suspended/not ready) */}
        {selectedMap.size > 0 && !isListSuspended && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E2DC] dark:border-border bg-[#F7F6F3] dark:bg-muted/40 px-4 py-2.5 text-xs"
            data-testid="bills-bulk-bar"
          >
            <div className="flex items-center gap-2 tabular-nums">
              <span className="font-semibold text-foreground" data-testid="bills-selected-count">
                {t(
                  `已选 ${selectedMap.size} / ${PAYMENT_BILL_PDF_LIMIT} 条`,
                  `${selectedMap.size} / ${PAYMENT_BILL_PDF_LIMIT} selected`
                )}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs text-muted-foreground"
                onClick={() => setSelectedMap(new Map())}
                data-testid="bills-clear-selection"
              >
                {t('清空已选', 'Clear')}
              </Button>
            </div>
            <Button
              type="button"
              size="sm"
              className="h-8 bg-primary text-primary-foreground hover:bg-primary/90"
              disabled={exportingBatch}
              onClick={() => void handleBatchExportPdf()}
              data-testid="bills-export-pdf-btn"
            >
              <FileDown className="h-3.5 w-3.5" />
              <span>
                {exportingBatch
                  ? t('导出 PDF 中...', 'Exporting PDF...')
                  : t('导出 PDF', 'Export PDF')}
              </span>
            </Button>
          </div>
        )}

        {/* Error / Invalid Date State (P2-2: never leave stale actionable table visible under an error!) */}
        {isListBlockedByError ? (
          <div className="p-5" data-testid="bills-stale-suspended">
            <Alert variant="destructive" data-testid="bills-load-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>
                {isCustomDateInvalid
                  ? t('日期筛选无效', 'Invalid Date Range')
                  : t('加载失败，请重试', 'Failed to load. Please retry.')}
              </AlertTitle>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span>{isCustomDateInvalid ? customDateValidation.error : error}</span>
                <div className="flex items-center gap-2">
                  {hasActiveFilters && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="bg-background"
                      onClick={resetFilters}
                    >
                      {t('重置筛选', 'Reset Filters')}
                    </Button>
                  )}
                  {!isCustomDateInvalid && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="bg-background"
                      onClick={triggerRefresh}
                    >
                      {t('重试', 'Retry')}
                    </Button>
                  )}
                </div>
              </AlertDescription>
            </Alert>
          </div>
        ) : isCustomDatePending ? (
          <div
            className="flex flex-col items-center justify-center gap-2.5 px-6 py-12 text-center"
            data-testid="bills-custom-date-pending"
          >
            <Calendar className="h-5 w-5 text-muted-foreground" />
            <div className="text-sm font-medium text-foreground">
              {t('请选择开始或结束日期以筛选', 'Select a start or end date to filter')}
            </div>
            <div className="text-xs text-muted-foreground">
              {t(
                '填写任意一端实付日期（按北京时间 UTC+8 统计）后将自动加载对应账单。',
                'Enter at least one paid date (Beijing Time, UTC+8) above to load matching bills.'
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-1 h-8 text-xs"
              onClick={() => {
                setDatePreset('all')
                setOffset(0)
                setErrorObj(null)
              }}
              data-testid="bills-custom-date-back-all"
            >
              {t('返回全部时间', 'Show All Dates')}
            </Button>
          </div>
        ) : loading && (!data || customDateAwaitingFetch) ? (
          <div className="p-6 space-y-3">
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-11 w-full" />
            <Skeleton className="h-11 w-full" />
          </div>
        ) : items.length === 0 ? (
          <div className="p-12 text-center text-sm text-muted-foreground" data-testid="bills-empty">
            {t('当前筛选条件下无支付账单。', 'No payment bills match the current filters.')}
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block">
              <Table data-testid="payment-bills-table">
                <TableHeader>
                  <TableRow className="border-b border-[#E5E2DC] dark:border-border">
                    <TableHead className="w-[36px] pl-3 pr-1">
                      <Checkbox
                        checked={allCurrentPageSelected}
                        disabled={exportablePageItems.length === 0}
                        onCheckedChange={c => handleTogglePageSelectAll(c === true)}
                        aria-label={t('全选本页可导出账单', 'Select exportable bills on page')}
                        data-testid="bills-select-page"
                      />
                    </TableHead>
                    <TableHead className="px-2.5">{t('单号 / 标题', 'Bill / Title')}</TableHead>
                    <TableHead className="px-2.5">{t('实付时间 (UTC+8)', 'Paid At (UTC+8)')}</TableHead>
                    <TableHead className="px-2.5 text-right">{t('金额', 'Amount')}</TableHead>
                    <TableHead className="px-2.5">{t('渠道 / 流水', 'Channel / Tx')}</TableHead>
                    <TableHead className="px-2.5">{t('客户 / 邮箱', 'Customer / Email')}</TableHead>
                    <TableHead className="px-2.5">{t('支付状态', 'Payment')}</TableHead>
                    <TableHead className="px-2.5">{t('风险状态', 'Risk')}</TableHead>
                    <TableHead className="pl-2 pr-3 text-right">{t('操作', 'Action')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map(row => {
                    const isSelfServe = row.source === 'self_serve_deposit'
                    const isStandardCheckout = row.source === 'standard_checkout'
                    const exportable = isBillPdfExportable(row)
                    const selected = exportable && selectedMap.has(row.bill_key)
                    const txId = row.transaction_id || row.paypal_order_id
                    const gatewayOrderRef = getBillGatewayOrderRef(row)
                    const primaryEmail = row.payer_email || row.recipient_email
                    const displayLabel = formatBillNumber(row.source, row.display_number)
                    const linkedOrders = getLinkedOrderRefsFromBill(row)
                    const timeHint = billListTimeHint(row.time_basis, locale)
                    return (
                      <TableRow
                        key={row.bill_key}
                        onClick={() => openBillDetail({ source: row.source, ref: row.ref }, 'push')}
                        className="cursor-pointer border-b border-[#E5E2DC]/70 dark:border-border hover:bg-[#F7F6F3]/60 dark:hover:bg-muted/30"
                        data-testid={`bill-row-${row.bill_key}`}
                      >
                        <TableCell
                          className="pl-3 pr-1"
                          onClick={e => e.stopPropagation()}
                        >
                          {exportable ? (
                            <Checkbox
                              checked={selected}
                              onCheckedChange={() => handleToggleRowSelect(row)}
                              aria-label={`Select ${displayLabel}`}
                              data-testid={`bill-checkbox-${row.bill_key}`}
                            />
                          ) : (
                            <Checkbox
                              checked={false}
                              disabled
                              aria-label={t(
                                '暂不支持导出 PDF',
                                'PDF export is unavailable'
                              )}
                              title={t(
                                '暂不支持导出 PDF',
                                'PDF export is unavailable'
                              )}
                              className="opacity-35 cursor-not-allowed"
                              data-testid={`bill-checkbox-disabled-${row.bill_key}`}
                            />
                          )}
                        </TableCell>
                        <TableCell className="px-2.5 max-w-[240px]">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-foreground tabular-nums">
                              {displayLabel}
                            </span>
                            {isSelfServe ? (
                              <Badge
                                variant="outline"
                                className="px-1.5 py-0 text-[10px] font-medium shrink-0 border-[#0B0B0B]/20 bg-[#F7F6F3] text-[#0B0B0B] dark:border-border dark:bg-muted dark:text-foreground"
                                data-testid={`bill-self-serve-badge-${row.bill_key}`}
                              >
                                {translateBillSource('self_serve_deposit', locale)}
                              </Badge>
                            ) : isStandardCheckout ? (
                              <Badge
                                variant="outline"
                                className="px-1.5 py-0 text-[10px] font-medium shrink-0 border-[#0B0B0B]/25 bg-[#F7F6F3] text-[#0B0B0B] dark:border-border dark:bg-muted dark:text-foreground"
                                data-testid={`bill-standard-checkout-badge-${row.bill_key}`}
                              >
                                {translateBillSource('standard_checkout', locale)}
                              </Badge>
                            ) : (
                              <Badge variant="muted" className="px-1.5 py-0 text-[10px] font-normal shrink-0">
                                {translateBillOrigin(row.origin, locale)}
                              </Badge>
                            )}
                          </div>
                          <div className="text-xs text-muted-foreground truncate mt-0.5">
                            {row.title || '—'}
                          </div>
                          {linkedOrders.length > 0 && (
                            <div
                              className="mt-1 flex flex-wrap items-center gap-1"
                              onClick={e => e.stopPropagation()}
                              data-testid={`bill-linked-orders-${row.bill_key}`}
                            >
                              {linkedOrders.slice(0, 2).map(ord => (
                                <Link
                                  key={ord.order_id}
                                  href={`/unified-orders?openId=${encodeURIComponent(ord.order_id)}`}
                                  className="inline-flex items-center rounded border border-[#E5E2DC] bg-[#F7F6F3] px-1.5 py-0 font-mono text-[10px] font-medium text-foreground hover:border-[#0B0B0B] dark:border-border dark:bg-muted"
                                >
                                  {ord.order_no}
                                </Link>
                              ))}
                              {linkedOrders.length > 2 && (
                                <span className="text-[10px] text-muted-foreground tabular-nums">
                                  +{linkedOrders.length - 2}
                                </span>
                              )}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="px-2.5 whitespace-nowrap">
                          <div className="text-xs font-medium text-foreground tabular-nums">
                            {formatShanghaiDateTime(row.paid_at, locale, { withSeconds: true })}
                          </div>
                          {timeHint && (
                            <div className="text-[10px] text-muted-foreground mt-0.5">{timeHint}</div>
                          )}
                        </TableCell>
                        <TableCell className="px-2.5 text-right whitespace-nowrap tabular-nums">
                          <div className="font-semibold text-foreground">
                            {formatMoney(row.gross_cents, row.currency_code)}
                          </div>
                          {row.refunded_cents > 0 && (
                            <div className="text-[11px] font-medium text-red-600 dark:text-red-400">
                              {t('已退', 'Ref')} {formatMoney(row.refunded_cents, row.currency_code)}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="px-2.5 max-w-[180px]">
                          <div className="text-xs text-foreground truncate">
                            {getBillPaymentMethodLabel(row, locale)}
                          </div>
                          {gatewayOrderRef && (
                            <div
                              className="flex items-center gap-1 text-[11px] text-foreground mt-0.5"
                              onClick={e => e.stopPropagation()}
                              data-testid={`bill-gateway-order-${row.bill_key}`}
                            >
                              <span className="text-[10px] text-muted-foreground shrink-0">
                                {t('支付方单号', 'Gateway #')}
                              </span>
                              <span className="font-mono font-medium truncate">
                                {gatewayOrderRef.length > 18 ? truncateId(gatewayOrderRef, 8, 5) : gatewayOrderRef}
                              </span>
                              <button
                                type="button"
                                className="text-muted-foreground hover:text-foreground shrink-0 cursor-pointer"
                                onClick={() =>
                                  void handleCopyText(
                                    `gw-${row.bill_key}`,
                                    gatewayOrderRef,
                                    t('支付方单号已复制', 'Gateway order # copied')
                                  )
                                }
                                aria-label={t('复制支付方单号', 'Copy gateway order #')}
                              >
                                {copiedKey === `gw-${row.bill_key}` ? (
                                  <Check className="h-3 w-3 text-emerald-600" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                              </button>
                            </div>
                          )}
                          {txId ? (
                            <div
                              className="flex items-center gap-1 text-[11px] text-muted-foreground mt-0.5"
                              onClick={e => e.stopPropagation()}
                            >
                              <span className="font-mono truncate">{truncateId(txId, 6, 4)}</span>
                              <button
                                type="button"
                                className="text-muted-foreground hover:text-foreground shrink-0 cursor-pointer"
                                onClick={() =>
                                  void handleCopyText(
                                    `tx-${row.bill_key}`,
                                    txId,
                                    t('流水号已复制', 'Tx ID copied')
                                  )
                                }
                                aria-label={t('复制流水号', 'Copy transaction ID')}
                              >
                                {copiedKey === `tx-${row.bill_key}` ? (
                                  <Check className="h-3 w-3 text-emerald-600" />
                                ) : (
                                  <Copy className="h-3 w-3" />
                                )}
                              </button>
                            </div>
                          ) : !gatewayOrderRef ? (
                            <div className="text-[11px] text-muted-foreground">—</div>
                          ) : null}
                        </TableCell>
                        <TableCell className="px-2.5 max-w-[175px]">
                          <div className="text-xs text-foreground truncate">
                            {primaryEmail || '—'}
                          </div>
                          {(row.customer_no || row.customer_name) && (
                            <div
                              className="flex items-center gap-1.5 text-[11px] text-muted-foreground truncate mt-0.5"
                              onClick={e => e.stopPropagation()}
                            >
                              {row.customer_no && (
                                permissions.canAccessCustomers ? (
                                  <Link
                                    href={`/customer-profiles?cus=${encodeURIComponent(row.customer_no)}`}
                                    className="font-mono font-medium text-foreground hover:underline shrink-0"
                                    data-testid={`bill-cus-${row.bill_key}`}
                                  >
                                    {row.customer_no}
                                  </Link>
                                ) : (
                                  <span
                                    className="font-mono font-medium text-foreground shrink-0"
                                    data-testid={`bill-cus-${row.bill_key}`}
                                  >
                                    {row.customer_no}
                                  </span>
                                )
                              )}
                              {row.customer_name && (
                                <span className="truncate">{row.customer_name}</span>
                              )}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="px-2.5 whitespace-nowrap">
                          <StatusDotPill
                            tone={billStatusTone(row.payment_status)}
                            label={translateBillStatus(row.payment_status, locale)}
                          />
                        </TableCell>
                        <TableCell className="px-2.5 whitespace-nowrap">
                          {row.risk_status === 'review' ? (
                            <StatusDotPill tone="amber" label={t('需复核', 'Review')} />
                          ) : (
                            <span className="text-xs text-muted-foreground">
                              {t('正常', 'Clear')}
                            </span>
                          )}
                        </TableCell>
                        <TableCell
                          className="pl-2 pr-3 text-right whitespace-nowrap"
                          onClick={e => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1">
                            {!isSelfServe && row.capabilities.can_copy_payment_url && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-7 w-7 p-0"
                                title={t('复制支付链接', 'Copy payment link')}
                                aria-label={t('复制支付链接', 'Copy payment link')}
                                disabled={copyingUrlKey === row.bill_key}
                                onClick={() => void handleQuickCopyPaymentUrl(row)}
                                data-testid={`bill-copy-link-${row.bill_key}`}
                              >
                                {copiedKey === `url-${row.bill_key}` ? (
                                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                              </Button>
                            )}
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              onClick={() => openBillDetail({ source: row.source, ref: row.ref }, 'push')}
                              data-testid={`bill-view-${row.bill_key}`}
                            >
                              {t('详情', 'View')}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>

            {/* Mobile Card Layout */}
            <div className="md:hidden divide-y divide-[#E5E2DC] dark:divide-border">
              {items.map(row => {
                const isSelfServe = row.source === 'self_serve_deposit'
                const isStandardCheckout = row.source === 'standard_checkout'
                const exportable = isBillPdfExportable(row)
                const selected = exportable && selectedMap.has(row.bill_key)
                const primaryEmail = row.payer_email || row.recipient_email
                const gatewayOrderRef = getBillGatewayOrderRef(row)
                const displayLabel = formatBillNumber(row.source, row.display_number)
                const linkedOrders = getLinkedOrderRefsFromBill(row)
                return (
                  <div
                    key={row.bill_key}
                    onClick={() => openBillDetail({ source: row.source, ref: row.ref }, 'push')}
                    className="p-4 space-y-2.5 bg-card cursor-pointer"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div className="pt-0.5" onClick={e => e.stopPropagation()}>
                          {exportable ? (
                            <Checkbox
                              checked={selected}
                              onCheckedChange={() => handleToggleRowSelect(row)}
                              aria-label={`Select ${displayLabel}`}
                            />
                          ) : (
                            <Checkbox
                              checked={false}
                              disabled
                              aria-label={t(
                                '暂不支持导出 PDF',
                                'PDF export is unavailable'
                              )}
                              className="opacity-35 cursor-not-allowed"
                            />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-semibold text-sm text-foreground tabular-nums">
                              {displayLabel}
                            </span>
                            {isSelfServe ? (
                              <Badge
                                variant="outline"
                                className="px-1.5 py-0 text-[10px] font-medium border-[#0B0B0B]/20 bg-[#F7F6F3] text-[#0B0B0B] dark:border-border dark:bg-muted dark:text-foreground"
                              >
                                {translateBillSource('self_serve_deposit', locale)}
                              </Badge>
                            ) : isStandardCheckout ? (
                              <Badge
                                variant="outline"
                                className="px-1.5 py-0 text-[10px] font-medium border-[#0B0B0B]/25 bg-[#F7F6F3] text-[#0B0B0B] dark:border-border dark:bg-muted dark:text-foreground"
                              >
                                {translateBillSource('standard_checkout', locale)}
                              </Badge>
                            ) : (
                              <Badge variant="muted" className="px-1.5 py-0 text-[10px]">
                                {translateBillOrigin(row.origin, locale)}
                              </Badge>
                            )}
                          </div>
                          <div className="text-xs text-muted-foreground truncate mt-0.5">
                            {row.title || '—'}
                          </div>
                          {linkedOrders.length > 0 && (
                            <div
                              className="mt-1 flex flex-wrap items-center gap-1"
                              onClick={e => e.stopPropagation()}
                            >
                              {linkedOrders.slice(0, 2).map(ord => (
                                <Link
                                  key={ord.order_id}
                                  href={`/unified-orders?openId=${encodeURIComponent(ord.order_id)}`}
                                  className="inline-flex items-center rounded border border-[#E5E2DC] bg-[#F7F6F3] px-1.5 py-0 font-mono text-[10px] font-medium text-foreground"
                                >
                                  {ord.order_no}
                                </Link>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="text-right tabular-nums shrink-0">
                        <div className="font-semibold text-sm text-foreground">
                          {formatMoney(row.gross_cents, row.currency_code)}
                        </div>
                        {row.refunded_cents > 0 && (
                          <div className="text-[11px] text-red-600 dark:text-red-400">
                            {t('已退', 'Ref')} {formatMoney(row.refunded_cents, row.currency_code)}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-1.5">
                        <StatusDotPill
                          tone={billStatusTone(row.payment_status)}
                          label={translateBillStatus(row.payment_status, locale)}
                        />
                        {row.risk_status === 'review' && (
                          <StatusDotPill tone="amber" label={t('需复核', 'Review')} />
                        )}
                      </div>
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {row.time_basis === 'missing_review'
                          ? billListTimeHint(row.time_basis, locale)
                          : formatShanghaiDateTime(row.paid_at, locale, { withSeconds: true })}
                      </span>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                      <span className="truncate">
                        {row.customer_no ? `${row.customer_no} · ` : ''}
                        {primaryEmail || row.customer_name || '—'}
                      </span>
                      <span className="shrink-0">
                        {getBillPaymentMethodLabel(row, locale)}
                        {gatewayOrderRef ? ` · ${gatewayOrderRef.length > 18 ? truncateId(gatewayOrderRef, 8, 5) : gatewayOrderRef}` : ''}
                      </span>
                    </div>
                  </div>
                )
              })}
            </div>
          </>
        )}

        {/* Pagination Footer */}
        {!isListSuspended && !(loading && customDateAwaitingFetch) && (
          <div className="flex flex-col gap-2 border-t border-[#E5E2DC] dark:border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between text-xs text-muted-foreground">
            <div className="tabular-nums" data-testid="bills-pagination-summary">
              {t(
                `显示第 ${visibleStart}–${visibleEnd} 条，共 ${total} 条（每页 ${PAGE_SIZE} 条）`,
                `Showing ${visibleStart}–${visibleEnd} of ${total} (${PAGE_SIZE} / page)`
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!hasPrev || loading}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                data-testid="bills-prev-page"
              >
                {t('上一页', 'Previous')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!hasNext || loading}
                onClick={() => setOffset(offset + PAGE_SIZE)}
                data-testid="bills-next-page"
              >
                {t('下一页', 'Next')}
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Create Payment Bill Sheet */}
      <CreatePaymentBillSheet
        open={createOpen}
        onOpenChange={handleCreateOpenChange}
        onCreated={handleBillCreated}
        onViewCreatedBill={displayId => {
          openBillDetail({ source: 'medusa_invoice', ref: displayId }, 'replace')
        }}
      />

      {/* Payment Bill Detail Sheet */}
      <PaymentBillDetailSheet
        billRef={activeBill}
        open={detailOpen}
        allowedSources={effectiveSources}
        onOpenChange={handleDetailOpenChange}
        onMutated={handleBillMutated}
      />
    </div>
  )
}

export default function PaymentBillsPage() {
  return (
    <React.Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-9 w-48" />
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Skeleton className="h-28 w-full rounded-xl" />
            <Skeleton className="h-28 w-full rounded-xl" />
          </div>
          <Skeleton className="h-96 w-full rounded-xl" />
        </div>
      }
    >
      <PaymentBillsContent />
    </React.Suspense>
  )
}
