'use client'

import * as React from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ChevronRight,
  Eye,
  FolderTree,
  Loader2,
  Lock,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Tag,
} from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type {
  AdminProductCategory,
  AdminProductSummary,
  AdminProductTag,
  CustomProductPricingSpec,
} from '@/lib/admin-types'
import { translateProductStatus } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import {
  formatCustomProductPricingDisplay,
  formatNativeOrderMajorAmount,
  isStoredSpecSelfServeEnabled,
  productHintsCustomQuote,
  projectCategoryTree,
  resolveEditableVariantBaseUsdPrice,
  resolveHighCustomCategoryIds,
} from '@/lib/phase2-domains'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  formatProductPublishStatusError,
  getProductPublishToggleTarget,
  updateProductPublishStatus,
  type ProductPublishStatus,
} from '@/lib/phase3-api'
import {
  filterSelectableSalesChannels,
  PHASE4_PRODUCT_LIST_FIELDS,
  phase4CatalogApi,
  resolveDefaultCreateSalesChannelIds,
  resolveStoreDefaults,
  type AdminSalesChannel,
  type AdminStoreRecord,
} from '@/lib/phase4-catalog-api'
import { CategoryEditorSheet } from '@/components/products/category-editor-sheet'
import { OptionGovernanceTab } from '@/components/products/option-governance-tab'
import { ProductEditorSheet } from '@/components/products/product-editor-sheet'
import { TagManagerDialog } from '@/components/products/tag-manager-dialog'
import { parseProductsPageTabParam } from '@/lib/option-governance'

const PAGE_SIZE = 20
const TAXONOMY_PAGE_SIZE = 200

function resolveDisplayVariantPrice(
  product: AdminProductSummary,
  locale: 'zh-CN' | 'en'
): string | null {
  for (const v of product.variants || []) {
    const baseUsd = resolveEditableVariantBaseUsdPrice(v)
    if (baseUsd.kind === 'found') {
      return formatNativeOrderMajorAmount(baseUsd.price.amount, 'usd', locale)
    }
    const first = v.prices?.[0]
    if (first && typeof first.amount === 'number' && Number.isFinite(first.amount)) {
      return formatNativeOrderMajorAmount(first.amount, first.currency_code, locale)
    }
  }
  return null
}

function ProductsAndCategoriesPageInner() {
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()
  const router = useRouter()
  const searchParams = useSearchParams()

  const canWriteNative = permissions.canWriteNativeProducts
  const canPublishProducts = permissions.canPublishProducts
  const tabFromUrl = parseProductsPageTabParam(searchParams.get('tab'))
  const [mainTab, setMainTab] = React.useState<'products' | 'categories' | 'options'>(tabFromUrl)
  const [optionGroupCount, setOptionGroupCount] = React.useState<number | null>(null)

  React.useEffect(() => {
    setMainTab(tabFromUrl)
  }, [tabFromUrl])

  const handleMainTabChange = React.useCallback(
    (next: 'products' | 'categories' | 'options') => {
      setMainTab(next)
      const params = new URLSearchParams(searchParams.toString())
      if (next === 'products') {
        params.delete('tab')
      } else {
        params.set('tab', next)
      }
      const queryStr = params.toString()
      router.replace(queryStr ? `/products?${queryStr}` : '/products', { scroll: false })
    },
    [router, searchParams]
  )

  // Product list state
  const [searchInput, setSearchInput] = React.useState('')
  const [submittedQ, setSubmittedQ] = React.useState('')
  const [statusFilter, setStatusFilter] = React.useState<string>('all')
  const [categoryFilter, setCategoryFilter] = React.useState<string>('all')
  const [offset, setOffset] = React.useState(0)

  const [loadingProducts, setLoadingProducts] = React.useState(true)
  const [productsError, setProductsError] = React.useState<string | null>(null)
  const [products, setProducts] = React.useState<AdminProductSummary[]>([])
  const [productsCount, setProductsCount] = React.useState(0)
  const [togglingPublishIds, setTogglingPublishIds] = React.useState<Record<string, boolean>>({})
  const togglingPublishRef = React.useRef<Set<string>>(new Set())

  // P1-9: Per-productId pricing spec known state so saving product B after batch 503 NEVER
  // falsely flips product A from `unknown` to `loaded`!
  const [specStatusByProductId, setSpecStatusByProductId] = React.useState<
    Record<string, 'loading' | 'loaded' | 'unknown'>
  >({})
  const [specsBatchError, setSpecsBatchError] = React.useState(false)
  const [specsByProductId, setSpecsByProductId] = React.useState<
    Record<string, CustomProductPricingSpec>
  >({})

  // P2-1 & P2-2: Separate Categories & Tags states with real total counts, Load More & error retry
  const [categoriesStatus, setCategoriesStatus] = React.useState<'loading' | 'loaded' | 'error'>(
    'loading'
  )
  const [categoriesError, setCategoriesError] = React.useState<string | null>(null)
  const [categories, setCategories] = React.useState<AdminProductCategory[]>([])
  const [categoriesCount, setCategoriesCount] = React.useState<number | null>(null)
  const [loadingMoreCategories, setLoadingMoreCategories] = React.useState(false)
  const [loadMoreCategoriesError, setLoadMoreCategoriesError] = React.useState<string | null>(null)

  const [tagsStatus, setTagsStatus] = React.useState<'loading' | 'loaded' | 'error'>('loading')
  const [tagsError, setTagsError] = React.useState<string | null>(null)
  const [tags, setTags] = React.useState<AdminProductTag[]>([])
  const [tagsCount, setTagsCount] = React.useState<number | null>(null)
  const [loadingMoreTags, setLoadingMoreTags] = React.useState(false)
  const [loadMoreTagsError, setLoadMoreTagsError] = React.useState<string | null>(null)

  // Phase 4B: Store defaults (default_sales_channel_id / default_location_id) & Sales Channels
  const [stores, setStores] = React.useState<AdminStoreRecord[]>([])
  const [salesChannels, setSalesChannels] = React.useState<AdminSalesChannel[]>([])
  const [salesChannelsStatus, setSalesChannelsStatus] = React.useState<
    'loading' | 'loaded' | 'error'
  >('loading')
  const [salesChannelsError, setSalesChannelsError] = React.useState<string | null>(null)

  const [tagManagerOpen, setTagManagerOpen] = React.useState(false)
  const [lastDeletedTagId, setLastDeletedTagId] = React.useState<string | null>(null)

  // Sheets + P1-6 sheetInstanceId guard
  const [productSheetOpen, setProductSheetOpen] = React.useState(false)
  const [activeProductId, setActiveProductId] = React.useState<string | null>(null)
  const [sheetInstanceId, setSheetInstanceId] = React.useState(0)
  const activeSheetInstanceRef = React.useRef(0)

  const [categorySheetOpen, setCategorySheetOpen] = React.useState(false)
  const [activeCategory, setActiveCategory] = React.useState<AdminProductCategory | null>(null)

  const productSeqRef = React.useRef(0)
  const productAbortRef = React.useRef<AbortController | null>(null)
  const specBatchSeqRef = React.useRef(0)
  // P1-9: Per-product local write generation counter so a slow/stale batch GET NEVER overwrites
  // a newer single-product pricing save!
  const specWriteGenRef = React.useRef<Record<string, number>>({})
  // P2-2: Completely independent refs & load-more tokens for categories vs tags!
  const catSeqRef = React.useRef(0)
  const catLoadMoreSeqRef = React.useRef(0)
  const tagSeqRef = React.useRef(0)
  const tagLoadMoreSeqRef = React.useRef(0)
  const tagsQueryRef = React.useRef('')
  const channelSeqRef = React.useRef(0)

  const loadSalesChannelContext = React.useCallback(async () => {
    if (!permissions.canAccessProducts) return
    const seq = ++channelSeqRef.current
    setSalesChannelsStatus('loading')
    setSalesChannelsError(null)
    try {
      const storesRes = await phase4CatalogApi.listStores()
      if (seq !== channelSeqRef.current) return
      const fetchedStores = storesRes.stores || []
      const { defaultSalesChannelId } = resolveStoreDefaults(fetchedStores)
      const channelsRes = await phase4CatalogApi.listAllSalesChannelsWithDefault(
        defaultSalesChannelId
      )
      if (seq !== channelSeqRef.current) return
      const fetchedChannels = filterSelectableSalesChannels(channelsRes.sales_channels || [])
      setStores(fetchedStores)
      setSalesChannels(fetchedChannels)
      setSalesChannelsStatus('loaded')
    } catch (err) {
      if (seq !== channelSeqRef.current) return
      setStores([])
      setSalesChannels([])
      setSalesChannelsError(
        err instanceof Error ? err.message : 'Failed to load store sales channels'
      )
      setSalesChannelsStatus('error')
    }
  }, [permissions.canAccessProducts])

  const loadCategories = React.useCallback(async () => {
    if (!permissions.canAccessProducts) return
    const seq = ++catSeqRef.current
    catLoadMoreSeqRef.current += 1
    setLoadingMoreCategories(false)
    setCategoriesStatus('loading')
    setCategoriesError(null)
    setLoadMoreCategoriesError(null)
    try {
      const res = await adminApi.listProductCategories({ limit: TAXONOMY_PAGE_SIZE, offset: 0 })
      if (seq !== catSeqRef.current) return
      const fetched = res.product_categories || []
      setCategories(fetched)
      setCategoriesCount(res.count ?? fetched.length)
      setCategoriesStatus('loaded')
    } catch (err) {
      if (seq !== catSeqRef.current) return
      setCategories([])
      setCategoriesCount(null)
      setCategoriesError(err instanceof Error ? err.message : 'Failed to load categories')
      setCategoriesStatus('error')
    }
  }, [permissions.canAccessProducts])

  // P2-1 & P2-2: Keep loaded categories intact, show explicit error + retry on Load More failure,
  // and decouple load-more lock release from unrelated searches/reloads!
  const loadMoreCategories = async () => {
    if (loadingMoreCategories || categoriesStatus !== 'loaded') return
    if (categoriesCount !== null && categories.length >= categoriesCount) return
    const seq = catSeqRef.current
    const moreSeq = ++catLoadMoreSeqRef.current
    setLoadingMoreCategories(true)
    setLoadMoreCategoriesError(null)
    try {
      const res = await adminApi.listProductCategories({
        limit: TAXONOMY_PAGE_SIZE,
        offset: categories.length,
      })
      if (seq !== catSeqRef.current || moreSeq !== catLoadMoreSeqRef.current) return
      const extra = res.product_categories || []
      setCategories(prev => {
        const seen = new Set(prev.map(c => c.id))
        return [...prev, ...extra.filter(c => !seen.has(c.id))]
      })
      if (typeof res.count === 'number') setCategoriesCount(res.count)
    } catch (err) {
      if (seq !== catSeqRef.current || moreSeq !== catLoadMoreSeqRef.current) return
      setLoadMoreCategoriesError(
        err instanceof Error ? err.message : 'Failed to load more categories'
      )
    } finally {
      if (moreSeq === catLoadMoreSeqRef.current) setLoadingMoreCategories(false)
    }
  }

  // P2-2: Server search & pagination for tags (>200 tags reachable), fully decoupled from categories!
  const loadTags = React.useCallback(
    async (queryOverride?: string) => {
      if (!permissions.canAccessProducts) return
      const q = (queryOverride !== undefined ? queryOverride : tagsQueryRef.current).trim()
      const seq = ++tagSeqRef.current
      tagLoadMoreSeqRef.current += 1
      // Immediately clear any superseded Load More lock when starting a new search/reset!
      setLoadingMoreTags(false)
      setTagsStatus('loading')
      setTagsError(null)
      setLoadMoreTagsError(null)
      try {
        const res = await adminApi.listProductTags({
          q: q || undefined,
          limit: TAXONOMY_PAGE_SIZE,
          offset: 0,
        })
        if (seq !== tagSeqRef.current) return
        const fetched = res.product_tags || []
        setTags(fetched)
        setTagsCount(res.count ?? fetched.length)
        setTagsStatus('loaded')
      } catch (err) {
        if (seq !== tagSeqRef.current) return
        setTags([])
        setTagsCount(null)
        setTagsError(err instanceof Error ? err.message : 'Failed to load tags')
        setTagsStatus('error')
      }
    },
    [permissions.canAccessProducts]
  )

  const loadMoreTags = async () => {
    if (loadingMoreTags || tagsStatus !== 'loaded') return
    if (tagsCount !== null && tags.length >= tagsCount) return
    const seq = tagSeqRef.current
    const moreSeq = ++tagLoadMoreSeqRef.current
    setLoadingMoreTags(true)
    setLoadMoreTagsError(null)
    try {
      const res = await adminApi.listProductTags({
        q: tagsQueryRef.current.trim() || undefined,
        limit: TAXONOMY_PAGE_SIZE,
        offset: tags.length,
      })
      if (seq !== tagSeqRef.current || moreSeq !== tagLoadMoreSeqRef.current) return
      const extra = res.product_tags || []
      setTags(prev => {
        const seen = new Set(prev.map(tg => tg.id))
        return [...prev, ...extra.filter(tg => !seen.has(tg.id))]
      })
      if (typeof res.count === 'number') setTagsCount(res.count)
    } catch (err) {
      if (seq !== tagSeqRef.current || moreSeq !== tagLoadMoreSeqRef.current) return
      setLoadMoreTagsError(err instanceof Error ? err.message : 'Failed to load more tags')
    } finally {
      if (moreSeq === tagLoadMoreSeqRef.current) setLoadingMoreTags(false)
    }
  }

  const loadPricingSpecsForIds = React.useCallback(async (ids: string[], signal?: AbortSignal) => {
    const seq = ++specBatchSeqRef.current
    if (ids.length === 0) {
      setSpecsByProductId({})
      setSpecStatusByProductId({})
      setSpecsBatchError(false)
      return
    }
    // P1-9: Capture per-product write generation BEFORE batch fetch starts!
    const startGens: Record<string, number> = {}
    for (const id of ids) {
      startGens[id] = specWriteGenRef.current[id] ?? 0
    }
    setSpecsBatchError(false)
    setSpecStatusByProductId(prev => {
      const next = { ...prev }
      for (const id of ids) {
        if (prev[id] !== 'loaded') next[id] = 'loading'
      }
      return next
    })
    try {
      const specRes = await adminApi.listProductPricingSpecsBatch(ids, signal)
      if (signal?.aborted || seq !== specBatchSeqRef.current) return
      const returnedSpecs = specRes.specs || {}
      setSpecsByProductId(prev => {
        const next = { ...prev }
        for (const id of ids) {
          // P1-9: Skip overwriting any product saved locally AFTER this batch request began!
          if ((specWriteGenRef.current[id] ?? 0) > (startGens[id] ?? 0)) continue
          if (returnedSpecs[id]) next[id] = returnedSpecs[id]
          else delete next[id]
        }
        return next
      })
      setSpecStatusByProductId(prev => {
        const next = { ...prev }
        for (const id of ids) {
          if ((specWriteGenRef.current[id] ?? 0) > (startGens[id] ?? 0)) continue
          next[id] = 'loaded'
        }
        return next
      })
      setSpecsBatchError(false)
    } catch {
      if (signal?.aborted || seq !== specBatchSeqRef.current) return
      setSpecStatusByProductId(prev => {
        const next = { ...prev }
        for (const id of ids) {
          if ((specWriteGenRef.current[id] ?? 0) > (startGens[id] ?? 0)) continue
          // Keep any product already known via single-product save; mark unconfirmed items as unknown
          if (prev[id] !== 'loaded') next[id] = 'unknown'
        }
        return next
      })
      setSpecsBatchError(true)
    }
  }, [])

  const loadProducts = React.useCallback(async () => {
    if (!permissions.canAccessProducts) return
    productAbortRef.current?.abort()
    const controller = new AbortController()
    productAbortRef.current = controller
    const seq = ++productSeqRef.current

    setLoadingProducts(true)
    setProductsError(null)
    try {
      const res = await adminApi.listProducts(
        {
          q: submittedQ.trim() || undefined,
          status: statusFilter !== 'all' ? statusFilter : undefined,
          category_id: categoryFilter !== 'all' ? categoryFilter : undefined,
          limit: PAGE_SIZE,
          offset,
          fields: PHASE4_PRODUCT_LIST_FIELDS,
        },
        controller.signal
      )
      if (controller.signal.aborted || seq !== productSeqRef.current) return
      const fetched = res.products || []
      setProducts(fetched)
      setProductsCount(res.count ?? fetched.length)
      void loadPricingSpecsForIds(
        fetched.map(p => p.id),
        controller.signal
      )
    } catch (err) {
      if (controller.signal.aborted || seq !== productSeqRef.current) return
      setProducts([])
      setProductsCount(0)
      setSpecStatusByProductId({})
      setSpecsBatchError(false)
      setProductsError(err instanceof Error ? err.message : 'Failed to load products')
    } finally {
      if (seq === productSeqRef.current) setLoadingProducts(false)
    }
  }, [
    permissions.canAccessProducts,
    submittedQ,
    statusFilter,
    categoryFilter,
    offset,
    loadPricingSpecsForIds,
  ])

  // P2-2: Strictly separate Effects for categories vs tags so tag search NEVER restarts category fetch!
  React.useEffect(() => {
    void loadCategories()
  }, [loadCategories])

  React.useEffect(() => {
    void loadTags('')
  }, [loadTags])

  React.useEffect(() => {
    void loadSalesChannelContext()
  }, [loadSalesChannelContext])

  const storeDefaults = React.useMemo(() => resolveStoreDefaults(stores), [stores])
  const defaultCreateSalesChannelIds = React.useMemo(
    () => resolveDefaultCreateSalesChannelIds(stores, salesChannels),
    [stores, salesChannels]
  )

  React.useEffect(() => {
    void loadProducts()
    return () => {
      productAbortRef.current?.abort()
    }
  }, [loadProducts])

  const categoryTree = React.useMemo(() => projectCategoryTree(categories), [categories])
  const highCustomCategoryIds = React.useMemo(
    () => resolveHighCustomCategoryIds(categories),
    [categories]
  )
  // P1-9: When category tree is incomplete (loading/error or truncated < count), do NOT assert "Default Standard"!
  const categoriesIncomplete =
    categoriesStatus !== 'loaded' ||
    (categoriesCount !== null && categories.length < categoriesCount)

  if (!permissions.canAccessProducts) {
    return (
      <div className="mx-auto max-w-2xl py-8">
        <Alert variant="warning" data-testid="products-no-permission">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>{t('无权访问商品与分类模块', 'Products Access Required')}</AlertTitle>
          <AlertDescription>
            {t(
              '当前员工账号未分配商品管理页面权限，请联系超级管理员在权限管理中开通。',
              'Your staff account does not have Products page access. Contact a superadmin.'
            )}
          </AlertDescription>
        </Alert>
      </div>
    )
  }

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setOffset(0)
    setSubmittedQ(searchInput)
  }

  const openCreateProduct = () => {
    if (!canWriteNative) return
    const nextInstance = activeSheetInstanceRef.current + 1
    activeSheetInstanceRef.current = nextInstance
    setSheetInstanceId(nextInstance)
    setActiveProductId(null)
    setProductSheetOpen(true)
  }

  const openEditProduct = (id: string) => {
    const nextInstance = activeSheetInstanceRef.current + 1
    activeSheetInstanceRef.current = nextInstance
    setSheetInstanceId(nextInstance)
    setActiveProductId(id)
    setProductSheetOpen(true)
  }

  const openCreateCategory = () => {
    if (!canWriteNative) return
    setActiveCategory(null)
    setCategorySheetOpen(true)
  }

  const openEditCategory = (cat: AdminProductCategory) => {
    setActiveCategory(cat)
    setCategorySheetOpen(true)
  }

  const handleToggleRowPublishStatus = async (
    prod: AdminProductSummary,
    targetStatus: ProductPublishStatus
  ) => {
    if (!canPublishProducts) return
    if (togglingPublishRef.current.has(prod.id)) return

    togglingPublishRef.current.add(prod.id)
    setTogglingPublishIds(prev => ({ ...prev, [prod.id]: true }))
    try {
      const res = await updateProductPublishStatus(prod.id, targetStatus)
      const nextStatus = res.product.status
      setProducts(prev =>
        prev.map(item => (item.id === prod.id ? { ...item, status: nextStatus } : item))
      )
      toast.success(
        nextStatus === 'published'
          ? t('商品已上架', 'Product published')
          : t('商品已下架为草稿', 'Product moved to draft')
      )
      void loadProducts()
    } catch (err) {
      toast.error(formatProductPublishStatusError(err, locale))
    } finally {
      togglingPublishRef.current.delete(prod.id)
      setTogglingPublishIds(prev => {
        const next = { ...prev }
        delete next[prod.id]
        return next
      })
    }
  }

  const totalPages = Math.max(1, Math.ceil(productsCount / PAGE_SIZE))
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          {t('商品与分类', 'Products & Categories')}
        </h1>

        <div className="flex items-center gap-2">
          {mainTab === 'products' ? (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setTagManagerOpen(true)}
                data-testid="manage-tags-btn"
              >
                <Tag className="h-3.5 w-3.5" />
                {t('管理标签', 'Manage Tags')}
              </Button>
              {canWriteNative ? (
                <Button onClick={openCreateProduct} size="sm" data-testid="new-product-btn">
                  <Plus className="h-4 w-4" />
                  {t('新建商品', 'New Product')}
                </Button>
              ) : (
                <Badge variant="muted" className="text-xs py-1 px-2.5" data-testid="products-readonly-badge">
                  <Lock className="h-3 w-3" />
                  {t('新建需商品管理权限', 'Product access required')}
                </Badge>
              )}
            </>
          ) : mainTab === 'categories' ? (
            canWriteNative ? (
              <Button onClick={openCreateCategory} size="sm" data-testid="new-category-btn">
                <Plus className="h-4 w-4" />
                {t('新建分类', 'New Category')}
              </Button>
            ) : (
              <Badge variant="muted" className="text-xs py-1 px-2.5" data-testid="categories-readonly-badge">
                <Lock className="h-3 w-3" />
                {t('需商品管理权限', 'Categories read-only')}
              </Badge>
            )
          ) : null}
        </div>
      </div>

      {/* Main Tabs */}
      <Tabs
        value={mainTab}
        onValueChange={v => handleMainTabChange(v as 'products' | 'categories' | 'options')}
      >
        <TabsList>
          <TabsTrigger value="products" data-testid="tab-products">
            <Package className="mr-1.5 h-3.5 w-3.5" />
            {t('商品管理', 'Products')}
            {!productsError && (
              <Badge variant="muted" className="ml-2 px-1.5 py-0 text-[10px] tabular-nums">
                {productsCount}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="categories" data-testid="tab-categories">
            <FolderTree className="mr-1.5 h-3.5 w-3.5" />
            {t('分类管理', 'Categories')}
            {categoriesStatus === 'loaded' && categoriesCount !== null && (
              <Badge variant="muted" className="ml-2 px-1.5 py-0 text-[10px] tabular-nums">
                {categoriesCount}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="options" data-testid="tab-options">
            <SlidersHorizontal className="mr-1.5 h-3.5 w-3.5" />
            {t('规格管理', 'Options')}
            {optionGroupCount !== null && (
              <Badge variant="muted" className="ml-2 px-1.5 py-0 text-[10px] tabular-nums">
                {optionGroupCount}
              </Badge>
            )}
          </TabsTrigger>
        </TabsList>

        {/* TAB 1: PRODUCTS */}
        <TabsContent value="products" className="space-y-4">
          {/* Filters Toolbar */}
          <Card>
            <CardContent className="p-4">
              <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-2.5">
                <div className="relative min-w-[220px] flex-1 max-w-md">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={searchInput}
                    onChange={e => setSearchInput(e.target.value)}
                    placeholder={t('搜索商品标题或链接标识...', 'Search product title or handle...')}
                    className="pl-8"
                    data-testid="products-search-input"
                  />
                </div>

                {/* P1-2: All 4 statuses serialized as status[] */}
                <Select
                  value={statusFilter}
                  onValueChange={v => {
                    setStatusFilter(v)
                    setOffset(0)
                  }}
                >
                  <SelectTrigger className="w-36" data-testid="products-status-filter">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t('全部状态', 'All Statuses')}</SelectItem>
                    <SelectItem value="published">{t('已上架', 'Published')}</SelectItem>
                    <SelectItem value="draft">{t('草稿', 'Draft')}</SelectItem>
                    <SelectItem value="proposed">{t('待审核', 'Proposed')}</SelectItem>
                    <SelectItem value="rejected">{t('已驳回', 'Rejected')}</SelectItem>
                  </SelectContent>
                </Select>

                <Select
                  value={categoryFilter}
                  onValueChange={v => {
                    setCategoryFilter(v)
                    setOffset(0)
                  }}
                >
                  <SelectTrigger className="w-48" data-testid="products-category-filter">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t('全部分类', 'All Categories')}</SelectItem>
                    {categoryTree.map(node => (
                      <SelectItem key={node.category.id} value={node.category.id}>
                        {'— '.repeat(node.depth)}
                        {node.category.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <Button type="submit" size="sm" variant="secondary">
                  {t('筛选', 'Filter')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loadingProducts}
                  onClick={() => void loadProducts()}
                  data-testid="products-refresh-btn"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingProducts ? 'animate-spin' : ''}`} />
                  {t('刷新', 'Refresh')}
                </Button>
              </form>
            </CardContent>
          </Card>

          {/* P1-9: Batch specs 503 banner with inline Retry (stays visible while any visible product is unknown) */}
          {specsBatchError &&
            !productsError &&
            products.some(p => (specStatusByProductId[p.id] ?? 'unknown') === 'unknown') && (
              <Alert variant="warning" data-testid="products-specs-batch-error">
                <AlertTriangle className="h-4 w-4" />
                <AlertTitle>{t('批量定制报价状态暂时不可用', 'Custom Pricing Spec Batch Unavailable')}</AlertTitle>
                <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {t(
                      '当前无法确认未核验商品是否配置了定制询价规则，已标为「报价未知」，请点击重试或进入详情核对。',
                      'Could not fetch batch custom pricing specs. Unverified items remain marked as Pricing Unknown until retried.'
                    )}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void loadPricingSpecsForIds(products.map(p => p.id))}
                    data-testid="products-specs-retry-btn"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    {t('重试拉取报价', 'Retry Pricing Specs')}
                  </Button>
                </AlertDescription>
              </Alert>
            )}

          {/* Error Alert (never mask 503 as empty!) */}
          {productsError && (
            <Alert variant="destructive" data-testid="products-load-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('加载商品列表失败', 'Failed to load products')}</AlertTitle>
              <AlertDescription className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <span>{productsError}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void loadProducts()}
                  data-testid="products-retry-btn"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试', 'Retry')}
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {/* Product Table */}
          <Card className="overflow-hidden">
            {loadingProducts && products.length === 0 ? (
              <div className="space-y-3 p-6">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
              </div>
            ) : !productsError && products.length === 0 ? (
              <div className="p-12 text-center text-sm text-muted-foreground">
                {t('暂无匹配商品', 'No matching products found')}
              </div>
            ) : !productsError ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('商品', 'Product')}</TableHead>
                    <TableHead>{t('状态', 'Status')}</TableHead>
                    <TableHead>{t('定价模式与报价', 'Pricing Mode')}</TableHead>
                    <TableHead>{t('分类', 'Categories')}</TableHead>
                    <TableHead className="text-right">{t('操作', 'Actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {products.map(prod => {
                    const rowSpecStatus = specStatusByProductId[prod.id] ?? 'unknown'
                    const spec = specsByProductId[prod.id]
                    const isCustom = spec?.pricing_mode === 'custom_quote'
                    const display = isCustom && spec ? formatCustomProductPricingDisplay(spec) : null
                    const hintedQuote =
                      !spec && productHintsCustomQuote(prod, highCustomCategoryIds)
                    const basePriceLabel = resolveDisplayVariantPrice(prod, locale)
                    const rowPublishTarget = getProductPublishToggleTarget(prod.status)
                    const isRowTogglingPublish = Boolean(togglingPublishIds[prod.id])

                    return (
                      <TableRow
                        key={prod.id}
                        className="cursor-pointer"
                        data-testid={`product-row-${prod.id}`}
                        onClick={() => openEditProduct(prod.id)}
                      >
                        <TableCell>
                          <div className="flex items-center gap-3 min-w-[240px]">
                            {prod.thumbnail ? (
                              <Tooltip disableHoverableContent>
                                <TooltipTrigger className="size-10 shrink-0 cursor-pointer rounded-md focus-visible:ring-2 focus-visible:ring-ring">
                                  <img
                                    src={prod.thumbnail}
                                    alt={prod.title}
                                    className="size-full rounded-md border border-border bg-muted object-cover"
                                  />
                                </TooltipTrigger>
                                <TooltipContent
                                  side="right"
                                  sideOffset={12}
                                  collisionPadding={12}
                                  className="pointer-events-none size-[min(22rem,var(--radix-tooltip-content-available-width),var(--radix-tooltip-content-available-height))] rounded-xl border border-border bg-popover p-1.5 shadow-xl"
                                >
                                  <img
                                    src={prod.thumbnail}
                                    alt={prod.title}
                                    className="size-full rounded-lg object-contain"
                                  />
                                </TooltipContent>
                              </Tooltip>
                            ) : (
                              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
                                <Package className="h-4 w-4" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="font-medium text-foreground truncate max-w-[280px]">
                                {prod.title}
                              </div>
                              <div className="text-xs font-mono text-muted-foreground truncate max-w-[280px]">
                                /{prod.handle || prod.id}
                              </div>
                            </div>
                          </div>
                        </TableCell>

                        <TableCell className="whitespace-nowrap">
                          <Badge
                            variant={
                              prod.status === 'published'
                                ? 'success'
                                : prod.status === 'rejected'
                                  ? 'destructive'
                                  : prod.status === 'proposed'
                                    ? 'warning'
                                    : 'muted'
                            }
                          >
                            {translateProductStatus(prod.status, locale)}
                          </Badge>
                        </TableCell>

                        <TableCell className="whitespace-nowrap">
                          {rowSpecStatus === 'unknown' ? (
                            <div className="flex items-center gap-2" data-testid={`pricing-unknown-${prod.id}`}>
                              <Badge variant="warning" className="text-[11px]">
                                {t('报价未知', 'Pricing Unknown')}
                              </Badge>
                              <button
                                type="button"
                                className="text-xs underline text-foreground hover:text-muted-foreground cursor-pointer"
                                onClick={e => {
                                  e.stopPropagation()
                                  void loadPricingSpecsForIds(products.map(p => p.id))
                                }}
                              >
                                {t('重试', 'Retry')}
                              </button>
                            </div>
                          ) : rowSpecStatus === 'loading' ? (
                            <Skeleton className="h-5 w-24" />
                          ) : isCustom && display ? (
                            <div className="flex flex-col gap-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <Badge variant="default" className="w-fit text-[11px]">
                                  <Sparkles className="h-3 w-3" />
                                  {t('定制询价', 'Custom Quote')}
                                </Badge>
                                {spec &&
                                  spec.deposit_cents !== null &&
                                  spec.deposit_cents > 0 && (
                                    <Badge
                                      variant={
                                        isStoredSpecSelfServeEnabled(spec) ? 'success' : 'muted'
                                      }
                                      className="w-fit text-[11px]"
                                      data-testid={`pricing-self-serve-badge-${prod.id}`}
                                    >
                                      {isStoredSpecSelfServeEnabled(spec)
                                        ? t('自助定金', 'Self-Serve')
                                        : t('自助定金已关', 'Self-Serve Off')}
                                    </Badge>
                                  )}
                              </div>
                              <div className="text-xs tabular-nums text-foreground font-medium">
                                {display.range_label
                                  ? `${t('估价', 'Est.')} ${display.range_label}`
                                  : t('按需求询价', 'Quote on request')}
                                {display.deposit_amount_label
                                  ? ` · ${t('定金', 'Deposit')} ${display.deposit_amount_label}`
                                  : ''}
                              </div>
                            </div>
                          ) : spec?.pricing_mode === 'standard' ? (
                            <div className="flex flex-col gap-0.5">
                              <Badge variant="outline" className="w-fit text-[11px]">
                                {t('标准标品', 'Standard')}
                              </Badge>
                              <div className="text-xs tabular-nums text-muted-foreground">
                                {basePriceLabel ?? t('未设标价', 'No retail price')}
                              </div>
                            </div>
                          ) : hintedQuote ? (
                            <div className="flex flex-col gap-0.5" data-testid={`pricing-heuristic-hint-${prod.id}`}>
                              <Badge variant="warning" className="w-fit text-[11px]">
                                {t('未配置定制规格', 'Unconfigured Quote')}
                              </Badge>
                              <div className="text-xs text-muted-foreground">
                                {t('疑似定制品 · 请在详情核对', 'Possible quote item · Check detail')}
                              </div>
                            </div>
                          ) : categoriesIncomplete ? (
                            <div className="flex flex-col gap-0.5" data-testid={`pricing-incomplete-cats-${prod.id}`}>
                              <Badge variant="warning" className="w-fit text-[11px]">
                                {t('分类未全载', 'Categories Incomplete')}
                              </Badge>
                              <div className="text-xs text-muted-foreground">
                                {t('分类未全载 · 请在详情核对', 'Categories incomplete · Check detail')}
                              </div>
                            </div>
                          ) : (
                            <div className="flex flex-col gap-0.5">
                              <Badge variant="outline" className="w-fit text-[11px]">
                                {t('默认标品（未设定制）', 'Default Standard')}
                              </Badge>
                              <div className="text-xs tabular-nums text-muted-foreground">
                                {basePriceLabel ?? t('未设标价', 'No retail price')}
                              </div>
                            </div>
                          )}
                        </TableCell>

                        <TableCell>
                          <div className="flex flex-wrap gap-1 max-w-[220px]">
                            {(prod.categories || []).length > 0 ? (
                              (prod.categories || []).slice(0, 3).map(c => (
                                <Badge key={c.id} variant="secondary" className="text-[11px]">
                                  {c.name}
                                </Badge>
                              ))
                            ) : (
                              <span className="text-xs text-muted-foreground">—</span>
                            )}
                          </div>
                        </TableCell>

                        <TableCell className="text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {canPublishProducts && rowPublishTarget && (
                              <Button
                                type="button"
                                size="sm"
                                variant={rowPublishTarget === 'published' ? 'default' : 'outline'}
                                disabled={isRowTogglingPublish}
                                className={
                                  rowPublishTarget === 'published'
                                    ? 'border border-[#0B0B0B] bg-[#0B0B0B] text-[#FFFFFF] hover:bg-[#0B0B0B]/90 dark:border-zinc-100 dark:bg-zinc-100 dark:text-[#0B0B0B] dark:hover:bg-zinc-200'
                                    : 'border border-[#E5E2DC] bg-[#FFFFFF] text-[#0B0B0B] hover:bg-[#F7F6F3] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:hover:bg-zinc-900'
                                }
                                onClick={e => {
                                  e.stopPropagation()
                                  void handleToggleRowPublishStatus(prod, rowPublishTarget)
                                }}
                                data-testid={`product-publish-toggle-btn-${prod.id}`}
                                data-target-status={rowPublishTarget}
                              >
                                {isRowTogglingPublish && (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                )}
                                {rowPublishTarget === 'published'
                                  ? isRowTogglingPublish
                                    ? t('上架中...', 'Publishing...')
                                    : t('上架', 'Publish')
                                  : isRowTogglingPublish
                                    ? t('下架中...', 'Unpublishing...')
                                    : t('下架', 'Unpublish')}
                              </Button>
                            )}
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={e => {
                                e.stopPropagation()
                                openEditProduct(prod.id)
                              }}
                              data-testid={`edit-product-btn-${prod.id}`}
                            >
                              {canWriteNative ? (
                                <Pencil className="h-3.5 w-3.5" />
                              ) : (
                                <Eye className="h-3.5 w-3.5" />
                              )}
                              {canWriteNative ? t('编辑', 'Edit') : t('查看/配价', 'Inspect')}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            ) : null}

            {/* Pagination Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {productsError
                  ? t('商品列表暂不可用', 'Product list unavailable')
                  : t(
                      `共 ${productsCount} 件商品 · 第 ${currentPage} / ${totalPages} 页`,
                      `${productsCount} products · Page ${currentPage} of ${totalPages}`
                    )}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={offset === 0 || loadingProducts}
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  data-testid="products-prev-page"
                >
                  {t('上一页', 'Previous')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={offset + PAGE_SIZE >= productsCount || loadingProducts}
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                  data-testid="products-next-page"
                >
                  {t('下一页', 'Next')}
                </Button>
              </div>
            </div>
          </Card>
        </TabsContent>

        {/* TAB 2: CATEGORIES (P2-1: NEVER mix 503 error with empty state!) */}
        <TabsContent value="categories" className="space-y-4">
          {categoriesStatus === 'error' ? (
            <Alert variant="destructive" data-testid="categories-load-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('加载分类树失败', 'Failed to load categories')}</AlertTitle>
              <AlertDescription className="mt-2 flex items-center justify-between gap-2">
                <span>{categoriesError}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void loadCategories()}
                  data-testid="categories-retry-btn"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试', 'Retry')}
                </Button>
              </AlertDescription>
            </Alert>
          ) : (
            <Card className="overflow-hidden">
              {categoriesStatus === 'loading' ? (
                <div className="space-y-3 p-6">
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-2/3" />
                </div>
              ) : categoryTree.length === 0 ? (
                <div className="p-12 text-center text-sm text-muted-foreground">
                  {t('暂无商品分类。', 'No categories yet.')}
                </div>
              ) : (
                <>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('分类层级与名称', 'Category Hierarchy')}</TableHead>
                        <TableHead>{t('链接标识', 'Handle')}</TableHead>
                        <TableHead>{t('可见性状态', 'Visibility')}</TableHead>
                        <TableHead className="text-right">{t('排序', 'Rank')}</TableHead>
                        <TableHead className="text-right">{t('商品数', 'Products')}</TableHead>
                        <TableHead className="text-right">{t('操作', 'Actions')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {categoryTree.map(node => {
                        const cat = node.category
                        return (
                          <TableRow
                            key={cat.id}
                            className="cursor-pointer"
                            data-testid={`category-row-${cat.id}`}
                            onClick={() => openEditCategory(cat)}
                          >
                            <TableCell>
                              <div
                                className="flex items-center gap-1.5"
                                style={{ paddingLeft: `${node.depth * 20}px` }}
                              >
                                {node.depth > 0 && (
                                  <ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                )}
                                <span className="font-medium text-foreground">{cat.name}</span>
                              </div>
                            </TableCell>
                            <TableCell className="font-mono text-xs text-muted-foreground">
                              /{cat.handle}
                            </TableCell>
                            <TableCell className="whitespace-nowrap">
                              {node.visibilityKind === 'public_active' ? (
                                <Badge variant="success">{t('活跃公开', 'Public Active')}</Badge>
                              ) : node.visibilityKind === 'internal' ? (
                                <Badge variant="muted">{t('内部隐藏', 'Internal')}</Badge>
                              ) : (
                                <Badge variant="warning">{t('已停用', 'Inactive')}</Badge>
                              )}
                            </TableCell>
                            <TableCell className="text-right tabular-nums text-xs text-muted-foreground">
                              {cat.rank ?? 0}
                            </TableCell>
                            <TableCell className="text-right tabular-nums font-medium">
                              {node.productCount}
                            </TableCell>
                            <TableCell className="text-right whitespace-nowrap">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={e => {
                                  e.stopPropagation()
                                  openEditCategory(cat)
                                }}
                                data-testid={`edit-category-btn-${cat.id}`}
                              >
                                {canWriteNative ? (
                                  <Pencil className="h-3.5 w-3.5" />
                                ) : (
                                  <Eye className="h-3.5 w-3.5" />
                                )}
                                {canWriteNative ? t('编辑', 'Edit') : t('查看', 'View')}
                              </Button>
                            </TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>

                  {loadMoreCategoriesError && (
                    <div className="border-t border-border p-3" data-testid="categories-load-more-error">
                      <Alert variant="destructive">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertDescription className="flex items-center justify-between gap-2 text-xs">
                          <span>{loadMoreCategoriesError}</span>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => void loadMoreCategories()}
                            data-testid="categories-load-more-retry-btn"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            {t('重试', 'Retry')}
                          </Button>
                        </AlertDescription>
                      </Alert>
                    </div>
                  )}

                  {categoriesCount !== null && categories.length < categoriesCount && (
                    <div className="flex items-center justify-between border-t border-border bg-muted/50 px-4 py-2.5 text-xs text-muted-foreground">
                      <span className="tabular-nums">
                        {t(
                          `已显示 ${categories.length} / 共 ${categoriesCount} 个分类`,
                          `Showing ${categories.length} of ${categoriesCount} categories`
                        )}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={loadingMoreCategories}
                        onClick={() => void loadMoreCategories()}
                        data-testid="categories-load-more-btn"
                      >
                        {t('加载更多分类', 'Load More Categories')}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </Card>
          )}
        </TabsContent>

        {/* TAB 3: OPTIONS GOVERNANCE */}
        <TabsContent value="options" className="space-y-4">
          <OptionGovernanceTab
            onOpenProduct={openEditProduct}
            onGroupCountChange={setOptionGroupCount}
          />
        </TabsContent>
      </Tabs>

      {/* Unified Product Editor Sheet (keyed by sheetInstanceId + activeProductId) */}
      <ProductEditorSheet
        key={`${sheetInstanceId}-${activeProductId || 'new-product'}`}
        sheetInstanceId={sheetInstanceId}
        productId={activeProductId}
        open={productSheetOpen}
        onOpenChange={open => {
          setProductSheetOpen(open)
          if (!open) {
            activeSheetInstanceRef.current += 1
          }
        }}
        categories={categories}
        categoriesStatus={categoriesStatus}
        categoriesError={categoriesError}
        onRetryCategories={() => void loadCategories()}
        tags={tags}
        tagsCount={tagsCount}
        tagsStatus={tagsStatus}
        tagsError={tagsError}
        loadingMoreTags={loadingMoreTags}
        loadMoreTagsError={loadMoreTagsError}
        onRetryTags={() => void loadTags()}
        onLoadMoreTags={() => void loadMoreTags()}
        onSearchTags={q => {
          tagsQueryRef.current = q
          void loadTags(q)
        }}
        salesChannels={salesChannels}
        salesChannelsStatus={salesChannelsStatus}
        salesChannelsError={salesChannelsError}
        defaultSalesChannelId={storeDefaults.defaultSalesChannelId}
        defaultLocationId={storeDefaults.defaultLocationId}
        defaultCreateSalesChannelIds={defaultCreateSalesChannelIds}
        onRetrySalesChannels={() => void loadSalesChannelContext()}
        onOpenTagManager={() => setTagManagerOpen(true)}
        lastDeletedTagId={lastDeletedTagId}
        onProductSaved={(saved, created, originSheetInstanceId) => {
          // P1-6: Only switch activeProductId if the user is still inside the same drawer instance!
          if (created && originSheetInstanceId === activeSheetInstanceRef.current && productSheetOpen) {
            setActiveProductId(saved.id)
          }
          void loadProducts()
        }}
        onPricingSaved={(prodId, spec) => {
          // P1-9: Increment per-product write generation so any in-flight batch GET skips overwriting
          // this newer single-product pricing save, and mark ONLY this productId as loaded!
          specWriteGenRef.current[prodId] = (specWriteGenRef.current[prodId] ?? 0) + 1
          setSpecsByProductId(prev => ({ ...prev, [prodId]: spec }))
          setSpecStatusByProductId(prev => ({ ...prev, [prodId]: 'loaded' }))
        }}
        onPublishStatusChanged={(prodId, nextStatus) => {
          setProducts(prev =>
            prev.map(item => (item.id === prodId ? { ...item, status: nextStatus } : item))
          )
          void loadProducts()
        }}
      />

      {/* Category Create/Edit Sheet */}
      <CategoryEditorSheet
        key={activeCategory?.id || 'new-category'}
        category={activeCategory}
        allCategories={categories}
        open={categorySheetOpen}
        onOpenChange={setCategorySheetOpen}
        onSaved={() => {
          void loadCategories()
        }}
      />

      {/* Product Tags Create / Delete Dialog */}
      <TagManagerDialog
        open={tagManagerOpen}
        onOpenChange={setTagManagerOpen}
        tags={tags}
        tagsCount={tagsCount}
        tagsStatus={tagsStatus}
        tagsError={tagsError}
        loadingMoreTags={loadingMoreTags}
        loadMoreTagsError={loadMoreTagsError}
        onRetryTags={() => void loadTags()}
        onLoadMoreTags={() => void loadMoreTags()}
        onSearchTags={q => {
          tagsQueryRef.current = q
          void loadTags(q)
        }}
        onTagCreated={created => {
          setTags(prev => (prev.some(tg => tg.id === created.id) ? prev : [created, ...prev]))
          setTagsCount(prev => (prev !== null ? prev + 1 : null))
          void loadTags()
        }}
        onTagDeleted={deletedId => {
          setLastDeletedTagId(deletedId)
          setTags(prev => prev.filter(tg => tg.id !== deletedId))
          setTagsCount(prev => (prev !== null ? Math.max(0, prev - 1) : null))
          void loadTags()
          void loadProducts()
        }}
      />
    </div>
  )
}

export default function ProductsAndCategoriesPage() {
  return (
    <React.Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-10 w-80" />
          <Skeleton className="h-64 w-full" />
        </div>
      }
    >
      <ProductsAndCategoriesPageInner />
    </React.Suspense>
  )
}
