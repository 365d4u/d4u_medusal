'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2,
} from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import {
  classifyPromotionMethodEditability,
  countPromotionRules,
  fetchAllPromotionsForStatusFilter,
  formatMarketingError,
  formatPromotionDiscountSummary,
  getLockedMarketingRecordIds,
  marketingApi,
  normalizePromotionCode,
  promotionToFormState,
  runMarketingRecordWrite,
  subscribeMarketingScopeRefresh,
  subscribeMarketingWriteLocks,
  summarizePromotionRules,
  translatePromotionStatus,
  triggerMarketingScopeRefresh,
  validateAndBuildPromotionCreatePayload,
  validateAndBuildPromotionUpdatePayload,
  waitForMarketingRecordWrite,
  type AdminPromotion,
  type PromotionDiscountMode,
  type PromotionFormState,
  type PromotionMethodReadOnlyReason,
  type PromotionStatus,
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
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

type StatusFilter = 'all' | PromotionStatus

const PAGE_SIZE = 25

function statusBadgeVariant(
  status: PromotionStatus | string
): 'default' | 'secondary' | 'outline' | 'muted' {
  if (status === 'active') return 'default'
  if (status === 'draft') return 'secondary'
  return 'muted'
}

function readOnlyMethodMessage(
  reason: PromotionMethodReadOnlyReason | undefined,
  t: (zh: string, en: string) => string
): string {
  switch (reason) {
    case 'buyget':
      return t(
        'BuyGet 复合优惠的折扣方法与购赠规则为只读保留，本次保存仅提交您修改的基础字段。',
        'BuyGet discount method and buy/target rules are preserved read-only.'
      )
    case 'partial_shipping':
      return t(
        '当前为部分/定额运费折扣（非 100% 全额免运），已锁定为只读原样保留，修改编码/状态不会覆盖运费规则。',
        'Partial/fixed shipping discount is preserved read-only; editing code/status will not overwrite it.'
      )
    case 'non_usd_fixed':
      return t(
        '当前为非 USD 币种固定金额折扣，已锁定为只读原样保留，修改编码/状态不会覆盖原币种与金额。',
        'Non-USD fixed discount is preserved read-only; editing code/status will not overwrite currency/amount.'
      )
    case 'currency_restricted':
      return t(
        '当前百分比/免运优惠带有币种限制，已锁定为只读原样保留，修改编码/状态不会解除币种限制。',
        'Currency-restricted percentage/shipping discount is preserved read-only; editing code/status will not clear its currency restriction.'
      )
    case 'unsupported_allocation':
      return t(
        '当前折扣使用了高级分摊方式（如 once 或自定义上限），已锁定为只读原样保留，不会静默改写。',
        'Advanced allocation scheme (e.g. once) is preserved read-only and will not be overwritten.'
      )
    default:
      return t(
        '当前折扣配置已锁定为只读原样保留，保存时仅提交您修改的基础字段。',
        'Existing discount configuration is preserved read-only.'
      )
  }
}

export function PromotionsPanel() {
  const { locale, t } = useAdminI18n()

  // List state
  const [searchInput, setSearchInput] = React.useState('')
  const [submittedQ, setSubmittedQ] = React.useState('')
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>('all')
  const [offset, setOffset] = React.useState(0)

  const [listState, setListState] = React.useState<'loading' | 'loaded' | 'error'>('loading')
  const [listError, setListError] = React.useState<string | null>(null)
  const [promotions, setPromotions] = React.useState<AdminPromotion[]>([])
  const [totalCount, setTotalCount] = React.useState(0)

  // Module-level cross-tab per-record write locks (P0-2 & P1-3)
  const [busyIds, setBusyIds] = React.useState<Set<string>>(() =>
    getLockedMarketingRecordIds('promotions')
  )
  React.useEffect(() => {
    setBusyIds(getLockedMarketingRecordIds('promotions'))
    return subscribeMarketingWriteLocks(() => {
      setBusyIds(getLockedMarketingRecordIds('promotions'))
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
  const [detailError, setDetailError] = React.useState<string | null>(null)
  const [loadedPromotion, setLoadedPromotion] = React.useState<AdminPromotion | null>(null)
  const [form, setForm] = React.useState<PromotionFormState>(() => promotionToFormState(null))
  const [fieldErrors, setFieldErrors] = React.useState<
    Partial<Record<'code' | 'limit' | 'value' | 'max_quantity' | 'general', string>>
  >({})

  const detailSeqRef = React.useRef(0)
  const detailAbortRef = React.useRef<AbortController | null>(null)

  // Delete dialog state
  const [deleteTarget, setDeleteTarget] = React.useState<AdminPromotion | null>(null)
  const [deleting, setDeleting] = React.useState(false)

  const loadPromotions = React.useCallback(async () => {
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
      if (activeStatus === 'all') {
        const res = await marketingApi.listPromotions(
          { q: activeQ || undefined, limit: PAGE_SIZE, offset: activeOffset },
          controller.signal
        )
        if (seq !== listSeqRef.current || controller.signal.aborted) return
        const rows = Array.isArray(res.promotions) ? res.promotions : []
        setPromotions(rows)
        setTotalCount(typeof res.count === 'number' ? res.count : rows.length)
        setListState('loaded')
      } else {
        // P1-2: Medusa GET /admin/promotions has .strict() without `status`;
        // scan ALL pages so items at rank >= 101 are never truncated.
        const scanned = await fetchAllPromotionsForStatusFilter(
          ({ limit, offset: pageOffset }) =>
            marketingApi.listPromotions(
              { q: activeQ || undefined, limit, offset: pageOffset },
              controller.signal
            )
        )
        if (seq !== listSeqRef.current || controller.signal.aborted) return
        const matched = scanned.promotions.filter(p => p.status === activeStatus)
        setPromotions(matched)
        setTotalCount(matched.length)
        setListState('loaded')
      }
    } catch (err) {
      if (seq !== listSeqRef.current || controller.signal.aborted) return
      setListState('error')
      setListError(formatMarketingError(err, locale, 'read'))
    }
  }, [locale])

  const loadPromotionsRef = React.useRef(loadPromotions)
  loadPromotionsRef.current = loadPromotions

  React.useEffect(() => {
    void loadPromotionsRef.current()
    return () => {
      listAbortRef.current?.abort()
    }
  }, [submittedQ, statusFilter, offset, loadPromotions])

  // P1-3 & P1-4: Refresh with latest filter when any promotion write completes (even from a prior tab mount)
  React.useEffect(() => {
    return subscribeMarketingScopeRefresh('promotions', () => {
      void loadPromotionsRef.current()
    })
  }, [])

  const visiblePromotions = React.useMemo(() => {
    if (statusFilter === 'all') return promotions
    return promotions.slice(offset, offset + PAGE_SIZE)
  }, [promotions, statusFilter, offset])

  const loadPromotionDetail = React.useCallback(
    async (id: string, targetInstanceId: number) => {
      const seq = ++detailSeqRef.current
      detailAbortRef.current?.abort()
      const controller = new AbortController()
      detailAbortRef.current = controller

      setDetailState('loading')
      setDetailError(null)
      setLoadedPromotion(null)
      setFieldErrors({})

      try {
        // P0-2 & P1-3: Wait for any in-flight mutation (even from a prior tab mount) before reading baseline!
        await waitForMarketingRecordWrite('promotions', id)
        if (
          seq !== detailSeqRef.current ||
          drawerInstanceRef.current !== targetInstanceId ||
          controller.signal.aborted
        ) {
          return
        }

        const promo = await marketingApi.getPromotion(id, controller.signal)
        if (
          seq !== detailSeqRef.current ||
          drawerInstanceRef.current !== targetInstanceId ||
          controller.signal.aborted
        ) {
          return
        }
        setLoadedPromotion(promo)
        setForm(promotionToFormState(promo))
        setDetailState('loaded')
      } catch (err) {
        if (
          seq !== detailSeqRef.current ||
          drawerInstanceRef.current !== targetInstanceId ||
          controller.signal.aborted
        ) {
          return
        }
        setDetailState('error')
        setDetailError(formatMarketingError(err, locale, 'read'))
      }
    },
    [locale]
  )

  const openCreateSheet = () => {
    detailAbortRef.current?.abort()
    const nextInstance = ++drawerInstanceRef.current
    setDrawerInstanceId(nextInstance)
    setEditorMode('create')
    setEditingId(null)
    setLoadedPromotion(null)
    setDetailState('loaded')
    setDetailError(null)
    setForm(promotionToFormState(null))
    setFieldErrors({})
    setSheetOpen(true)
  }

  const openEditSheet = (promo: AdminPromotion) => {
    const nextInstance = ++drawerInstanceRef.current
    setDrawerInstanceId(nextInstance)
    setEditorMode('edit')
    setEditingId(promo.id)
    setSheetOpen(true)
    void loadPromotionDetail(promo.id, nextInstance)
  }

  const handleCloseSheet = (nextOpen: boolean) => {
    setSheetOpen(nextOpen)
    if (!nextOpen) {
      ++drawerInstanceRef.current
      detailAbortRef.current?.abort()
    }
  }

  const handleQuickToggleStatus = async (promo: AdminPromotion) => {
    if (listState !== 'loaded') return
    const nextStatus: PromotionStatus = promo.status === 'active' ? 'inactive' : 'active'
    await runMarketingRecordWrite('promotions', promo.id, async () => {
      try {
        await marketingApi.updatePromotion(promo.id, { status: nextStatus })
        toast.success(
          nextStatus === 'active'
            ? t(`已启用 ${promo.code}`, `Activated ${promo.code}`)
            : t(`已停用 ${promo.code}`, `Deactivated ${promo.code}`)
        )
        triggerMarketingScopeRefresh('promotions')
      } catch (err) {
        toast.error(formatMarketingError(err, locale, 'write'))
      }
    })
  }

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault()
    const capturedInstanceId = drawerInstanceRef.current
    if (savingInstanceId === capturedInstanceId) return

    if (editorMode === 'create') {
      const check = validateAndBuildPromotionCreatePayload(form, locale)
      if (!check.valid || !check.payload) {
        setFieldErrors(check.errors)
        return
      }
      setFieldErrors({})
      setSavingInstanceId(capturedInstanceId)
      try {
        await marketingApi.createPromotion(check.payload)
        toast.success(t(`优惠码 ${check.payload.code} 已创建`, `Created ${check.payload.code}`))
        if (drawerInstanceRef.current === capturedInstanceId) {
          setSheetOpen(false)
        }
        triggerMarketingScopeRefresh('promotions')
      } catch (err) {
        if (drawerInstanceRef.current === capturedInstanceId) {
          setFieldErrors({ general: formatMarketingError(err, locale, 'write') })
        }
      } finally {
        setSavingInstanceId(prev => (prev === capturedInstanceId ? null : prev))
      }
      return
    }

    if (detailState !== 'loaded' || !loadedPromotion || !editingId) {
      return
    }
    const targetId = editingId
    const targetBaseline = loadedPromotion

    const check = validateAndBuildPromotionUpdatePayload(form, targetBaseline, locale)
    if (!check.valid || !check.payload) {
      setFieldErrors(check.errors)
      return
    }
    if (!check.hasChanges) {
      if (drawerInstanceRef.current === capturedInstanceId) {
        setSheetOpen(false)
      }
      return
    }

    setFieldErrors({})
    setSavingInstanceId(capturedInstanceId)
    const started = await runMarketingRecordWrite('promotions', targetId, async () => {
      try {
        await marketingApi.updatePromotion(targetId, check.payload!)
        toast.success(
          t(`优惠码 ${check.payload!.code || targetBaseline.code} 已保存`, 'Promotion saved')
        )
        if (drawerInstanceRef.current === capturedInstanceId) {
          setSheetOpen(false)
        }
        triggerMarketingScopeRefresh('promotions')
      } catch (err) {
        if (drawerInstanceRef.current === capturedInstanceId) {
          setFieldErrors({ general: formatMarketingError(err, locale, 'write') })
        }
      }
    })
    if (!started && drawerInstanceRef.current === capturedInstanceId) {
      setFieldErrors({
        general: t('该优惠码正在处理其他写入，请稍后重试。', 'Another write is in flight for this promotion.'),
      })
    }
    setSavingInstanceId(prev => (prev === capturedInstanceId ? null : prev))
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return
    const target = deleteTarget
    setDeleting(true)
    try {
      await runMarketingRecordWrite('promotions', target.id, async () => {
        try {
          await marketingApi.deletePromotion(target.id)
          toast.success(t(`已删除优惠码 ${target.code}`, `Deleted ${target.code}`))
          setDeleteTarget(null)
          triggerMarketingScopeRefresh('promotions')
        } catch (err) {
          toast.error(formatMarketingError(err, locale, 'write'))
        }
      })
    } finally {
      setDeleting(false)
    }
  }

  const methodEditability = React.useMemo(
    () => (editorMode === 'edit' && loadedPromotion ? classifyPromotionMethodEditability(loadedPromotion) : { editable: true }),
    [editorMode, loadedPromotion]
  )
  const preservedRuleLines = React.useMemo(
    () => (loadedPromotion ? summarizePromotionRules(loadedPromotion) : []),
    [loadedPromotion]
  )
  const writeLockedOnList = listState !== 'loaded'
  const isCurrentDrawerSaving = savingInstanceId === drawerInstanceId
  const isEditingTargetBusy = editorMode === 'edit' && Boolean(editingId && busyIds.has(editingId))
  const writeLockedInSheet = editorMode === 'edit' && detailState !== 'loaded'

  const canPrev = offset > 0
  const canNext = offset + PAGE_SIZE < totalCount

  return (
    <div className="space-y-4" data-testid="promotions-panel">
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
              placeholder={t('搜索优惠码...', 'Search code...')}
              data-testid="promotions-search-input"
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
              data-testid="promotions-status-filter"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('全部状态', 'All Statuses')}</SelectItem>
              <SelectItem value="active">{t('生效中', 'Active')}</SelectItem>
              <SelectItem value="draft">{t('草稿', 'Draft')}</SelectItem>
              <SelectItem value="inactive">{t('已停用', 'Inactive')}</SelectItem>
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
            onClick={() => void loadPromotions()}
            data-testid="promotions-refresh-btn"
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
            data-testid="create-promotion-btn"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t('新建优惠码', 'New Promotion')}</span>
          </Button>
        </div>
      </div>

      {/* 503 / Error Honest Alert */}
      {listState === 'error' && listError && (
        <Alert variant="destructive" data-testid="promotions-error-alert">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{t('优惠码数据加载失败', 'Failed to Load Promotions')}</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
            <span>{listError}</span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadPromotions()}
              data-testid="promotions-retry-btn"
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
          ) : visiblePromotions.length === 0 ? (
            <div
              className="flex flex-col items-center justify-center gap-2 py-12 text-xs text-muted-foreground"
              data-testid="promotions-empty"
            >
              <Tag className="h-5 w-5 text-muted-foreground" />
              <span>{t('暂无匹配的优惠码', 'No promotions found')}</span>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table data-testid="promotions-table">
                <TableHeader>
                  <TableRow className="bg-muted/50 hover:bg-muted/50">
                    <TableHead className="text-xs font-medium">{t('优惠码', 'Code')}</TableHead>
                    <TableHead className="text-xs font-medium">{t('折扣方案', 'Discount')}</TableHead>
                    <TableHead className="text-xs font-medium">{t('使用次数', 'Usage')}</TableHead>
                    <TableHead className="text-xs font-medium">{t('规则条件', 'Rules')}</TableHead>
                    <TableHead className="text-xs font-medium">{t('状态', 'Status')}</TableHead>
                    <TableHead className="text-right text-xs font-medium">{t('操作', 'Actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visiblePromotions.map(promo => {
                    const ruleCounts = countPromotionRules(promo)
                    const used = typeof promo.used === 'number' ? promo.used : 0
                    const limitLabel =
                      typeof promo.limit === 'number'
                        ? `${used} / ${promo.limit}`
                        : `${used} / ${t('不限', '∞')}`
                    const isBusy = busyIds.has(promo.id)

                    return (
                      <TableRow key={promo.id} data-testid={`promotion-row-${promo.id}`}>
                        <TableCell className="align-middle">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-foreground">
                              {promo.code}
                            </span>
                            <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                              {promo.is_automatic ? t('自动', 'Auto') : t('手动', 'Manual')}
                            </Badge>
                            {promo.type === 'buyget' && (
                              <Badge variant="muted" className="px-1.5 py-0 text-[10px]">
                                BuyGet
                              </Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-xs text-foreground">
                          {formatPromotionDiscountSummary(promo, locale)}
                        </TableCell>
                        <TableCell className="font-mono text-xs tabular-nums text-foreground/85">
                          {limitLabel}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {ruleCounts.total > 0
                            ? t(`${ruleCounts.total} 条规则`, `${ruleCounts.total} rule(s)`)
                            : t('无附加条件', 'None')}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={statusBadgeVariant(promo.status)}
                            className="text-[11px]"
                            data-testid={`promotion-status-${promo.id}`}
                          >
                            {translatePromotionStatus(promo.status, locale)}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-7 px-2 text-xs"
                              disabled={isBusy}
                              onClick={() => void handleQuickToggleStatus(promo)}
                              data-testid={`promotion-toggle-${promo.id}`}
                            >
                              {promo.status === 'active'
                                ? t('停用', 'Deactivate')
                                : t('启用', 'Activate')}
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 w-7 p-0"
                              onClick={() => openEditSheet(promo)}
                              data-testid={`promotion-edit-${promo.id}`}
                              title={t('编辑', 'Edit')}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 w-7 p-0 text-red-600 hover:bg-red-50 hover:text-red-700 dark:text-red-400 dark:hover:bg-red-950/50 dark:hover:text-red-300"
                              disabled={isBusy}
                              onClick={() => setDeleteTarget(promo)}
                              data-testid={`promotion-delete-${promo.id}`}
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
              data-testid="promotions-prev-page"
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
              data-testid="promotions-next-page"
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
          className="w-full sm:max-w-lg p-0 flex flex-col"
          data-testid="promotion-editor-sheet"
        >
          <SheetHeader>
            <SheetTitle className="text-base">
              {editorMode === 'create'
                ? t('新建优惠码', 'Create Promotion')
                : t('编辑优惠码', 'Edit Promotion')}
            </SheetTitle>
          </SheetHeader>

          <form onSubmit={handleSubmitForm} className="flex flex-1 flex-col min-h-0">
            <ScrollArea className="flex-1 px-6 py-4">
              {detailState === 'loading' ? (
                <div className="space-y-3" data-testid="promotion-detail-loading">
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-24 w-full" />
                </div>
              ) : detailState === 'error' && detailError ? (
                <Alert variant="destructive" data-testid="promotion-detail-error">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertTitle>{t('加载详情失败，已锁定保存', 'Failed to Load Detail — Save Locked')}</AlertTitle>
                  <AlertDescription className="space-y-2">
                    <p>{detailError}</p>
                    {editingId && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void loadPromotionDetail(editingId, drawerInstanceRef.current)}
                        data-testid="promotion-detail-retry"
                      >
                        {t('重试', 'Retry')}
                      </Button>
                    )}
                  </AlertDescription>
                </Alert>
              ) : (
                <div className="space-y-4">
                  {fieldErrors.general && (
                    <Alert variant="destructive" data-testid="promotion-form-error">
                      <AlertTriangle className="h-4 w-4" />
                      <AlertDescription>{fieldErrors.general}</AlertDescription>
                    </Alert>
                  )}

                  {/* Code */}
                  <div className="space-y-1.5">
                    <Label htmlFor="promo-code" className="text-xs font-medium">
                      {t('优惠码', 'Code')}
                    </Label>
                    <Input
                      id="promo-code"
                      value={form.code}
                      onChange={e =>
                        setForm(f => ({ ...f, code: normalizePromotionCode(e.target.value) }))
                      }
                      placeholder="SUMMER20"
                      data-testid="promo-code-input"
                      className="h-9 font-mono text-xs"
                    />
                    <p className="text-[11px] text-muted-foreground">
                      {t('2–64 位字母、数字、- 或 _（自动去空格）', '2–64 chars: A-Z, 0-9, - or _')}
                    </p>
                    {fieldErrors.code && (
                      <p className="text-xs text-red-600" data-testid="promo-code-error">
                        {fieldErrors.code}
                      </p>
                    )}
                  </div>

                  {/* Status + Limit */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label className="text-xs font-medium">{t('状态', 'Status')}</Label>
                      <Select
                        value={form.status}
                        onValueChange={v => setForm(f => ({ ...f, status: v as PromotionStatus }))}
                      >
                        <SelectTrigger className="h-9 text-xs" data-testid="promo-status-select">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="active">{t('生效中 (active)', 'Active')}</SelectItem>
                          <SelectItem value="draft">{t('草稿 (draft)', 'Draft')}</SelectItem>
                          <SelectItem value="inactive">{t('已停用 (inactive)', 'Inactive')}</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="promo-limit" className="text-xs font-medium">
                        {t('使用次数上限', 'Usage Limit')}
                      </Label>
                      <Input
                        id="promo-limit"
                        type="number"
                        min={1}
                        step={1}
                        disabled={form.is_automatic}
                        value={form.is_automatic ? '' : form.limit}
                        onChange={e => setForm(f => ({ ...f, limit: e.target.value }))}
                        placeholder={
                          form.is_automatic ? t('自动优惠不设上限', 'N/A for auto') : t('留空为不限', 'Unlimited')
                        }
                        data-testid="promo-limit-input"
                        className="h-9 text-xs"
                      />
                      {fieldErrors.limit && (
                        <p className="text-xs text-red-600">{fieldErrors.limit}</p>
                      )}
                    </div>
                  </div>

                  {/* Automatic Switch */}
                  <div className="flex items-center justify-between rounded-lg border border-border bg-muted/40 px-3 py-2.5">
                    <div className="text-xs font-medium text-foreground">
                      {t('自动生效（无需结账输码）', 'Apply automatically')}
                    </div>
                    <Switch
                      checked={form.is_automatic}
                      onCheckedChange={checked =>
                        setForm(f => ({
                          ...f,
                          is_automatic: checked,
                          limit: checked ? '' : f.limit,
                        }))
                      }
                      data-testid="promo-automatic-switch"
                    />
                  </div>

                  {/* Discount configuration (P0-1: non-lossless complex methods are read-only) */}
                  {!methodEditability.editable && loadedPromotion ? (
                    <div
                      className="space-y-1.5 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
                      data-testid="promo-method-readonly-notice"
                    >
                      <div className="flex items-center justify-between font-medium">
                        <span>{t('现有折扣方案（只读保留）', 'Discount Scheme (Read-Only)')}</span>
                        <span className="font-mono">
                          {formatPromotionDiscountSummary(loadedPromotion, locale)}
                        </span>
                      </div>
                      <p className="text-[11px] text-amber-900 dark:text-amber-300">
                        {readOnlyMethodMessage(methodEditability.reason, t)}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3 rounded-lg border border-border p-3.5">
                      <div className="space-y-1.5">
                        <Label className="text-xs font-medium">{t('折扣类型', 'Discount Type')}</Label>
                        <Select
                          value={form.discount_mode}
                          onValueChange={v => {
                            const mode = v as PromotionDiscountMode
                            setForm(f => ({
                              ...f,
                              discount_mode: mode,
                              value:
                                mode === 'free_shipping'
                                  ? '100'
                                  : mode === 'percentage' && f.discount_mode === 'free_shipping'
                                    ? '10'
                                    : f.value,
                            }))
                          }}
                        >
                          <SelectTrigger className="h-9 text-xs" data-testid="promo-discount-mode-select">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="percentage">
                              {t('百分比折扣（1–100%）', 'Percentage (1–100%)')}
                            </SelectItem>
                            <SelectItem value="fixed">
                              {t('固定金额减免（USD）', 'Fixed Amount (USD)')}
                            </SelectItem>
                            <SelectItem value="free_shipping">
                              {t('免运费（Shipping 100%）', 'Free Shipping')}
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>

                      {form.discount_mode !== 'free_shipping' && (
                        <>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div className="space-y-1.5">
                              <Label className="text-xs font-medium">
                                {t('作用对象', 'Target')}
                              </Label>
                              <Select
                                value={form.target_type}
                                onValueChange={v =>
                                  setForm(f => ({
                                    ...f,
                                    target_type: v as 'order' | 'items',
                                    allocation: v === 'order' ? 'across' : f.allocation,
                                  }))
                                }
                              >
                                <SelectTrigger className="h-9 text-xs" data-testid="promo-target-select">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="order">{t('整单（order）', 'Order')}</SelectItem>
                                  <SelectItem value="items">{t('商品（items）', 'Items')}</SelectItem>
                                </SelectContent>
                              </Select>
                            </div>

                            <div className="space-y-1.5">
                              <Label htmlFor="promo-value" className="text-xs font-medium">
                                {form.discount_mode === 'percentage'
                                  ? t('折扣百分比（1–100）', 'Percentage (1–100)')
                                  : t('减免金额（USD）', 'Amount (USD)')}
                              </Label>
                              <Input
                                id="promo-value"
                                type="text"
                                inputMode="decimal"
                                value={form.value}
                                onChange={e => setForm(f => ({ ...f, value: e.target.value }))}
                                placeholder={form.discount_mode === 'percentage' ? '15' : '25.00'}
                                data-testid="promo-value-input"
                                className="h-9 font-mono text-xs"
                              />
                              {fieldErrors.value && (
                                <p className="text-xs text-red-600" data-testid="promo-value-error">
                                  {fieldErrors.value}
                                </p>
                              )}
                            </div>
                          </div>

                          {form.target_type === 'items' && (
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                              <div className="space-y-1.5">
                                <Label className="text-xs font-medium">
                                  {t('分摊方式', 'Allocation')}
                                </Label>
                                <Select
                                  value={form.allocation}
                                  onValueChange={v =>
                                    setForm(f => ({ ...f, allocation: v as 'across' | 'each' }))
                                  }
                                >
                                  <SelectTrigger
                                    className="h-9 text-xs"
                                    data-testid="promo-allocation-select"
                                  >
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    <SelectItem value="across">
                                      {t('跨商品均摊（across）', 'Across items')}
                                    </SelectItem>
                                    <SelectItem value="each">
                                      {t('逐件减免（each）', 'Each item')}
                                    </SelectItem>
                                  </SelectContent>
                                </Select>
                              </div>

                              {form.allocation === 'each' && (
                                <div className="space-y-1.5">
                                  <Label htmlFor="promo-max-qty" className="text-xs font-medium">
                                    {t('单品最大适用件数', 'Max Quantity')}
                                  </Label>
                                  <Input
                                    id="promo-max-qty"
                                    type="number"
                                    min={1}
                                    step={1}
                                    value={form.max_quantity}
                                    onChange={e =>
                                      setForm(f => ({ ...f, max_quantity: e.target.value }))
                                    }
                                    data-testid="promo-max-quantity-input"
                                    className="h-9 font-mono text-xs"
                                  />
                                  {fieldErrors.max_quantity && (
                                    <p className="text-xs text-red-600">
                                      {fieldErrors.max_quantity}
                                    </p>
                                  )}
                                </div>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {/* Read-only usage & preserved rules summary when editing */}
                  {editorMode === 'edit' && loadedPromotion && (
                    <div
                      className="space-y-2 rounded-lg border border-border bg-muted/40 p-3 text-xs"
                      data-testid="promo-readonly-summary"
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-muted-foreground">{t('已使用次数', 'Used')}</span>
                        <span className="font-mono font-medium tabular-nums">
                          {loadedPromotion.used ?? 0}
                          {typeof loadedPromotion.limit === 'number'
                            ? ` / ${loadedPromotion.limit}`
                            : ''}
                        </span>
                      </div>
                      {loadedPromotion.campaign?.name && (
                        <div className="flex items-center justify-between">
                          <span className="text-muted-foreground">{t('关联活动', 'Campaign')}</span>
                          <span className="font-medium">{loadedPromotion.campaign.name}</span>
                        </div>
                      )}
                      {preservedRuleLines.length > 0 && (
                        <div className="space-y-1 border-t border-border pt-2">
                          <div className="font-medium text-foreground/85">
                            {t(
                              `已保留条件规则（${preservedRuleLines.length} 条，编辑保存不覆盖）`,
                              `Preserved rules (${preservedRuleLines.length}, untouched on save)`
                            )}
                          </div>
                          <ul className="space-y-0.5 font-mono text-[11px] text-muted-foreground">
                            {preservedRuleLines.map((line, i) => (
                              <li key={`${line}-${i}`} className="truncate">
                                {line}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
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
                disabled={isCurrentDrawerSaving || isEditingTargetBusy || writeLockedInSheet}
                data-testid="promo-save-btn"
              >
                {isCurrentDrawerSaving ? t('保存中...', 'Saving...') : t('保存', 'Save')}
              </Button>
            </SheetFooter>
          </form>
        </SheetContent>
      </Sheet>

      {/* Delete Confirmation Dialog */}
      <Dialog open={Boolean(deleteTarget)} onOpenChange={open => !open && setDeleteTarget(null)}>
        <DialogContent data-testid="promotion-delete-dialog">
          <DialogHeader>
            <DialogTitle>{t('确认删除优惠码', 'Delete Promotion')}</DialogTitle>
            <DialogDescription>
              {deleteTarget
                ? t(
                    `删除后优惠码 ${deleteTarget.code} 将立即失效且不可恢复。`,
                    `Promotion ${deleteTarget.code} will be permanently deleted.`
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
              data-testid="promotion-delete-confirm-btn"
            >
              {deleting ? t('删除中...', 'Deleting...') : t('确认删除', 'Delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
