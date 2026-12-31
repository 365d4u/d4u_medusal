'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ListChecks,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react'
import { formatVariantTitleDisplay } from '@d4u/contracts/product-option-display'
import type { AdminProductSummary, AdminProductVariant } from '@/lib/admin-types'
import { formatDateTime, formatMajorMoney } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import {
  clearPriceListUnverified,
  diffPriceListPricesForBatch,
  fetchAllPriceListPricesStrict,
  formatMarketingError,
  getLockedMarketingRecordIds,
  getUnverifiedPriceListIds,
  isUncertainWriteError,
  markPriceListUnverified,
  marketingApi,
  normalizePriceListPrice,
  priceListToFormState,
  runMarketingRecordWrite,
  subscribeMarketingScopeRefresh,
  subscribeMarketingWriteLocks,
  subscribeUnverifiedPriceLists,
  translatePriceListStatus,
  translatePriceListType,
  triggerMarketingScopeRefresh,
  validateAndBuildPriceListPayload,
  validateAndBuildPriceListUpdatePayload,
  waitForMarketingRecordWrite,
  type AdminPriceList,
  type NormalizedPriceListPrice,
  type PriceListDraftRow,
  type PriceListFormState,
  type PriceListStatus,
  type PriceListType,
} from '@/lib/phase4-marketing-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Sheet,
  SheetContent,
  SheetFooter,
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

type StatusFilter = 'all' | PriceListStatus

const PAGE_SIZE = 25

function extractBaseUsdPrice(variant: AdminProductVariant): number | null {
  if (!Array.isArray(variant.prices)) return null
  const match = variant.prices.find(
    p =>
      (p.currency_code || '').toLowerCase() === 'usd' &&
      !p.price_list_id &&
      (!p.rules || Object.keys(p.rules).length === 0)
  )
  if (match && typeof match.amount === 'number' && Number.isFinite(match.amount)) {
    return match.amount
  }
  const anyUsd = variant.prices.find(p => (p.currency_code || '').toLowerCase() === 'usd')
  return anyUsd && typeof anyUsd.amount === 'number' && Number.isFinite(anyUsd.amount)
    ? anyUsd.amount
    : null
}

function formatWindow(
  startsAt: string | null | undefined,
  endsAt: string | null | undefined,
  t: (zh: string, en: string) => string
): string {
  const startText = startsAt ? formatDateTime(startsAt) : t('立即生效', 'Immediate')
  const endText = endsAt ? formatDateTime(endsAt) : t('长期有效', 'No expiry')
  return `${startText} → ${endText}`
}

export function PriceListsPanel() {
  const { locale, t } = useAdminI18n()

  // List state
  const [searchInput, setSearchInput] = React.useState('')
  const [submittedQ, setSubmittedQ] = React.useState('')
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>('all')
  const [offset, setOffset] = React.useState(0)

  const [listState, setListState] = React.useState<'loading' | 'loaded' | 'error'>('loading')
  const [listError, setListError] = React.useState<string | null>(null)
  const [priceLists, setPriceLists] = React.useState<AdminPriceList[]>([])
  const [totalCount, setTotalCount] = React.useState(0)

  // Module-level cross-tab per-record write locks (P0-2 & P1-3)
  const [busyIds, setBusyIds] = React.useState<Set<string>>(() =>
    getLockedMarketingRecordIds('price-lists')
  )
  React.useEffect(() => {
    setBusyIds(getLockedMarketingRecordIds('price-lists'))
    return subscribeMarketingWriteLocks(() => {
      setBusyIds(getLockedMarketingRecordIds('price-lists'))
    })
  }, [])

  // Module-level cross-drawer / cross-tab unverified records (R3 P1-2)
  const [unverifiedIds, setUnverifiedIds] = React.useState<Set<string>>(() =>
    getUnverifiedPriceListIds()
  )
  React.useEffect(() => {
    setUnverifiedIds(getUnverifiedPriceListIds())
    return subscribeUnverifiedPriceLists(() => {
      setUnverifiedIds(getUnverifiedPriceListIds())
    })
  }, [])

  const listSeqRef = React.useRef(0)
  const listAbortRef = React.useRef<AbortController | null>(null)
  const queryRef = React.useRef({ submittedQ, statusFilter, offset })
  queryRef.current = { submittedQ, statusFilter, offset }

  // Sheet editor state + strict drawer instance guard (P0-2)
  const [sheetOpen, setSheetOpen] = React.useState(false)
  const [drawerInstanceId, setDrawerInstanceId] = React.useState(0)
  const drawerInstanceRef = React.useRef(0)
  const [savingInstanceId, setSavingInstanceId] = React.useState<number | null>(null)

  const [editorMode, setEditorMode] = React.useState<'create' | 'edit'>('create')
  const [editingId, setEditingId] = React.useState<string | null>(null)
  const [detailState, setDetailState] = React.useState<'idle' | 'loading' | 'loaded' | 'error'>('idle')
  const [detailErrorTitle, setDetailErrorTitle] = React.useState<string | null>(null)
  const [detailError, setDetailError] = React.useState<string | null>(null)
  const [createUncertainLocked, setCreateUncertainLocked] = React.useState(false)
  const [createUncertainError, setCreateUncertainError] = React.useState<string | null>(null)
  const [loadedPriceList, setLoadedPriceList] = React.useState<AdminPriceList | null>(null)
  const [form, setForm] = React.useState<PriceListFormState>(() => priceListToFormState(null))
  const [fieldErrors, setFieldErrors] = React.useState<
    Partial<Record<'title' | 'starts_at' | 'ends_at' | 'general', string>>
  >({})

  // Variant prices editor state
  const [originalEditablePrices, setOriginalEditablePrices] = React.useState<
    NormalizedPriceListPrice[]
  >([])
  const [preservedNonEditableCount, setPreservedNonEditableCount] = React.useState(0)
  const [draftRows, setDraftRows] = React.useState<PriceListDraftRow[]>([])
  const [priceRowErrors, setPriceRowErrors] = React.useState<Record<string, string>>({})

  // Variant picker state
  const [variantQuery, setVariantQuery] = React.useState('')
  const [variantSearching, setVariantSearching] = React.useState(false)
  const [variantSearchError, setVariantSearchError] = React.useState<string | null>(null)
  const [searchProducts, setSearchProducts] = React.useState<AdminProductSummary[]>([])
  const [hasSearchedVariants, setHasSearchedVariants] = React.useState(false)

  const detailSeqRef = React.useRef(0)
  const detailAbortRef = React.useRef<AbortController | null>(null)
  const pickerAbortRef = React.useRef<AbortController | null>(null)

  // Delete dialog state
  const [deleteTarget, setDeleteTarget] = React.useState<AdminPriceList | null>(null)
  const [deleting, setDeleting] = React.useState(false)

  const loadPriceLists = React.useCallback(async () => {
    const seq = ++listSeqRef.current
    listAbortRef.current?.abort()
    const controller = new AbortController()
    listAbortRef.current = controller

    // P1-4: Always read the latest filter/search/offset from queryRef
    const {
      submittedQ: activeQ,
      statusFilter: activeStatus,
      offset: activeOffset,
    } = queryRef.current

    setListState('loading')
    setListError(null)
    try {
      const res = await marketingApi.listPriceLists(
        {
          q: activeQ || undefined,
          status: activeStatus === 'all' ? undefined : activeStatus,
          limit: PAGE_SIZE,
          offset: activeOffset,
        },
        controller.signal
      )
      if (seq !== listSeqRef.current || controller.signal.aborted) return
      const rows = Array.isArray(res.price_lists) ? res.price_lists : []
      setPriceLists(rows)
      setTotalCount(typeof res.count === 'number' ? res.count : rows.length)
      setListState('loaded')
    } catch (err) {
      if (seq !== listSeqRef.current || controller.signal.aborted) return
      setListState('error')
      setListError(formatMarketingError(err, locale, 'read'))
    }
  }, [locale])

  const loadPriceListsRef = React.useRef(loadPriceLists)
  loadPriceListsRef.current = loadPriceLists

  React.useEffect(() => {
    void loadPriceListsRef.current()
    return () => {
      listAbortRef.current?.abort()
    }
  }, [submittedQ, statusFilter, offset, loadPriceLists])

  // P1-3 & P1-4: Refresh with latest filter when any price-list write completes (even across tab mounts)
  React.useEffect(() => {
    return subscribeMarketingScopeRefresh('price-lists', () => {
      void loadPriceListsRef.current()
    })
  }, [])

  const loadPriceListDetail = React.useCallback(
    async (id: string, targetInstanceId: number) => {
      const seq = ++detailSeqRef.current
      detailAbortRef.current?.abort()
      const controller = new AbortController()
      detailAbortRef.current = controller

      setDetailState('loading')
      setDetailErrorTitle(null)
      setDetailError(null)
      setLoadedPriceList(null)
      setOriginalEditablePrices([])
      setPreservedNonEditableCount(0)
      setDraftRows([])
      setFieldErrors({})
      setPriceRowErrors({})

      try {
        // P0-2 & P1-3: Wait for any in-flight mutation (even from a prior tab mount) before reading baseline!
        await waitForMarketingRecordWrite('price-lists', id)
        if (
          seq !== detailSeqRef.current ||
          drawerInstanceRef.current !== targetInstanceId ||
          controller.signal.aborted
        ) {
          return
        }

        // P1-1 + P1-2: Strict ID match + complete pagination integrity check (hard-locks on incomplete/503)
        const [pl, allPricesRes] = await Promise.all([
          marketingApi.getPriceList(id, controller.signal),
          fetchAllPriceListPricesStrict(({ limit, offset: pageOffset }) =>
            marketingApi.listPriceListPrices(id, { limit, offset: pageOffset }, controller.signal)
          ),
        ])
        if (
          seq !== detailSeqRef.current ||
          drawerInstanceRef.current !== targetInstanceId ||
          controller.signal.aborted
        ) {
          return
        }

        const editable: NormalizedPriceListPrice[] = []
        const rows: PriceListDraftRow[] = []
        let preserved = 0

        for (const raw of allPricesRes.prices) {
          const norm = normalizePriceListPrice(raw)
          if (!norm) {
            preserved += 1
            continue
          }
          if (norm.currency_code !== 'usd' || norm.has_extra_rules) {
            preserved += 1
            continue
          }
          editable.push(norm)
          rows.push({
            id: norm.id,
            variant_id: norm.variant_id,
            currency_code: 'usd',
            amount_input: String(norm.amount),
            product_title: raw.price_set?.variant?.product?.title || undefined,
            variant_title: raw.price_set?.variant?.title || undefined,
            sku: raw.price_set?.variant?.sku ?? null,
          })
        }

        setLoadedPriceList(pl)
        setForm(priceListToFormState(pl))
        setOriginalEditablePrices(editable)
        setPreservedNonEditableCount(preserved)
        setDraftRows(rows)
        setDetailState('loaded')
        // R3 P1-2: Clear record-level unverified lock ONLY after full detail + complete prices reload succeeds
        clearPriceListUnverified(id)
      } catch (err) {
        if (
          seq !== detailSeqRef.current ||
          drawerInstanceRef.current !== targetInstanceId ||
          controller.signal.aborted
        ) {
          return
        }
        setDetailState('error')
        setDetailErrorTitle(null)
        setDetailError(formatMarketingError(err, locale, 'read'))
      }
    },
    [locale]
  )

  const resetPickerState = () => {
    pickerAbortRef.current?.abort()
    setVariantQuery('')
    setVariantSearchError(null)
    setSearchProducts([])
    setHasSearchedVariants(false)
    setVariantSearching(false)
  }

  const openCreateSheet = () => {
    detailAbortRef.current?.abort()
    resetPickerState()
    const nextInstance = ++drawerInstanceRef.current
    setDrawerInstanceId(nextInstance)
    setEditorMode('create')
    setEditingId(null)
    setLoadedPriceList(null)
    setDetailState('loaded')
    setDetailErrorTitle(null)
    setDetailError(null)
    setCreateUncertainLocked(false)
    setCreateUncertainError(null)
    setForm(priceListToFormState(null))
    setOriginalEditablePrices([])
    setPreservedNonEditableCount(0)
    setDraftRows([])
    setFieldErrors({})
    setPriceRowErrors({})
    setSheetOpen(true)
  }

  const openEditSheet = (pl: AdminPriceList) => {
    resetPickerState()
    const nextInstance = ++drawerInstanceRef.current
    setDrawerInstanceId(nextInstance)
    setEditorMode('edit')
    setEditingId(pl.id)
    setCreateUncertainLocked(false)
    setCreateUncertainError(null)
    setSheetOpen(true)
    void loadPriceListDetail(pl.id, nextInstance)
  }

  const handleCloseSheet = (nextOpen: boolean) => {
    setSheetOpen(nextOpen)
    if (!nextOpen) {
      ++drawerInstanceRef.current
      detailAbortRef.current?.abort()
      pickerAbortRef.current?.abort()
    }
  }

  const handleSearchVariants = async () => {
    pickerAbortRef.current?.abort()
    const controller = new AbortController()
    pickerAbortRef.current = controller

    setVariantSearching(true)
    setVariantSearchError(null)
    try {
      const res = await marketingApi.searchProductsForVariants(variantQuery, 15, controller.signal)
      if (controller.signal.aborted) return
      setSearchProducts(Array.isArray(res.products) ? res.products : [])
      setHasSearchedVariants(true)
    } catch (err) {
      if (controller.signal.aborted) return
      setVariantSearchError(formatMarketingError(err, locale, 'read'))
    } finally {
      if (!controller.signal.aborted) {
        setVariantSearching(false)
      }
    }
  }

  const handleAddVariantRow = (product: AdminProductSummary, variant: AdminProductVariant) => {
    const baseUsd = extractBaseUsdPrice(variant)
    setDraftRows(prev => {
      const existingIdx = prev.findIndex(
        r => r.variant_id === variant.id && r.currency_code === 'usd'
      )
      if (existingIdx >= 0) {
        const existing = prev[existingIdx]
        if (existing.marked_deleted) {
          const next = [...prev]
          next[existingIdx] = {
            ...existing,
            marked_deleted: false,
            product_title: product.title,
            variant_title: variant.title,
            sku: variant.sku ?? existing.sku,
            base_usd_amount: baseUsd,
          }
          return next
        }
        return prev
      }
      return [
        ...prev,
        {
          variant_id: variant.id,
          currency_code: 'usd',
          amount_input: baseUsd !== null ? String(baseUsd) : '',
          product_title: product.title,
          variant_title: variant.title,
          sku: variant.sku ?? null,
          base_usd_amount: baseUsd,
        },
      ]
    })
  }

  const handleToggleRemoveRow = (index: number) => {
    setDraftRows(prev => {
      const target = prev[index]
      if (!target) return prev
      if (!target.id) {
        return prev.filter((_, i) => i !== index)
      }
      return prev.map((r, i) =>
        i === index ? { ...r, marked_deleted: !r.marked_deleted } : r
      )
    })
  }

  const handleQuickToggleStatus = async (pl: AdminPriceList) => {
    if (listState !== 'loaded' || getUnverifiedPriceListIds().has(pl.id)) return
    const nextStatus: PriceListStatus = pl.status === 'active' ? 'draft' : 'active'
    await runMarketingRecordWrite('price-lists', pl.id, async () => {
      try {
        await marketingApi.updatePriceList(pl.id, { status: nextStatus })
        toast.success(
          nextStatus === 'active'
            ? t(`已启用 ${pl.title}`, `Activated ${pl.title}`)
            : t(`已设为草稿 ${pl.title}`, `Set ${pl.title} to draft`)
        )
        triggerMarketingScopeRefresh('price-lists')
      } catch (err) {
        if (isUncertainWriteError(err)) {
          markPriceListUnverified(pl.id)
          triggerMarketingScopeRefresh('price-lists')
        }
        toast.error(formatMarketingError(err, locale, 'write'))
      }
    })
  }

  const batchPreview = React.useMemo(
    () => diffPriceListPricesForBatch(originalEditablePrices, draftRows, locale),
    [originalEditablePrices, draftRows, locale]
  )

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault()
    const capturedInstanceId = drawerInstanceRef.current
    if (savingInstanceId === capturedInstanceId) return

    if (editorMode === 'create') {
      if (createUncertainLocked) return
      const metaCheck = validateAndBuildPriceListPayload(form, locale)
      const priceDiff = diffPriceListPricesForBatch([], draftRows, locale)
      if (!metaCheck.valid || !metaCheck.payload || !priceDiff.valid) {
        setFieldErrors(metaCheck.errors)
        setPriceRowErrors(priceDiff.errors)
        return
      }
      setFieldErrors({})
      setPriceRowErrors({})
      setSavingInstanceId(capturedInstanceId)
      try {
        await marketingApi.createPriceList({
          ...metaCheck.payload,
          ...(priceDiff.batch.create && priceDiff.batch.create.length > 0
            ? { prices: priceDiff.batch.create }
            : {}),
        })
        toast.success(
          t(`价目表「${metaCheck.payload.title}」已创建`, `Created ${metaCheck.payload.title}`)
        )
        if (drawerInstanceRef.current === capturedInstanceId) {
          setSheetOpen(false)
        }
        triggerMarketingScopeRefresh('price-lists')
      } catch (err) {
        const errText = formatMarketingError(err, locale, 'write')
        if (isUncertainWriteError(err)) {
          // R3: Lock Create submit on 503/uncertain outcome to prevent duplicate price list IDs
          triggerMarketingScopeRefresh('price-lists')
          if (drawerInstanceRef.current === capturedInstanceId) {
            setCreateUncertainLocked(true)
            setCreateUncertainError(
              t(
                `创建结果未确认（${errText}），上游可能已生成该价目表，已锁定提交防止重复创建。请刷新列表核实是否已生成。`,
                `Creation outcome is unconfirmed (${errText}). The price list may already exist; submit is locked to prevent duplicates. Refresh the list to verify.`
              )
            )
          }
        } else if (drawerInstanceRef.current === capturedInstanceId) {
          setFieldErrors({ general: errText })
        }
      } finally {
        setSavingInstanceId(prev => (prev === capturedInstanceId ? null : prev))
      }
      return
    }

    if (detailState !== 'loaded' || !loadedPriceList || !editingId) {
      return
    }
    const targetId = editingId
    const targetBaseline = loadedPriceList

    const metaCheck = validateAndBuildPriceListUpdatePayload(form, targetBaseline, locale)
    const priceDiff = diffPriceListPricesForBatch(originalEditablePrices, draftRows, locale)

    if (!metaCheck.valid || !metaCheck.payload || !priceDiff.valid) {
      setFieldErrors(metaCheck.errors)
      setPriceRowErrors(priceDiff.errors)
      return
    }

    if (!metaCheck.hasMetadataChanges && !priceDiff.hasChanges) {
      if (drawerInstanceRef.current === capturedInstanceId) {
        setSheetOpen(false)
      }
      return
    }

    setFieldErrors({})
    setPriceRowErrors({})
    setSavingInstanceId(capturedInstanceId)

    const isDeactivating =
      targetBaseline.status === 'active' && metaCheck.payload.status === 'draft'

    const started = await runMarketingRecordWrite('price-lists', targetId, async () => {
      let batchCommitted = false
      let metaCommitted = false
      try {
        // P0-2 (R2) & P0-3 (R1) Directional write ordering:
        // - active -> draft: deactivate FIRST, then update prices (never publish new draft prices while still active!)
        // - draft -> active (or status unchanged): update & verify prices FIRST, then update/activate metadata!
        if (isDeactivating) {
          if (metaCheck.hasMetadataChanges) {
            await marketingApi.updatePriceList(targetId, metaCheck.payload!)
            metaCommitted = true
          }
          if (priceDiff.hasChanges) {
            await marketingApi.batchPriceListPrices(targetId, priceDiff.batch)
            batchCommitted = true
          }
        } else {
          if (priceDiff.hasChanges) {
            await marketingApi.batchPriceListPrices(targetId, priceDiff.batch)
            batchCommitted = true
          }
          if (metaCheck.hasMetadataChanges) {
            await marketingApi.updatePriceList(targetId, metaCheck.payload!)
            metaCommitted = true
          }
        }

        toast.success(
          t(`价目表「${metaCheck.payload!.title || targetBaseline.title}」已保存`, 'Price list saved')
        )
        if (drawerInstanceRef.current === capturedInstanceId) {
          setSheetOpen(false)
        }
        triggerMarketingScopeRefresh('price-lists')
      } catch (err) {
        const errText = formatMarketingError(err, locale, 'write')
        if (batchCommitted || metaCommitted) {
          // Partial success: step 1 succeeded, step 2 failed/unconfirmed -> mark record unverified & hard-lock until full reload!
          markPriceListUnverified(targetId)
          triggerMarketingScopeRefresh('price-lists')
          if (drawerInstanceRef.current === capturedInstanceId) {
            setDetailState('error')
            setDetailErrorTitle(
              t(
                '部分保存成功，已锁定保存请重新加载核实',
                'Partial Save — Writes Locked Until Reload'
              )
            )
            setDetailError(
              metaCommitted
                ? t(
                    `价目表已停用/更新基本信息，但变体特价批量更新未能确认（${errText}）。已锁定列表快捷启用，请点击「重新加载核实」同步最新价格明细。`,
                    `Price list status/metadata updated, but variant price batch could not be confirmed (${errText}). Quick activation is locked until you reload details and prices.`
                  )
                : t(
                    `变体特价已更新，但价目表基本信息/状态未能保存（${errText}）。已锁定列表快捷启用，请点击「重新加载核实」同步最新数据。`,
                    `Variant prices were updated, but price list metadata/status failed (${errText}). Quick activation is locked until you reload details and prices.`
                  )
            )
          }
        } else if (isUncertainWriteError(err)) {
          // R3 P1-1 & P1-2: Uncertain outcome (503 / timeout / unconfirmed batch or status response):
          // Mark record unverified across drawer close/tab switches & hard-lock until full reload!
          markPriceListUnverified(targetId)
          triggerMarketingScopeRefresh('price-lists')
          if (drawerInstanceRef.current === capturedInstanceId) {
            setDetailState('error')
            setDetailErrorTitle(
              t(
                '结果待核实，已锁定保存请先重新加载',
                'Outcome Uncertain — Writes Locked Until Reload'
              )
            )
            setDetailError(
              t(
                `写入结果未能确认（${errText}），上游可能已写入，禁止直接重试或快捷启用。请先点击「重新加载核实」。`,
                `Write outcome could not be confirmed (${errText}). Upstream may have committed; direct retry and quick activation are locked until you reload to verify.`
              )
            )
          }
        } else if (drawerInstanceRef.current === capturedInstanceId) {
          setFieldErrors({ general: errText })
        }
      }
    })

    if (!started && drawerInstanceRef.current === capturedInstanceId) {
      setFieldErrors({
        general: t('该价目表正在处理其他写入，请稍后重试。', 'Another write is in flight for this price list.'),
      })
    }
    setSavingInstanceId(prev => (prev === capturedInstanceId ? null : prev))
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return
    const target = deleteTarget
    setDeleting(true)
    try {
      await runMarketingRecordWrite('price-lists', target.id, async () => {
        try {
          await marketingApi.deletePriceList(target.id)
          clearPriceListUnverified(target.id)
          toast.success(t(`已删除价目表「${target.title}」`, `Deleted ${target.title}`))
          setDeleteTarget(null)
          triggerMarketingScopeRefresh('price-lists')
        } catch (err) {
          toast.error(formatMarketingError(err, locale, 'write'))
        }
      })
    } finally {
      setDeleting(false)
    }
  }

  const writeLockedOnList = listState !== 'loaded'
  const isCurrentDrawerSaving = savingInstanceId === drawerInstanceId
  const isEditingTargetBusy = editorMode === 'edit' && Boolean(editingId && busyIds.has(editingId))
  const writeLockedInSheet = editorMode === 'edit' && detailState !== 'loaded'
  const activeDraftVariantIds = React.useMemo(
    () => new Set(draftRows.filter(r => !r.marked_deleted).map(r => r.variant_id)),
    [draftRows]
  )

  const canPrev = offset > 0
  const canNext = offset + PAGE_SIZE < totalCount

  return (
    <div className="space-y-4" data-testid="price-lists-panel">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <form
          className="flex flex-wrap items-center gap-2 min-w-0 flex-1"
          onSubmit={e => {
            e.preventDefault()
            setOffset(0)
            setSubmittedQ(searchInput.trim())
          }}
        >
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
              placeholder={t('搜索价目表名称...', 'Search price list...')}
              data-testid="price-lists-search-input"
              className="h-9 bg-background pl-8 text-xs"
            />
          </div>
          <Select
            value={statusFilter}
            onValueChange={v => {
              setOffset(0)
              setStatusFilter(v as StatusFilter)
            }}
          >
            <SelectTrigger
              className="h-9 w-36 bg-background text-xs"
              data-testid="price-lists-status-filter"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('全部状态', 'All Statuses')}</SelectItem>
              <SelectItem value="active">{t('生效中', 'Active')}</SelectItem>
              <SelectItem value="draft">{t('草稿', 'Draft')}</SelectItem>
            </SelectContent>
          </Select>
          <Button type="submit" variant="outline" size="sm" className="h-9">
            {t('查询', 'Search')}
          </Button>
        </form>

        <div className="flex items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9"
            onClick={() => void loadPriceLists()}
            data-testid="price-lists-refresh-btn"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>{t('刷新', 'Refresh')}</span>
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-9 bg-primary text-primary-foreground hover:bg-primary/90"
            disabled={writeLockedOnList}
            onClick={openCreateSheet}
            data-testid="create-price-list-btn"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t('新建特价表', 'New Price List')}</span>
          </Button>
        </div>
      </div>

      {/* 503 / Error Alert */}
      {listState === 'error' && listError && (
        <Alert variant="destructive" data-testid="price-lists-error-alert">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{t('特价价目表加载失败', 'Failed to Load Price Lists')}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{listError}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadPriceLists()}
              data-testid="price-lists-retry-btn"
            >
              {t('重试', 'Retry')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* Table */}
      <Card className="border-border bg-card shadow-none">
        <CardContent className="p-0">
          {listState === 'loading' ? (
            <div className="space-y-2.5 p-4">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : listState === 'error' ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
              <Lock className="h-4 w-4" />
              <span>{t('写操作已锁定，请重试加载列表。', 'Writes locked until list loads.')}</span>
            </div>
          ) : priceLists.length === 0 ? (
            <div
              className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-muted-foreground"
              data-testid="price-lists-empty"
            >
              <ListChecks className="h-5 w-5 text-muted-foreground" />
              <span>{t('暂无特价价目表', 'No price lists found')}</span>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table data-testid="price-lists-table">
                <TableHeader>
                  <TableRow className="bg-muted/50 hover:bg-muted/50">
                    <TableHead className="text-xs font-medium">{t('价目表名称', 'Title')}</TableHead>
                    <TableHead className="text-xs font-medium">{t('类型', 'Type')}</TableHead>
                    <TableHead className="text-xs font-medium">{t('生效时段', 'Schedule')}</TableHead>
                    <TableHead className="text-xs font-medium">{t('状态', 'Status')}</TableHead>
                    <TableHead className="text-right text-xs font-medium">{t('操作', 'Actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {priceLists.map(pl => {
                    const isBusy = busyIds.has(pl.id)
                    const isUnverified = unverifiedIds.has(pl.id)
                    return (
                      <TableRow key={pl.id} data-testid={`price-list-row-${pl.id}`}>
                        <TableCell className="max-w-[280px] align-middle">
                          <div className="truncate text-xs font-semibold text-foreground">
                            {pl.title}
                          </div>
                          {pl.description && (
                            <div className="truncate text-[11px] text-muted-foreground mt-0.5">
                              {pl.description}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <Badge variant="outline" className="text-[11px]">
                            {translatePriceListType(pl.type, locale)}
                          </Badge>
                        </TableCell>
                        <TableCell className="font-mono text-[11px] text-foreground/85 whitespace-nowrap">
                          {formatWindow(pl.starts_at, pl.ends_at, t)}
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge
                              variant={pl.status === 'active' ? 'default' : 'secondary'}
                              className="text-[11px]"
                              data-testid={`price-list-status-${pl.id}`}
                            >
                              {translatePriceListStatus(pl.status, locale)}
                            </Badge>
                            {isUnverified && (
                              <Badge
                                variant="outline"
                                className="border-amber-300 bg-amber-50 text-[10px] text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                                data-testid={`price-list-unverified-badge-${pl.id}`}
                                title={t(
                                  '请点击编辑重新加载详情与全部价格明细核实',
                                  'Open Edit to reload details and prices to verify'
                                )}
                              >
                                {t('待核实', 'Unverified')}
                              </Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              disabled={isBusy || isUnverified}
                              onClick={() => void handleQuickToggleStatus(pl)}
                              data-testid={`price-list-toggle-${pl.id}`}
                              title={
                                isUnverified
                                  ? t(
                                      '价格状态待核实，请先打开编辑抽屉重载特价明细',
                                      'Unverified price changes; open Edit to reload prices first'
                                    )
                                  : undefined
                              }
                            >
                              {pl.status === 'active'
                                ? t('转草稿', 'Set Draft')
                                : t('启用', 'Activate')}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 w-7 p-0"
                              onClick={() => openEditSheet(pl)}
                              data-testid={`price-list-edit-${pl.id}`}
                              title={t('编辑与管理特价', 'Edit & Manage Prices')}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 w-7 p-0 text-red-600 hover:bg-red-50 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-950/50 dark:hover:text-red-300"
                              disabled={isBusy}
                              onClick={() => setDeleteTarget(pl)}
                              data-testid={`price-list-delete-${pl.id}`}
                              title={t('删除', 'Delete')}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Pagination */}
      {listState === 'loaded' && (canPrev || canNext) && (
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span className="tabular-nums">
            {t(`共 ${totalCount} 条`, `${totalCount} total`)}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8"
              disabled={!canPrev}
              onClick={() => setOffset(o => Math.max(0, o - PAGE_SIZE))}
            >
              {t('上一页', 'Previous')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8"
              disabled={!canNext}
              onClick={() => setOffset(o => o + PAGE_SIZE)}
            >
              {t('下一页', 'Next')}
            </Button>
          </div>
        </div>
      )}

      {/* Create / Edit Sheet */}
      <Sheet open={sheetOpen} onOpenChange={handleCloseSheet}>
        <SheetContent
          side="right"
          className="w-full sm:max-w-2xl p-0 flex flex-col"
          data-testid="price-list-editor-sheet"
        >
          <SheetHeader>
            <SheetTitle className="text-base">
              {editorMode === 'create'
                ? t('新建特价价目表', 'Create Price List')
                : t('编辑特价价目表与变体特价', 'Edit Price List & Variant Prices')}
            </SheetTitle>
          </SheetHeader>

          <form onSubmit={handleSubmitForm} className="flex flex-1 flex-col min-h-0">
            <ScrollArea className="flex-1 px-6 py-4">
              {detailState === 'loading' ? (
                <div className="space-y-3" data-testid="price-list-detail-loading">
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-20 w-full" />
                  <Skeleton className="h-40 w-full" />
                </div>
              ) : detailState === 'error' && detailError ? (
                <Alert variant="destructive" data-testid="price-list-detail-error">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>
                    {detailErrorTitle ||
                      t('加载详情或特价明细失败，已锁定保存', 'Detail/Prices Load Failed — Save Locked')}
                  </AlertTitle>
                  <AlertDescription className="space-y-2">
                    <p>{detailError}</p>
                    {editingId && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void loadPriceListDetail(editingId, drawerInstanceRef.current)}
                        data-testid="price-list-detail-retry"
                      >
                        {t('重新加载', 'Reload')}
                      </Button>
                    )}
                  </AlertDescription>
                </Alert>
              ) : (
                <div className="space-y-5">
                  {createUncertainLocked && createUncertainError && (
                    <Alert variant="destructive" data-testid="price-list-create-uncertain-alert">
                      <AlertTriangle className="h-4 w-4" />
                      <AlertTitle>
                        {t('创建结果未确认，已锁定重复提交', 'Creation Unconfirmed — Submit Locked')}
                      </AlertTitle>
                      <AlertDescription className="space-y-2">
                        <p>{createUncertainError}</p>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            triggerMarketingScopeRefresh('price-lists')
                            handleCloseSheet(false)
                          }}
                          data-testid="price-list-create-verify-close"
                        >
                          {t('关闭并刷新列表核实', 'Close & Refresh List')}
                        </Button>
                      </AlertDescription>
                    </Alert>
                  )}

                  {fieldErrors.general && (
                    <Alert variant="destructive" data-testid="price-list-form-error">
                      <AlertTriangle className="h-4 w-4" />
                      <AlertDescription>{fieldErrors.general}</AlertDescription>
                    </Alert>
                  )}

                  {/* Metadata */}
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1.5 sm:col-span-2">
                        <Label htmlFor="pl-title" className="text-xs font-medium">
                          {t('价目表名称', 'Title')}
                        </Label>
                        <Input
                          id="pl-title"
                          value={form.title}
                          onChange={e => setForm(f => ({ ...f, title: e.target.value }))}
                          placeholder={t('例如：黑五限时特价', 'e.g. Black Friday Sale')}
                          data-testid="pl-title-input"
                          className="h-9 text-xs"
                        />
                        {fieldErrors.title && (
                          <p className="text-xs text-red-600" data-testid="pl-title-error">
                            {fieldErrors.title}
                          </p>
                        )}
                      </div>

                      <div className="space-y-1.5 sm:col-span-2">
                        <Label htmlFor="pl-description" className="text-xs font-medium">
                          {t('说明', 'Description')}
                        </Label>
                        <Textarea
                          id="pl-description"
                          rows={2}
                          value={form.description}
                          onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
                          placeholder={t('可选备注', 'Optional note')}
                          data-testid="pl-description-input"
                          className="text-xs"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label className="text-xs font-medium">{t('类型', 'Type')}</Label>
                        <Select
                          value={form.type}
                          onValueChange={v => setForm(f => ({ ...f, type: v as PriceListType }))}
                        >
                          <SelectTrigger className="h-9 text-xs" data-testid="pl-type-select">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="sale">{t('限时特价 (sale)', 'Sale')}</SelectItem>
                            <SelectItem value="override">{t('价格覆写 (override)', 'Override')}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="space-y-1.5">
                        <Label className="text-xs font-medium">{t('状态', 'Status')}</Label>
                        <Select
                          value={form.status}
                          onValueChange={v => setForm(f => ({ ...f, status: v as PriceListStatus }))}
                        >
                          <SelectTrigger className="h-9 text-xs" data-testid="pl-status-select">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="active">{t('生效中 (active)', 'Active')}</SelectItem>
                            <SelectItem value="draft">{t('草稿 (draft)', 'Draft')}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="pl-starts-at" className="text-xs font-medium">
                          {t('生效时间', 'Starts At')}
                        </Label>
                        <Input
                          id="pl-starts-at"
                          type="datetime-local"
                          value={form.starts_at}
                          onChange={e => setForm(f => ({ ...f, starts_at: e.target.value }))}
                          data-testid="pl-starts-at-input"
                          className="h-9 font-mono text-xs"
                        />
                        {fieldErrors.starts_at && (
                          <p className="text-xs text-red-600">{fieldErrors.starts_at}</p>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="pl-ends-at" className="text-xs font-medium">
                          {t('失效时间', 'Ends At')}
                        </Label>
                        <Input
                          id="pl-ends-at"
                          type="datetime-local"
                          value={form.ends_at}
                          onChange={e => setForm(f => ({ ...f, ends_at: e.target.value }))}
                          data-testid="pl-ends-at-input"
                          className="h-9 font-mono text-xs"
                        />
                        {fieldErrors.ends_at && (
                          <p className="text-xs text-red-600" data-testid="pl-ends-at-error">
                            {fieldErrors.ends_at}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Variant Special Prices Section */}
                  <div className="space-y-3 border-t border-border pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-semibold text-foreground">
                          {t('变体 USD 特价明细', 'Variant USD Special Prices')}
                        </span>
                        <Badge variant="muted" className="text-[10px] tabular-nums">
                          {draftRows.filter(r => !r.marked_deleted).length}
                        </Badge>
                      </div>
                      {editorMode === 'edit' && batchPreview.hasChanges && (
                        <span
                          className="font-mono text-[11px] text-foreground/85"
                          data-testid="pl-batch-diff-summary"
                        >
                          +{batchPreview.summary.createCount} / ~{batchPreview.summary.updateCount} / -
                          {batchPreview.summary.deleteCount}
                        </span>
                      )}
                    </div>

                    {preservedNonEditableCount > 0 && (
                      <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground">
                        {t(
                          `另有 ${preservedNonEditableCount} 条非 USD 或带阶梯/规则条件的特价记录已自动保留，本次保存不会修改。`,
                          `${preservedNonEditableCount} non-USD or rule-scoped price(s) preserved untouched.`
                        )}
                      </div>
                    )}

                    {/* Variant Picker */}
                    <div className="rounded-lg border border-border bg-muted/40 p-3 space-y-2.5">
                      <div className="flex items-center gap-2">
                        <Input
                          value={variantQuery}
                          onChange={e => setVariantQuery(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              void handleSearchVariants()
                            }
                          }}
                          placeholder={t('搜索商品名称或 SKU 添加变体...', 'Search product or SKU to add variant...')}
                          data-testid="pl-variant-search-input"
                          className="h-8 bg-background text-xs"
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-8 shrink-0"
                          disabled={variantSearching}
                          onClick={() => void handleSearchVariants()}
                          data-testid="pl-variant-search-btn"
                        >
                          <Search className="h-3.5 w-3.5" />
                          <span>{variantSearching ? t('搜索中', '...') : t('搜变体', 'Find')}</span>
                        </Button>
                      </div>

                      {variantSearchError && (
                        <p className="text-xs text-red-600">{variantSearchError}</p>
                      )}

                      {hasSearchedVariants && (
                        <div
                          className="max-h-40 overflow-y-auto rounded-md border border-border bg-card divide-y divide-border"
                          data-testid="pl-variant-search-results"
                        >
                          {searchProducts.length === 0 ? (
                            <div className="p-2.5 text-center text-xs text-muted-foreground">
                              {t('未找到匹配商品', 'No matching products')}
                            </div>
                          ) : (
                            searchProducts.flatMap(product =>
                              (product.variants || []).map(variant => {
                                const alreadyAdded = activeDraftVariantIds.has(variant.id)
                                const baseUsd = extractBaseUsdPrice(variant)
                                return (
                                  <div
                                    key={variant.id}
                                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                                    data-testid={`pl-variant-option-${variant.id}`}
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="truncate font-medium text-foreground">
                                        {product.title} · {variant.title}
                                      </div>
                                      <div className="flex items-center gap-2 font-mono text-[10px] text-muted-foreground">
                                        <span>{variant.sku || variant.id}</span>
                                        {baseUsd !== null && (
                                          <span>
                                            {t('原价', 'Base')}: {formatMajorMoney(baseUsd, 'usd')}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                    <Button
                                      type="button"
                                      variant={alreadyAdded ? 'secondary' : 'outline'}
                                      size="sm"
                                      className="h-7 px-2 text-[11px] shrink-0"
                                      disabled={alreadyAdded}
                                      onClick={() => handleAddVariantRow(product, variant)}
                                      data-testid={`pl-variant-add-${variant.id}`}
                                    >
                                      {alreadyAdded ? t('已添加', 'Added') : t('添加', 'Add')}
                                    </Button>
                                  </div>
                                )
                              })
                            )
                          )}
                        </div>
                      )}
                    </div>

                    {/* Active Draft Variant Price Rows */}
                    {draftRows.length === 0 ? (
                      <div
                        className="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground"
                        data-testid="pl-prices-empty"
                      >
                        {t('暂无 USD 特价变体，请通过上方搜索添加。', 'No USD variant prices yet. Search above to add.')}
                      </div>
                    ) : (
                      <div className="rounded-lg border border-border overflow-hidden">
                        <Table data-testid="pl-prices-table">
                          <TableHeader>
                            <TableRow className="bg-muted/50 hover:bg-muted/50">
                              <TableHead className="text-[11px]">{t('商品变体', 'Variant')}</TableHead>
                              <TableHead className="w-36 text-[11px]">{t('特价（USD）', 'Sale Price (USD)')}</TableHead>
                              <TableHead className="w-16 text-right text-[11px]">{t('操作', 'Action')}</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {draftRows.map((row, idx) => {
                              const errKey = row.id || `new:${row.variant_id}`
                              const rowError = priceRowErrors[errKey]
                              return (
                                <TableRow
                                  key={`${row.id || 'new'}-${row.variant_id}`}
                                  className={row.marked_deleted ? 'bg-red-50/60 dark:bg-red-950/35 opacity-70' : undefined}
                                  data-testid={`pl-price-row-${row.variant_id}`}
                                >
                                  <TableCell className="align-middle">
                                    <div
                                      className={`text-xs font-medium ${row.marked_deleted ? 'line-through text-red-700 dark:text-red-400' : 'text-foreground'}`}
                                    >
                                      {row.product_title
                                        ? `${row.product_title}${row.variant_title ? ` · ${formatVariantTitleDisplay(row.variant_title)}` : ''}`
                                        : formatVariantTitleDisplay(row.variant_title) || row.variant_id}
                                    </div>
                                    <div className="font-mono text-[10px] text-muted-foreground">
                                      {row.sku ? `${row.sku} · ` : ''}
                                      {row.variant_id}
                                      {row.base_usd_amount !== null && row.base_usd_amount !== undefined
                                        ? ` · ${t('原价', 'Base')} ${formatMajorMoney(row.base_usd_amount, 'usd')}`
                                        : ''}
                                    </div>
                                  </TableCell>
                                  <TableCell className="align-middle">
                                    <Input
                                      type="text"
                                      inputMode="decimal"
                                      disabled={row.marked_deleted}
                                      value={row.amount_input}
                                      onChange={e => {
                                        const val = e.target.value
                                        setDraftRows(prev =>
                                          prev.map((item, i) =>
                                            i === idx ? { ...item, amount_input: val } : item
                                          )
                                        )
                                      }}
                                      placeholder="199.00"
                                      data-testid={`pl-price-input-${row.variant_id}`}
                                      className="h-8 font-mono text-xs"
                                    />
                                    {rowError && (
                                      <p className="mt-1 text-[11px] text-red-600">{rowError}</p>
                                    )}
                                  </TableCell>
                                  <TableCell className="text-right align-middle">
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      className="h-7 w-7 p-0"
                                      onClick={() => handleToggleRemoveRow(idx)}
                                      data-testid={`pl-price-remove-${row.variant_id}`}
                                      title={
                                        row.marked_deleted
                                          ? t('撤销移除', 'Undo Remove')
                                          : t('移除', 'Remove')
                                      }
                                    >
                                      {row.marked_deleted ? (
                                        <RotateCcw className="h-3.5 w-3.5 text-muted-foreground" />
                                      ) : (
                                        <Trash2 className="h-3.5 w-3.5 text-red-600" />
                                      )}
                                    </Button>
                                  </TableCell>
                                </TableRow>
                              )
                            })}
                          </TableBody>
                        </Table>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </ScrollArea>

            <SheetFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleCloseSheet(false)}
              >
                {t('取消', 'Cancel')}
              </Button>
              <Button
                type="submit"
                size="sm"
                className="bg-primary text-primary-foreground hover:bg-primary/90"
                disabled={
                  isCurrentDrawerSaving ||
                  isEditingTargetBusy ||
                  writeLockedInSheet ||
                  createUncertainLocked
                }
                data-testid="price-list-save-btn"
              >
                {isCurrentDrawerSaving ? t('保存中...', 'Saving...') : t('保存', 'Save')}
              </Button>
            </SheetFooter>
          </form>
        </SheetContent>
      </Sheet>

      {/* Delete Confirmation Dialog */}
      <Dialog open={Boolean(deleteTarget)} onOpenChange={open => !open && setDeleteTarget(null)}>
        <DialogContent data-testid="price-list-delete-dialog">
          <DialogHeader>
            <DialogTitle>{t('确认删除特价价目表', 'Delete Price List')}</DialogTitle>
            <DialogDescription>
              {deleteTarget
                ? t(
                    `删除后「${deleteTarget.title}」及其全部变体特价配置将立即失效且不可恢复。`,
                    `Price list "${deleteTarget.title}" and all its variant prices will be permanently deleted.`
                  )
                : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDeleteTarget(null)}
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
              data-testid="price-list-delete-confirm-btn"
            >
              {deleting ? t('删除中...', 'Deleting...') : t('确认删除', 'Delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
