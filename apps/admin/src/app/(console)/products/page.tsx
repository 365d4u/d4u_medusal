'use client'

import * as React from 'react'
import {
  AlertTriangle,
  ChevronRight,
  FolderTree,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
} from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type {
  AdminProductCategory,
  AdminProductSummary,
  AdminProductTag,
  CustomProductPricingSpec,
} from '@/lib/admin-types'
import { formatMoney, translateProductStatus } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { formatCustomProductPricingDisplay, projectCategoryTree } from '@/lib/phase2-domains'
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
import { CategoryEditorSheet } from '@/components/products/category-editor-sheet'
import { ProductEditorSheet } from '@/components/products/product-editor-sheet'

const PAGE_SIZE = 20

function resolveStandardBasePrice(product: AdminProductSummary): { amount: number; currency: string } | null {
  for (const v of product.variants || []) {
    const usd = (v.prices || []).find(p => p.currency_code?.toLowerCase() === 'usd')
    const chosen = usd || v.prices?.[0]
    if (chosen && typeof chosen.amount === 'number' && Number.isFinite(chosen.amount)) {
      return { amount: chosen.amount, currency: chosen.currency_code || 'usd' }
    }
  }
  return null
}

export default function ProductsAndCategoriesPage() {
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()

  const [mainTab, setMainTab] = React.useState<'products' | 'categories'>('products')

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
  const [specsByProductId, setSpecsByProductId] = React.useState<
    Record<string, CustomProductPricingSpec>
  >({})

  // Categories & Tags state
  const [loadingCategories, setLoadingCategories] = React.useState(true)
  const [categoriesError, setCategoriesError] = React.useState<string | null>(null)
  const [categories, setCategories] = React.useState<AdminProductCategory[]>([])
  const [tags, setTags] = React.useState<AdminProductTag[]>([])

  // Sheets
  const [productSheetOpen, setProductSheetOpen] = React.useState(false)
  const [activeProductId, setActiveProductId] = React.useState<string | null>(null)

  const [categorySheetOpen, setCategorySheetOpen] = React.useState(false)
  const [activeCategory, setActiveCategory] = React.useState<AdminProductCategory | null>(null)

  const productSeqRef = React.useRef(0)
  const productAbortRef = React.useRef<AbortController | null>(null)
  const catSeqRef = React.useRef(0)

  const loadCategoriesAndTags = React.useCallback(async () => {
    if (!permissions.canAccessProducts) return
    const seq = ++catSeqRef.current
    setLoadingCategories(true)
    setCategoriesError(null)
    const [catRes, tagRes] = await Promise.allSettled([
      adminApi.listProductCategories({ limit: 200 }),
      adminApi.listProductTags({ limit: 200 }),
    ])
    if (seq !== catSeqRef.current) return
    if (catRes.status === 'fulfilled') {
      setCategories(catRes.value.product_categories || [])
    } else {
      setCategoriesError(
        catRes.reason instanceof Error ? catRes.reason.message : 'Failed to load categories'
      )
    }
    if (tagRes.status === 'fulfilled') {
      setTags(tagRes.value.product_tags || [])
    }
    setLoadingCategories(false)
  }, [permissions.canAccessProducts])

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
        },
        controller.signal
      )
      if (controller.signal.aborted || seq !== productSeqRef.current) return
      const fetched = res.products || []
      setProducts(fetched)
      setProductsCount(res.count ?? fetched.length)

      // Batch hydrate pricing specs for visible products
      const ids = fetched.map(p => p.id)
      if (ids.length > 0) {
        try {
          const specRes = await adminApi.listProductPricingSpecsBatch(ids, controller.signal)
          if (!controller.signal.aborted && seq === productSeqRef.current) {
            setSpecsByProductId(specRes.specs || {})
          }
        } catch {
          // Non-fatal: table still displays products cleanly if spec batch fails
        }
      } else {
        setSpecsByProductId({})
      }
    } catch (err) {
      if (controller.signal.aborted || seq !== productSeqRef.current) return
      setProducts([])
      setProductsCount(0)
      setProductsError(err instanceof Error ? err.message : 'Failed to load products')
    } finally {
      if (seq === productSeqRef.current) setLoadingProducts(false)
    }
  }, [permissions.canAccessProducts, submittedQ, statusFilter, categoryFilter, offset])

  React.useEffect(() => {
    void loadCategoriesAndTags()
  }, [loadCategoriesAndTags])

  React.useEffect(() => {
    void loadProducts()
    return () => {
      productAbortRef.current?.abort()
    }
  }, [loadProducts])

  const categoryTree = React.useMemo(() => projectCategoryTree(categories), [categories])

  if (!permissions.canAccessProducts) {
    return (
      <div className="mx-auto max-w-2xl py-8">
        <Alert variant="warning" data-testid="products-no-permission">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>{t('无权访问商品与分类模块', 'Products Access Required')}</AlertTitle>
          <AlertDescription>
            {t(
              '当前员工账号未分配「products」页面权限，请联系超级管理员在权限管理中开通。',
              'Your staff account does not have the "products" page grant. Contact a superadmin.'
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
    setActiveProductId(null)
    setProductSheetOpen(true)
  }

  const openEditProduct = (id: string) => {
    setActiveProductId(id)
    setProductSheetOpen(true)
  }

  const openCreateCategory = () => {
    setActiveCategory(null)
    setCategorySheetOpen(true)
  }

  const openEditCategory = (cat: AdminProductCategory) => {
    setActiveCategory(cat)
    setCategorySheetOpen(true)
  }

  const totalPages = Math.max(1, Math.ceil(productsCount / PAGE_SIZE))
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            {t('商品与分类', 'Products & Categories')}
          </h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t(
              '一体化管理商品目录、Item 233 定制报价区间、R2 视频素材、扩展属性与树形分类。',
              'Unified catalog for retail & custom-quote products, R2 videos, extended attributes, and category hierarchy.'
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {mainTab === 'products' ? (
            <Button onClick={openCreateProduct} size="sm" data-testid="new-product-btn">
              <Plus className="h-4 w-4" />
              {t('新建商品', 'New Product')}
            </Button>
          ) : (
            <Button onClick={openCreateCategory} size="sm" data-testid="new-category-btn">
              <Plus className="h-4 w-4" />
              {t('新建分类', 'New Category')}
            </Button>
          )}
        </div>
      </div>

      {/* Main Tabs */}
      <Tabs value={mainTab} onValueChange={v => setMainTab(v as 'products' | 'categories')}>
        <TabsList>
          <TabsTrigger value="products" data-testid="tab-products">
            <Package className="mr-1.5 h-3.5 w-3.5" />
            {t('商品管理', 'Products')}
            <Badge variant="muted" className="ml-2 px-1.5 py-0 text-[10px] tabular-nums">
              {productsCount}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="categories" data-testid="tab-categories">
            <FolderTree className="mr-1.5 h-3.5 w-3.5" />
            {t('分类管理', 'Categories')}
            <Badge variant="muted" className="ml-2 px-1.5 py-0 text-[10px] tabular-nums">
              {categories.length}
            </Badge>
          </TabsTrigger>
        </TabsList>

        {/* TAB 1: PRODUCTS */}
        <TabsContent value="products" className="space-y-4">
          {/* Filters Toolbar */}
          <Card>
            <CardContent className="p-4">
              <form
                onSubmit={handleSearchSubmit}
                className="flex flex-wrap items-center gap-2.5"
              >
                <div className="relative min-w-[220px] flex-1 max-w-md">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={searchInput}
                    onChange={e => setSearchInput(e.target.value)}
                    placeholder={t('搜索商品标题或 Handle...', 'Search product title or handle...')}
                    className="pl-8"
                    data-testid="products-search-input"
                  />
                </div>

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
                    const spec = specsByProductId[prod.id]
                    const isCustom = spec?.pricing_mode === 'custom_quote'
                    const display = isCustom && spec ? formatCustomProductPricingDisplay(spec) : null
                    const basePrice = resolveStandardBasePrice(prod)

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
                              <img
                                src={prod.thumbnail}
                                alt=""
                                className="h-10 w-10 rounded-md border border-border object-cover shrink-0 bg-zinc-50"
                              />
                            ) : (
                              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-border bg-zinc-50 text-muted-foreground">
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
                          <Badge variant={prod.status === 'published' ? 'success' : 'muted'}>
                            {translateProductStatus(prod.status, locale)}
                          </Badge>
                        </TableCell>

                        <TableCell className="whitespace-nowrap">
                          {isCustom && display ? (
                            <div className="flex flex-col gap-0.5">
                              <div className="flex items-center gap-1.5">
                                <Badge variant="default" className="text-[11px]">
                                  <Sparkles className="h-3 w-3" />
                                  {t('定制询价', 'Custom Quote')}
                                </Badge>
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
                          ) : (
                            <div className="flex flex-col gap-0.5">
                              <Badge variant="outline" className="w-fit text-[11px]">
                                {t('标准标品', 'Standard')}
                              </Badge>
                              <div className="text-xs tabular-nums text-muted-foreground">
                                {basePrice
                                  ? formatMoney(Math.round(basePrice.amount * 100), basePrice.currency)
                                  : t('未设标价', 'No retail price')}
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
                            <Pencil className="h-3.5 w-3.5" />
                            {t('编辑', 'Edit')}
                          </Button>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            ) : null}

            {/* Pagination Footer */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-zinc-50/60 px-4 py-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {t(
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

        {/* TAB 2: CATEGORIES */}
        <TabsContent value="categories" className="space-y-4">
          {categoriesError && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('加载分类树失败', 'Failed to load categories')}</AlertTitle>
              <AlertDescription className="mt-2 flex items-center justify-between gap-2">
                <span>{categoriesError}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void loadCategoriesAndTags()}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试', 'Retry')}
                </Button>
              </AlertDescription>
            </Alert>
          )}

          <Card className="overflow-hidden">
            {loadingCategories && categories.length === 0 ? (
              <div className="space-y-3 p-6">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-2/3" />
              </div>
            ) : categoryTree.length === 0 ? (
              <div className="p-12 text-center text-sm text-muted-foreground">
                {t('暂无商品分类，点击右上角「新建分类」。', 'No categories yet. Click New Category.')}
              </div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('分类层级与名称', 'Category Hierarchy')}</TableHead>
                    <TableHead>{t('Handle', 'Handle')}</TableHead>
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
                            <Pencil className="h-3.5 w-3.5" />
                            {t('编辑', 'Edit')}
                          </Button>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            )}
          </Card>
        </TabsContent>
      </Tabs>

      {/* Unified Product Editor Sheet (keyed by activeProductId to isolate draft state!) */}
      <ProductEditorSheet
        key={activeProductId || 'new-product'}
        productId={activeProductId}
        open={productSheetOpen}
        onOpenChange={setProductSheetOpen}
        categories={categories}
        tags={tags}
        onProductSaved={(saved, created) => {
          if (created) {
            setActiveProductId(saved.id)
          }
          void loadProducts()
        }}
        onPricingSaved={(prodId, spec) => {
          setSpecsByProductId(prev => ({ ...prev, [prodId]: spec }))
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
          void loadCategoriesAndTags()
        }}
      />
    </div>
  )
}
