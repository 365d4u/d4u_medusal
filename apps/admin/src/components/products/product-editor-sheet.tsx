'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Check,
  Film,
  ImagePlus,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  Upload,
} from 'lucide-react'
import { adminApi, AdminApiError } from '@/lib/api-client'
import type {
  AdminProductCategory,
  AdminProductSummary,
  AdminProductTag,
  CustomProductPricingMode,
  CustomProductPricingSpec,
  ProductAttributesRecord,
  ProductPricingSpecSource,
} from '@/lib/admin-types'
import {
  formatDateTime,
  formatMoney,
  parseMajorToCents,
  translateProductStatus,
} from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import {
  buildProductPricingFormState,
  generateSlugHandle,
  MAX_ESTIMATED_PRICE_NOTE_LENGTH,
  normalizeProductAttributes,
  PRODUCT_ATTRIBUTE_FLAG_KEYS,
  PRODUCT_ATTRIBUTE_TEXT_KEYS,
  projectCategoryTree,
  validateProductPricingForm,
  validateR2PresignedPutUrl,
  validateVideoFileForR2,
  type ProductPricingFormState,
} from '@/lib/phase2-domains'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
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
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'

interface ProductEditorSheetProps {
  productId: string | null // null => create mode
  open: boolean
  onOpenChange: (open: boolean) => void
  categories: AdminProductCategory[]
  tags: AdminProductTag[]
  onProductSaved: (product: AdminProductSummary, created: boolean) => void
  onPricingSaved: (productId: string, spec: CustomProductPricingSpec) => void
}

function putFileToPresignedUrl(
  url: string,
  file: File,
  headers: Record<string, string> | undefined,
  signal: AbortSignal,
  onProgress: (percent: number) => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Upload aborted'))
      return
    }
    const xhr = new XMLHttpRequest()
    const abortHandler = () => xhr.abort()
    xhr.open('PUT', url)
    xhr.timeout = 5 * 60 * 1000
    xhr.setRequestHeader('Content-Type', headers?.['content-type'] || 'video/mp4')
    xhr.upload.onprogress = e => {
      if (e.lengthComputable && e.total > 0) {
        onProgress(Math.min(100, Math.floor((e.loaded * 100) / e.total)))
      }
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve()
      else reject(new Error(`Storage rejected upload (${xhr.status})`))
    }
    xhr.onerror = () => reject(new Error('Storage upload network error'))
    xhr.ontimeout = () => reject(new Error('Storage upload timed out'))
    xhr.onabort = () => reject(new Error('Upload canceled'))
    signal.addEventListener('abort', abortHandler, { once: true })
    xhr.onloadend = () => signal.removeEventListener('abort', abortHandler)
    xhr.send(file)
  })
}

export function ProductEditorSheet({
  productId,
  open,
  onOpenChange,
  categories,
  tags,
  onProductSaved,
  onPricingSaved,
}: ProductEditorSheetProps) {
  const { locale, t } = useAdminI18n()
  const [activeId, setActiveId] = React.useState<string | null>(productId)
  const [drawerTab, setDrawerTab] = React.useState<'basic' | 'pricing' | 'media'>('basic')

  // Guard against stale async responses across product switches
  const reqSeqRef = React.useRef(0)
  const abortRef = React.useRef<AbortController | null>(null)
  const uploadAbortRef = React.useRef<AbortController | null>(null)

  const [loading, setLoading] = React.useState(Boolean(productId))
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [product, setProduct] = React.useState<AdminProductSummary | null>(null)

  // Section 1: Basic Info & Taxonomy
  const [title, setTitle] = React.useState('')
  const [subtitle, setSubtitle] = React.useState('')
  const [handle, setHandle] = React.useState('')
  const [handleTouched, setHandleTouched] = React.useState(false)
  const [status, setStatus] = React.useState<'published' | 'draft'>('draft')
  const [description, setDescription] = React.useState('')
  const [selectedCategoryIds, setSelectedCategoryIds] = React.useState<string[]>([])
  const [selectedTagIds, setSelectedTagIds] = React.useState<string[]>([])
  const [savingBasic, setSavingBasic] = React.useState(false)

  // Section 2: Pricing Mode & Custom Quote Spec + Variant Prices
  const [pricingLoading, setPricingLoading] = React.useState(false)
  const [pricingError, setPricingError] = React.useState<string | null>(null)
  const [pricingForbidden, setPricingForbidden] = React.useState(false)
  const [pricingSource, setPricingSource] = React.useState<ProductPricingSpecSource>('default_standard')
  const [pricingUpdatedAt, setPricingUpdatedAt] = React.useState<string | null>(null)
  const [pricingForm, setPricingForm] = React.useState<ProductPricingFormState>(() =>
    buildProductPricingFormState(null)
  )
  const [pricingDirty, setPricingDirty] = React.useState(false)
  const [savingPricing, setSavingPricing] = React.useState(false)
  const [pricingSaveError, setPricingSaveError] = React.useState<string | null>(null)
  const [variantPriceInputs, setVariantPriceInputs] = React.useState<Record<string, string>>({})
  const [savingVariantIds, setSavingVariantIds] = React.useState<Set<string>>(new Set())

  // Section 3: Images, R2 Video & Extended Attributes
  const [thumbnail, setThumbnail] = React.useState('')
  const [images, setImages] = React.useState<Array<{ url: string }>>([])
  const [newImageUrl, setNewImageUrl] = React.useState('')
  const [uploadingImage, setUploadingImage] = React.useState(false)
  const [savingMedia, setSavingMedia] = React.useState(false)
  const imageFileInputRef = React.useRef<HTMLInputElement | null>(null)

  const [attrsLoading, setAttrsLoading] = React.useState(false)
  const [attrsError, setAttrsError] = React.useState<string | null>(null)
  const [attrs, setAttrs] = React.useState<ProductAttributesRecord>(() =>
    normalizeProductAttributes(null)
  )
  const [attrsDirty, setAttrsDirty] = React.useState(false)
  const [savingAttrs, setSavingAttrs] = React.useState(false)

  const [videoUploadStatus, setVideoUploadStatus] = React.useState<string | null>(null)
  const [videoUploadError, setVideoUploadError] = React.useState<string | null>(null)
  const videoFileInputRef = React.useRef<HTMLInputElement | null>(null)

  const categoryTree = React.useMemo(() => projectCategoryTree(categories), [categories])

  const loadAll = React.useCallback(async (targetId: string) => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++reqSeqRef.current

    setLoading(true)
    setLoadError(null)
    setPricingLoading(true)
    setPricingError(null)
    setPricingForbidden(false)
    setPricingSaveError(null)
    setAttrsLoading(true)
    setAttrsError(null)

    const [prodRes, specRes, attrRes] = await Promise.allSettled([
      adminApi.getProduct(targetId, controller.signal),
      adminApi.getProductPricingSpec(targetId, controller.signal),
      adminApi.getProductAttributes(targetId, controller.signal),
    ])

    if (controller.signal.aborted || seq !== reqSeqRef.current) return

    if (prodRes.status === 'fulfilled') {
      const p = prodRes.value
      setProduct(p)
      setTitle(p.title || '')
      setSubtitle(p.subtitle || '')
      setHandle(p.handle || '')
      setHandleTouched(true)
      setStatus(p.status === 'published' ? 'published' : 'draft')
      setDescription(p.description || '')
      setSelectedCategoryIds((p.categories || []).map(c => c.id))
      setSelectedTagIds((p.tags || []).map(tg => tg.id))
      setThumbnail(p.thumbnail || '')
      setImages((p.images || []).filter(img => Boolean(img?.url)).map(img => ({ url: img.url })))

      const nextVariantPrices: Record<string, string> = {}
      for (const v of p.variants || []) {
        const usd = (v.prices || []).find(pr => pr.currency_code?.toLowerCase() === 'usd') || v.prices?.[0]
        if (usd && typeof usd.amount === 'number' && Number.isFinite(usd.amount)) {
          nextVariantPrices[v.id] = String(usd.amount)
        } else {
          nextVariantPrices[v.id] = ''
        }
      }
      setVariantPriceInputs(nextVariantPrices)
    } else {
      setLoadError(
        prodRes.reason instanceof Error ? prodRes.reason.message : 'Failed to load product'
      )
    }
    setLoading(false)

    if (specRes.status === 'fulfilled') {
      const s = specRes.value
      setPricingSource(s.source)
      setPricingUpdatedAt(s.spec?.updated_at ?? null)
      setPricingForm(buildProductPricingFormState(s.resolved_pricing))
      setPricingDirty(false)
    } else {
      const err = specRes.reason
      if (err instanceof AdminApiError && err.status === 403) {
        setPricingForbidden(true)
      }
      setPricingError(err instanceof Error ? err.message : 'Failed to load pricing spec')
    }
    setPricingLoading(false)

    if (attrRes.status === 'fulfilled') {
      setAttrs(normalizeProductAttributes(attrRes.value.attributes))
      setAttrsDirty(false)
    } else {
      setAttrsError(
        attrRes.reason instanceof Error ? attrRes.reason.message : 'Failed to load attributes'
      )
    }
    setAttrsLoading(false)
  }, [])

  React.useEffect(() => {
    setActiveId(productId)
    if (!open) return
    if (productId) {
      void loadAll(productId)
    } else {
      abortRef.current?.abort()
      reqSeqRef.current += 1
      setLoading(false)
      setLoadError(null)
      setProduct(null)
      setTitle('')
      setSubtitle('')
      setHandle('')
      setHandleTouched(false)
      setStatus('draft')
      setDescription('')
      setSelectedCategoryIds([])
      setSelectedTagIds([])
      setThumbnail('')
      setImages([])
      setPricingForm(buildProductPricingFormState(null))
      setPricingSource('default_standard')
      setPricingUpdatedAt(null)
      setPricingDirty(false)
      setPricingError(null)
      setAttrs(normalizeProductAttributes(null))
      setAttrsDirty(false)
      setAttrsError(null)
      setDrawerTab('basic')
    }
    return () => {
      abortRef.current?.abort()
      uploadAbortRef.current?.abort()
    }
  }, [productId, open, loadAll])

  const pricingValidation = React.useMemo(
    () => validateProductPricingForm(pricingForm, locale),
    [pricingForm, locale]
  )

  const handleToggleCategory = (catId: string, checked: boolean) => {
    setSelectedCategoryIds(prev => {
      if (checked) return prev.includes(catId) ? prev : [...prev, catId]
      return prev.filter(id => id !== catId)
    })
  }

  const handleToggleTag = (tagId: string) => {
    setSelectedTagIds(prev =>
      prev.includes(tagId) ? prev.filter(id => id !== tagId) : [...prev, tagId]
    )
  }

  const handleSaveBasic = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleanTitle = title.trim()
    if (!cleanTitle) {
      toast.error(t('请输入商品标题', 'Product title is required'))
      return
    }
    const cleanHandle = (handle.trim() || generateSlugHandle(cleanTitle)).trim()
    if (!cleanHandle) {
      toast.error(t('请输入合法的商品 Handle（字母/数字/连字符）', 'A valid product handle is required'))
      return
    }

    const seq = reqSeqRef.current
    setSavingBasic(true)
    try {
      const payload: Record<string, unknown> = {
        title: cleanTitle,
        subtitle: subtitle.trim() || null,
        handle: cleanHandle,
        status,
        description: description.trim() || null,
        categories: selectedCategoryIds.map(id => ({ id })),
        tags: selectedTagIds.map(id => ({ id })),
      }

      if (!activeId) {
        const created = await adminApi.createProduct(payload)
        if (seq !== reqSeqRef.current) return
        setActiveId(created.id)
        setProduct(created)
        setHandle(created.handle || cleanHandle)
        toast.success(t(`已创建商品「${created.title}」`, `Created product "${created.title}"`))
        onProductSaved(created, true)
        void loadAll(created.id)
      } else {
        const updated = await adminApi.updateProduct(activeId, payload)
        if (seq !== reqSeqRef.current) return
        setProduct(prev => (prev ? { ...prev, ...updated } : updated))
        toast.success(t('商品基础信息已保存', 'Product details saved'))
        onProductSaved(updated, false)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('保存商品信息失败', 'Failed to save product'))
    } finally {
      if (seq === reqSeqRef.current) setSavingBasic(false)
    }
  }

  const handlePricingModeChange = (mode: CustomProductPricingMode) => {
    if (pricingForm.pricing_mode === mode || savingPricing || pricingForbidden) return
    setPricingForm(prev => ({ ...prev, pricing_mode: mode }))
    setPricingDirty(true)
    setPricingSaveError(null)
  }

  const handleSavePricing = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!activeId || savingPricing || pricingForbidden) return
    setPricingSaveError(null)

    if (!pricingValidation.valid || !pricingValidation.payload) {
      const firstErr =
        Object.values(pricingValidation.errors).find(Boolean) ||
        t('请先修正定价区间或定金校验错误', 'Please fix validation errors before saving')
      setPricingSaveError(firstErr)
      toast.error(firstErr)
      return
    }

    const seq = reqSeqRef.current
    const targetId = activeId
    setSavingPricing(true)
    try {
      const updated = await adminApi.updateProductPricingSpec(targetId, pricingValidation.payload)
      if (seq !== reqSeqRef.current) return
      setPricingSource('spec')
      setPricingUpdatedAt(updated.spec?.updated_at ?? new Date().toISOString())
      setPricingForm(buildProductPricingFormState(updated.spec))
      setPricingDirty(false)
      setPricingSaveError(null)
      toast.success(t('定制报价规则已保存', 'Pricing specification saved'))
      onPricingSaved(targetId, { ...updated.spec, product_id: targetId })
    } catch (err) {
      if (seq !== reqSeqRef.current) return
      if (err instanceof AdminApiError && err.status === 403) {
        setPricingForbidden(true)
      }
      const msg = err instanceof Error ? err.message : t('保存定制报价失败', 'Failed to save pricing')
      setPricingSaveError(msg)
      toast.error(msg)
    } finally {
      if (seq === reqSeqRef.current) setSavingPricing(false)
    }
  }

  const handleSaveVariantPrice = async (variantId: string) => {
    if (!activeId || savingVariantIds.has(variantId)) return
    const raw = (variantPriceInputs[variantId] || '').trim()
    const cents = parseMajorToCents(raw, { allowZero: false })
    if (cents === null) {
      toast.error(t('请输入大于 0 的合法 USD 金额', 'Enter a valid positive USD price'))
      return
    }
    const majorAmount = Number((cents / 100).toFixed(2))
    setSavingVariantIds(prev => new Set(prev).add(variantId))
    try {
      const res = await adminApi.updateProductVariant(activeId, variantId, {
        prices: [{ currency_code: 'usd', amount: majorAmount }],
      })
      if (res.product) {
        setProduct(res.product)
        onProductSaved(res.product, false)
      }
      toast.success(t('变体价格已更新', 'Variant price updated'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('更新变体价格失败', 'Failed to update variant price'))
    } finally {
      setSavingVariantIds(prev => {
        const next = new Set(prev)
        next.delete(variantId)
        return next
      })
    }
  }

  const handleAddImageUrl = () => {
    const clean = newImageUrl.trim()
    if (!clean || !/^https?:\/\//i.test(clean)) {
      toast.error(t('请输入以 http:// 或 https:// 开头的图片 URL', 'Enter a valid http(s) image URL'))
      return
    }
    setImages(prev => (prev.some(i => i.url === clean) ? prev : [...prev, { url: clean }]))
    if (!thumbnail) setThumbnail(clean)
    setNewImageUrl('')
  }

  const handleUploadImageFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0]
    e.currentTarget.value = ''
    if (!file) return
    const seq = reqSeqRef.current
    setUploadingImage(true)
    try {
      const { url } = await adminApi.uploadAdminImage(file)
      if (seq !== reqSeqRef.current) return
      setImages(prev => (prev.some(i => i.url === url) ? prev : [...prev, { url }]))
      setThumbnail(prev => prev || url)
      toast.success(t('图片已上传，点击「保存图片」生效', 'Image uploaded — click Save Media to persist'))
    } catch (err) {
      if (seq !== reqSeqRef.current) return
      toast.error(err instanceof Error ? err.message : t('图片上传失败', 'Image upload failed'))
    } finally {
      if (seq === reqSeqRef.current) setUploadingImage(false)
    }
  }

  const handleSaveMedia = async () => {
    if (!activeId || savingMedia) return
    const seq = reqSeqRef.current
    setSavingMedia(true)
    try {
      const updated = await adminApi.updateProduct(activeId, {
        thumbnail: thumbnail.trim() || null,
        images: images.map(img => ({ url: img.url })),
      })
      if (seq !== reqSeqRef.current) return
      setProduct(prev => (prev ? { ...prev, ...updated } : updated))
      toast.success(t('商品图片与主图已保存', 'Product images saved'))
      onProductSaved(updated, false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('保存图片失败', 'Failed to save images'))
    } finally {
      if (seq === reqSeqRef.current) setSavingMedia(false)
    }
  }

  const handleUploadR2Video = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0]
    e.currentTarget.value = ''
    if (!file) return

    const fileErr = validateVideoFileForR2(file, locale)
    if (fileErr) {
      setVideoUploadError(fileErr)
      toast.error(fileErr)
      return
    }

    uploadAbortRef.current?.abort()
    const controller = new AbortController()
    uploadAbortRef.current = controller
    const seq = reqSeqRef.current

    setVideoUploadError(null)
    setVideoUploadStatus(t('正在申请 R2 直传凭证...', 'Preparing R2 upload...'))

    try {
      const prep = await adminApi.prepareR2VideoUpload(file.size, controller.signal)
      if (controller.signal.aborted || seq !== reqSeqRef.current) return
      if (!prep.url || !prep.receipt || !validateR2PresignedPutUrl(prep.url)) {
        throw new Error(t('R2 上传地址校验失败，请重试', 'Invalid R2 presigned upload URL'))
      }

      setVideoUploadStatus(t('正在上传视频至 R2 (0%)...', 'Uploading video to R2 (0%)...'))
      await putFileToPresignedUrl(prep.url, file, prep.headers, controller.signal, pct => {
        if (seq === reqSeqRef.current) {
          setVideoUploadStatus(
            t(`正在上传视频至 R2 (${pct}%)...`, `Uploading video to R2 (${pct}%)...`)
          )
        }
      })

      if (controller.signal.aborted || seq !== reqSeqRef.current) return
      setVideoUploadStatus(t('正在确认 R2 视频发布...', 'Confirming R2 video publish...'))
      const completed = await adminApi.completeR2VideoUpload(prep.receipt, controller.signal)
      if (controller.signal.aborted || seq !== reqSeqRef.current) return

      setAttrs(prev => ({ ...prev, video: completed.url }))
      setAttrsDirty(true)
      setVideoUploadStatus(null)
      toast.success(t('R2 视频直传成功，请点击「保存扩展属性与视频」生效', 'R2 video uploaded — save attributes to persist'))
    } catch (err) {
      if (controller.signal.aborted || seq !== reqSeqRef.current) return
      const msg = err instanceof Error ? err.message : t('R2 视频上传失败', 'R2 video upload failed')
      setVideoUploadError(msg)
      setVideoUploadStatus(null)
      toast.error(msg)
    }
  }

  const updateAttrField = <K extends keyof ProductAttributesRecord>(
    key: K,
    value: ProductAttributesRecord[K]
  ) => {
    setAttrs(prev => {
      if (key === 'full_payment_only') {
        const flag = Boolean(value)
        return { ...prev, full_payment_only: flag, semi_full_payment_only: flag }
      }
      return { ...prev, [key]: value }
    })
    setAttrsDirty(true)
  }

  const handleSaveAttributes = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!activeId || savingAttrs) return
    const seq = reqSeqRef.current
    setSavingAttrs(true)
    try {
      const normalized = normalizeProductAttributes(attrs)
      const res = await adminApi.updateProductAttributes(activeId, normalized)
      if (seq !== reqSeqRef.current) return
      setAttrs(normalized)
      setAttrsDirty(false)
      if (res.product) {
        setProduct(prev => (prev ? { ...prev, metadata: res.product?.metadata ?? prev.metadata } : res.product ?? null))
      }
      toast.success(t('扩展属性与 R2 视频已安全合并保存', 'Extended attributes & R2 video saved'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('保存扩展属性失败', 'Failed to save attributes'))
    } finally {
      if (seq === reqSeqRef.current) setSavingAttrs(false)
    }
  }

  const textFieldLabel = (key: (typeof PRODUCT_ATTRIBUTE_TEXT_KEYS)[number]): string => {
    switch (key) {
      case 'specifications':
        return t('材质与规格参数 (specifications)', 'Specifications')
      case 'short_description':
        return t('简短卖点说明 (short_description)', 'Short Description')
      case 'personal_summary':
        return t('定制工艺摘要 (personal_summary)', 'Personalization Summary')
      case 'checkout_summary':
        return t('结账页摘要 (checkout_summary)', 'Checkout Summary')
      case 'cd_no':
        return t('定制版型编号 (cd_no)', 'Design Code (cd_no)')
    }
  }

  const flagFieldLabel = (key: (typeof PRODUCT_ATTRIBUTE_FLAG_KEYS)[number]): string => {
    switch (key) {
      case 'is_semi':
        return t('半定制商品 (is_semi)', 'Semi-Custom Product')
      case 'is_ready_to_ship':
        return t('现货速发 (is_ready_to_ship)', 'Ready to Ship')
      case 'semi_deposit':
        return t('半定制支持定金 (semi_deposit)', 'Semi-Custom Deposit')
      case 'full_payment_only':
        return t('仅全款支付 (full_payment_only)', 'Full Payment Only')
      case 'show_on_checkout':
        return t('结账页推荐展示 (show_on_checkout)', 'Show on Checkout')
    }
  }

  const sourceBadge = React.useMemo(() => {
    if (pricingSource === 'spec') {
      return { variant: 'success' as const, label: t('已保存定价规则', 'Saved Spec') }
    }
    if (pricingSource === 'legacy_heuristic') {
      return { variant: 'warning' as const, label: t('历史兜底识别', 'Legacy Heuristic') }
    }
    return { variant: 'muted' as const, label: t('默认标准标品', 'Default Standard') }
  }, [pricingSource, t])

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-3xl p-0 flex flex-col bg-background"
        data-testid="product-editor-sheet"
      >
        <SheetHeader className="shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <SheetTitle data-testid="product-editor-title">
              {activeId
                ? product?.title || t('编辑商品', 'Edit Product')
                : t('新建商品', 'New Product')}
            </SheetTitle>
            {activeId && product?.status && (
              <Badge variant={product.status === 'published' ? 'success' : 'muted'}>
                {translateProductStatus(product.status, locale)}
              </Badge>
            )}
            {activeId && (
              <Badge variant="outline" className="font-mono text-[11px]">
                {activeId}
              </Badge>
            )}
          </div>
          <SheetDescription>
            {activeId
              ? t(
                  '一体化编辑商品基础资料、Item 233 定制报价规则、多图素材、R2 视频及扩展属性。',
                  'Manage product details, Item 233 custom quote pricing, media gallery, R2 video, and extended attributes.'
                )
              : t(
                  '先填写并保存基础信息与归类，随后即可继续配置定制报价规则与 R2 视频素材。',
                  'Save basic info and taxonomy first, then configure custom pricing and R2 media.'
                )}
          </SheetDescription>
        </SheetHeader>

        <div className="border-b border-border px-6 py-2.5 bg-zinc-50/70 shrink-0">
          <Tabs
            value={drawerTab}
            onValueChange={v => setDrawerTab(v as 'basic' | 'pricing' | 'media')}
          >
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="basic" data-testid="product-sheet-tab-basic">
                {t('基础信息与归类', 'Basic & Taxonomy')}
              </TabsTrigger>
              <TabsTrigger value="pricing" disabled={!activeId} data-testid="product-sheet-tab-pricing">
                {t('定价与定制报价', 'Pricing & Quote')}
              </TabsTrigger>
              <TabsTrigger value="media" disabled={!activeId} data-testid="product-sheet-tab-media">
                {t('图片、R2 视频与属性', 'Media, R2 & Attrs')}
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        <ScrollArea className="flex-1">
          <div className="p-6">
            {loading ? (
              <div className="space-y-4" data-testid="product-editor-loading">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-2/3" />
                <Skeleton className="h-24 w-full" />
                <Skeleton className="h-32 w-full" />
              </div>
            ) : loadError ? (
              <Alert variant="destructive" data-testid="product-editor-error">
                <AlertTriangle className="h-4 w-4" />
                <AlertTitle>{t('加载商品详情失败', 'Failed to load product')}</AlertTitle>
                <AlertDescription className="mt-2 flex flex-col gap-3">
                  <span>{loadError}</span>
                  {activeId && (
                    <div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void loadAll(activeId)}
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        {t('重试', 'Retry')}
                      </Button>
                    </div>
                  )}
                </AlertDescription>
              </Alert>
            ) : (
              <Tabs
                value={drawerTab}
                onValueChange={v => setDrawerTab(v as 'basic' | 'pricing' | 'media')}
              >
                {/* TAB 1: BASIC INFO & TAXONOMY */}
                <TabsContent value="basic" className="mt-0">
                  <form onSubmit={e => void handleSaveBasic(e)} className="space-y-5">
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label htmlFor="prod-title">{t('商品标题 *', 'Title *')}</Label>
                        <Input
                          id="prod-title"
                          data-testid="product-title-input"
                          value={title}
                          onChange={e => {
                            const val = e.target.value
                            setTitle(val)
                            if (!handleTouched && !activeId) {
                              setHandle(generateSlugHandle(val))
                            }
                          }}
                          placeholder={t('例如：14K Moissanite Custom Pendant', 'e.g. 14K Moissanite Custom Pendant')}
                          required
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="prod-subtitle">{t('副标题', 'Subtitle')}</Label>
                        <Input
                          id="prod-subtitle"
                          data-testid="product-subtitle-input"
                          value={subtitle}
                          onChange={e => setSubtitle(e.target.value)}
                          placeholder={t('可选副标题', 'Optional subtitle')}
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="prod-handle">{t('URL Handle *', 'Handle *')}</Label>
                        <Input
                          id="prod-handle"
                          data-testid="product-handle-input"
                          className="font-mono text-xs"
                          value={handle}
                          onChange={e => {
                            setHandleTouched(true)
                            setHandle(e.target.value)
                          }}
                          placeholder="custom-moissanite-pendant"
                          required
                        />
                      </div>

                      <div className="space-y-1.5">
                        <Label htmlFor="prod-status">{t('上架状态', 'Status')}</Label>
                        <Select
                          value={status}
                          onValueChange={v => setStatus(v === 'published' ? 'published' : 'draft')}
                        >
                          <SelectTrigger id="prod-status" data-testid="product-status-select">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="published">{t('已上架', 'Published')}</SelectItem>
                            <SelectItem value="draft">{t('草稿', 'Draft')}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="prod-desc">{t('商品完整描述', 'Full Description')}</Label>
                      <Textarea
                        id="prod-desc"
                        data-testid="product-description-input"
                        rows={4}
                        value={description}
                        onChange={e => setDescription(e.target.value)}
                        placeholder={t('填写面向前台展示的详细描述...', 'Enter storefront product description...')}
                      />
                    </div>

                    <Separator />

                    {/* Categories Multi-Select Tree */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <Label>{t('所属商品分类（多选）', 'Categories (Multi-select)')}</Label>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {t(`已选 ${selectedCategoryIds.length} 项`, `${selectedCategoryIds.length} selected`)}
                        </span>
                      </div>
                      {categoryTree.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                          {t('暂无可用分类，可在「分类管理」Tab 新建。', 'No categories available yet.')}
                        </div>
                      ) : (
                        <div className="max-h-48 overflow-y-auto rounded-lg border border-border bg-zinc-50/50 p-2 space-y-1">
                          {categoryTree.map(node => {
                            const checked = selectedCategoryIds.includes(node.category.id)
                            return (
                              <label
                                key={node.category.id}
                                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-accent cursor-pointer"
                                style={{ paddingLeft: `${8 + node.depth * 18}px` }}
                              >
                                <Checkbox
                                  checked={checked}
                                  onCheckedChange={val =>
                                    handleToggleCategory(node.category.id, val === true)
                                  }
                                />
                                <span className="truncate font-medium text-foreground">
                                  {node.category.name}
                                </span>
                                <span className="font-mono text-[11px] text-muted-foreground">
                                  /{node.category.handle}
                                </span>
                                {node.visibilityKind === 'internal' && (
                                  <Badge variant="muted" className="ml-auto text-[10px] px-1.5 py-0">
                                    {t('内部', 'Internal')}
                                  </Badge>
                                )}
                                {node.visibilityKind === 'inactive' && (
                                  <Badge variant="warning" className="ml-auto text-[10px] px-1.5 py-0">
                                    {t('已停用', 'Inactive')}
                                  </Badge>
                                )}
                              </label>
                            )
                          })}
                        </div>
                      )}
                    </div>

                    {/* Product Tags Multi-Select */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <Label>{t('商品标签（如 best-seller）', 'Product Tags (e.g. best-seller)')}</Label>
                        <span className="text-xs text-muted-foreground tabular-nums">
                          {t(`已选 ${selectedTagIds.length} 个`, `${selectedTagIds.length} selected`)}
                        </span>
                      </div>
                      {tags.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                          {t('暂无商品标签。', 'No product tags found.')}
                        </div>
                      ) : (
                        <div className="flex flex-wrap gap-2">
                          {tags.map(tag => {
                            const selected = selectedTagIds.includes(tag.id)
                            return (
                              <button
                                key={tag.id}
                                type="button"
                                onClick={() => handleToggleTag(tag.id)}
                                data-testid={`product-tag-${tag.value}`}
                                className={
                                  selected
                                    ? 'inline-flex items-center gap-1.5 rounded-full border border-zinc-900 bg-zinc-900 px-3 py-1 text-xs font-medium text-white transition-colors cursor-pointer'
                                    : 'inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-foreground hover:bg-accent transition-colors cursor-pointer'
                                }
                              >
                                {selected && <Check className="h-3 w-3" />}
                                <span>{tag.value}</span>
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
                      <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                        {t('取消', 'Cancel')}
                      </Button>
                      <Button type="submit" disabled={savingBasic} data-testid="save-product-basic-btn">
                        {savingBasic && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        {activeId
                          ? t('保存基础信息', 'Save Basic Info')
                          : t('创建商品', 'Create Product')}
                      </Button>
                    </div>
                  </form>
                </TabsContent>

                {/* TAB 2: PRICING MODE & CUSTOM QUOTE SPEC */}
                <TabsContent value="pricing" className="mt-0 space-y-6">
                  {pricingLoading ? (
                    <div className="space-y-3">
                      <Skeleton className="h-12 w-full" />
                      <Skeleton className="h-24 w-full" />
                      <Skeleton className="h-20 w-full" />
                    </div>
                  ) : pricingError && !pricingForm ? (
                    <Alert variant="destructive">
                      <AlertTriangle className="h-4 w-4" />
                      <AlertTitle>{t('定价规格加载失败', 'Failed to load pricing spec')}</AlertTitle>
                      <AlertDescription>{pricingError}</AlertDescription>
                    </Alert>
                  ) : (
                    <form onSubmit={e => void handleSavePricing(e)} noValidate className="space-y-5">
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-zinc-50 px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-foreground">
                            {t('Item 233 定制报价规格', 'Item 233 Custom Pricing Spec')}
                          </span>
                          <Badge variant={sourceBadge.variant} data-testid="pricing-source-badge">
                            {sourceBadge.label}
                          </Badge>
                          <Badge variant="outline" className="uppercase font-mono text-[11px]">
                            {pricingForm.currency_code}
                          </Badge>
                        </div>
                        {pricingUpdatedAt && (
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {t('更新于', 'Updated')} {formatDateTime(pricingUpdatedAt, locale)}
                          </span>
                        )}
                      </div>

                      {pricingError && (
                        <Alert variant="warning">
                          <AlertTriangle className="h-4 w-4" />
                          <AlertDescription>{pricingError}</AlertDescription>
                        </Alert>
                      )}

                      {pricingSaveError && (
                        <Alert variant="destructive" data-testid="custom-pricing-error-alert">
                          <AlertTriangle className="h-4 w-4" />
                          <AlertDescription>{pricingSaveError}</AlertDescription>
                        </Alert>
                      )}

                      {/* Mode Selector Radio Cards */}
                      <div className="space-y-2">
                        <Label>{t('前台定价模式', 'Storefront Pricing Mode')}</Label>
                        <div
                          role="radiogroup"
                          aria-label={t('前台定价模式', 'Storefront Pricing Mode')}
                          className="grid grid-cols-1 gap-3 sm:grid-cols-2"
                        >
                          {(
                            [
                              {
                                value: 'standard' as const,
                                title: t('标准标品', 'Standard Retail'),
                                desc: t(
                                  '直接按 Medusa 变体标价售卖与加购结账。',
                                  'Uses Medusa variant retail prices for standard checkout.'
                                ),
                              },
                              {
                                value: 'custom_quote' as const,
                                title: t('定制询价', 'Custom Quote'),
                                desc: t(
                                  '展示估价区间与启动定金，引导客服或定制流程报价。',
                                  'Displays estimated range & starting deposit for bespoke orders.'
                                ),
                              },
                            ] as const
                          ).map(opt => {
                            const selected = pricingForm.pricing_mode === opt.value
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                role="radio"
                                aria-checked={selected}
                                data-testid={`pricing-mode-${opt.value}`}
                                disabled={savingPricing || pricingForbidden}
                                onClick={() => handlePricingModeChange(opt.value)}
                                className={
                                  selected
                                    ? 'flex flex-col items-start gap-1 rounded-lg border-2 border-zinc-900 bg-zinc-50 px-4 py-3 text-left transition-colors cursor-pointer'
                                    : 'flex flex-col items-start gap-1 rounded-lg border border-border bg-background px-4 py-3 text-left hover:bg-zinc-50 transition-colors cursor-pointer'
                                }
                              >
                                <div className="flex w-full items-center justify-between gap-2">
                                  <span className="text-sm font-semibold text-foreground">
                                    {opt.title}
                                  </span>
                                  <span
                                    className={
                                      selected
                                        ? 'h-4 w-4 rounded-full border-[5px] border-zinc-900 bg-white'
                                        : 'h-4 w-4 rounded-full border border-zinc-400 bg-white'
                                    }
                                  />
                                </div>
                                <span className="text-xs text-muted-foreground">{opt.desc}</span>
                              </button>
                            )
                          })}
                        </div>
                      </div>

                      {pricingForm.pricing_mode === 'custom_quote' ? (
                        <div className="space-y-4">
                          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                            <div className="space-y-1.5">
                              <Label htmlFor="pricing-deposit">
                                {t('启动定金 (USD)', 'Starting Deposit (USD)')}
                              </Label>
                              <Input
                                id="pricing-deposit"
                                data-testid="pricing-deposit-input"
                                type="text"
                                inputMode="decimal"
                                className="tabular-nums"
                                placeholder="100"
                                value={pricingForm.deposit_major}
                                onChange={e => {
                                  setPricingForm(prev => ({ ...prev, deposit_major: e.target.value }))
                                  setPricingDirty(true)
                                  setPricingSaveError(null)
                                }}
                              />
                              {(pricingValidation.errors.deposit ||
                                pricingValidation.errors.deposit_exceeds_min) && (
                                <p
                                  className="text-xs text-red-600"
                                  data-testid="pricing-deposit-error"
                                >
                                  {pricingValidation.errors.deposit ||
                                    pricingValidation.errors.deposit_exceeds_min}
                                </p>
                              )}
                            </div>

                            <div className="space-y-1.5">
                              <Label htmlFor="pricing-min">
                                {t('预估最低总价 (USD)', 'Est. Min Total (USD)')}
                              </Label>
                              <Input
                                id="pricing-min"
                                data-testid="pricing-min-input"
                                type="text"
                                inputMode="decimal"
                                className="tabular-nums"
                                placeholder="950"
                                value={pricingForm.estimated_min_major}
                                onChange={e => {
                                  setPricingForm(prev => ({
                                    ...prev,
                                    estimated_min_major: e.target.value,
                                  }))
                                  setPricingDirty(true)
                                  setPricingSaveError(null)
                                }}
                              />
                              {pricingValidation.errors.estimated_min && (
                                <p className="text-xs text-red-600">
                                  {pricingValidation.errors.estimated_min}
                                </p>
                              )}
                            </div>

                            <div className="space-y-1.5">
                              <Label htmlFor="pricing-max">
                                {t('预估最高总价 (USD)', 'Est. Max Total (USD)')}
                              </Label>
                              <Input
                                id="pricing-max"
                                data-testid="pricing-max-input"
                                type="text"
                                inputMode="decimal"
                                className="tabular-nums"
                                placeholder="1500"
                                value={pricingForm.estimated_max_major}
                                onChange={e => {
                                  setPricingForm(prev => ({
                                    ...prev,
                                    estimated_max_major: e.target.value,
                                  }))
                                  setPricingDirty(true)
                                  setPricingSaveError(null)
                                }}
                              />
                              {pricingValidation.errors.estimated_max && (
                                <p className="text-xs text-red-600">
                                  {pricingValidation.errors.estimated_max}
                                </p>
                              )}
                            </div>
                          </div>

                          {pricingValidation.errors.range && (
                            <p className="text-xs font-medium text-red-600" data-testid="pricing-range-error">
                              {pricingValidation.errors.range}
                            </p>
                          )}

                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between">
                              <Label htmlFor="pricing-note">
                                {t('前台估价备注', 'Estimated Price Note')}
                              </Label>
                              <span
                                className={
                                  pricingValidation.errors.note
                                    ? 'text-xs font-medium text-red-600 tabular-nums'
                                    : 'text-xs text-muted-foreground tabular-nums'
                                }
                              >
                                {pricingValidation.noteLength} / {MAX_ESTIMATED_PRICE_NOTE_LENGTH}
                              </span>
                            </div>
                            <Textarea
                              id="pricing-note"
                              data-testid="pricing-note-input"
                              rows={2}
                              value={pricingForm.estimated_price_note}
                              onChange={e => {
                                setPricingForm(prev => ({
                                  ...prev,
                                  estimated_price_note: e.target.value,
                                }))
                                setPricingDirty(true)
                                setPricingSaveError(null)
                              }}
                              placeholder={t(
                                '例如：最终价格取决于克重、链长与主石克拉数。',
                                'e.g. Final quote depends on gold weight, chain length, and stone carat.'
                              )}
                            />
                            {pricingValidation.errors.note && (
                              <p className="text-xs text-red-600" data-testid="pricing-note-error">
                                {pricingValidation.errors.note}
                              </p>
                            )}
                          </div>

                          {/* self_serve_deposit_enabled Switch */}
                          <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-zinc-50 px-4 py-3">
                            <div className="space-y-0.5">
                              <div className="flex items-center gap-2">
                                <ShieldCheck className="h-4 w-4 text-zinc-700" />
                                <Label htmlFor="pricing-self-serve" className="cursor-pointer">
                                  {t('允许客户自助支付定金 (self_serve_deposit_enabled)', 'Self-Serve Deposit Checkout')}
                                </Label>
                              </div>
                              <p className="text-xs text-muted-foreground">
                                {t(
                                  '开启后前台商品页允许客户按上述启动定金自助发起定制首付；关闭则仅由客服发卡收款。',
                                  'Allows storefront customers to pay the starting deposit directly; otherwise staff issues payment cards.'
                                )}
                              </p>
                            </div>
                            <Switch
                              id="pricing-self-serve"
                              data-testid="pricing-self-serve-switch"
                              checked={pricingForm.self_serve_deposit_enabled}
                              disabled={savingPricing || pricingForbidden}
                              onCheckedChange={checked => {
                                setPricingForm(prev => ({
                                  ...prev,
                                  self_serve_deposit_enabled: checked,
                                }))
                                setPricingDirty(true)
                              }}
                            />
                          </div>

                          {/* Live Storefront Preview Card */}
                          <div
                            className="rounded-lg border border-border bg-zinc-50 p-4 space-y-3"
                            data-testid="custom-pricing-preview"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                <Sparkles className="h-4 w-4 text-zinc-900" />
                                <span className="text-xs font-semibold text-foreground">
                                  {t('前台真实展示预览', 'Storefront Live Preview')}
                                </span>
                              </div>
                              {pricingValidation.display && (
                                <Badge variant="outline" className="text-[11px]">
                                  {pricingValidation.display.kind === 'range'
                                    ? t('区间估价', 'Range')
                                    : pricingValidation.display.kind === 'single'
                                      ? t('参考单价', 'Single Estimate')
                                      : pricingValidation.display.kind === 'deposit_only'
                                        ? t('仅展示定金', 'Deposit Only')
                                        : t('纯询价', 'Quote Only')}
                                </Badge>
                              )}
                            </div>

                            {pricingValidation.display ? (
                              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <div className="rounded-md border border-border bg-white p-3">
                                  <div className="text-[11px] text-muted-foreground">
                                    {t('商品列表卡片', 'Product Card')}
                                  </div>
                                  <div className="mt-1 text-sm font-semibold tabular-nums text-foreground">
                                    {pricingValidation.display.primary_label}
                                  </div>
                                  <div className="mt-0.5 text-xs text-muted-foreground">
                                    {pricingValidation.display.card_secondary_label}
                                  </div>
                                </div>
                                <div className="rounded-md border border-border bg-white p-3">
                                  <div className="text-[11px] text-muted-foreground">
                                    {t('商品详情页 (PDP)', 'Product Detail Page')}
                                  </div>
                                  <div className="mt-1 text-base font-semibold tabular-nums text-foreground">
                                    {pricingValidation.display.primary_label}
                                  </div>
                                  {pricingValidation.display.deposit_label && (
                                    <div className="mt-1 text-xs font-medium text-foreground">
                                      {pricingValidation.display.deposit_label}
                                      {pricingValidation.display.deposit_credit_note
                                        ? ` · ${pricingValidation.display.deposit_credit_note}`
                                        : ''}
                                    </div>
                                  )}
                                  {pricingForm.estimated_price_note.trim() && (
                                    <div className="mt-1 text-xs text-muted-foreground">
                                      {pricingForm.estimated_price_note.trim()}
                                    </div>
                                  )}
                                </div>
                              </div>
                            ) : (
                              <p className="text-xs text-red-600">
                                {t('请修正上方错误以查看预览。', 'Fix validation errors above to preview.')}
                              </p>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="space-y-4">
                          <Alert variant="default" data-testid="pricing-standard-notice">
                            <AlertTitle>{t('标准标品模式说明', 'Standard Retail Mode')}</AlertTitle>
                            <AlertDescription>
                              {t(
                                '切换并保存为「标准标品」后，前台将隐藏定制估价区间与定金提示，直接使用下方 Medusa 变体价格；如需切换回定制询价，可随时重新配置。',
                                'Saving as Standard hides custom quote ranges and uses Medusa variant prices below.'
                              )}
                            </AlertDescription>
                          </Alert>

                          {/* Standard Variants Price Table */}
                          <div className="rounded-lg border border-border overflow-hidden">
                            <div className="bg-zinc-50 px-4 py-2.5 border-b border-border flex items-center justify-between">
                              <span className="text-xs font-semibold text-foreground">
                                {t('商品变体与基础价 (USD)', 'Product Variants & Base Prices (USD)')}
                              </span>
                              <span className="text-xs text-muted-foreground tabular-nums">
                                {(product?.variants || []).length} {t('个变体', 'variants')}
                              </span>
                            </div>
                            {(product?.variants || []).length === 0 ? (
                              <div className="p-4 text-xs text-muted-foreground">
                                {t('该商品暂无变体记录。', 'No variants found for this product.')}
                              </div>
                            ) : (
                              <div className="divide-y divide-border">
                                {(product?.variants || []).map(v => {
                                  const savingV = savingVariantIds.has(v.id)
                                  return (
                                    <div
                                      key={v.id}
                                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-white"
                                    >
                                      <div className="min-w-0">
                                        <div className="text-sm font-medium text-foreground truncate">
                                          {v.title}
                                        </div>
                                        <div className="text-xs font-mono text-muted-foreground">
                                          SKU: {v.sku || '—'}
                                        </div>
                                      </div>
                                      <div className="flex items-center gap-2">
                                        <div className="relative w-28">
                                          <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                                            $
                                          </span>
                                          <Input
                                            type="text"
                                            inputMode="decimal"
                                            className="h-8 pl-6 text-xs tabular-nums"
                                            value={variantPriceInputs[v.id] ?? ''}
                                            onChange={e =>
                                              setVariantPriceInputs(prev => ({
                                                ...prev,
                                                [v.id]: e.target.value,
                                              }))
                                            }
                                          />
                                        </div>
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                          disabled={savingV}
                                          onClick={() => void handleSaveVariantPrice(v.id)}
                                        >
                                          {savingV && <Loader2 className="h-3 w-3 animate-spin" />}
                                          {t('改价', 'Update')}
                                        </Button>
                                      </div>
                                    </div>
                                  )
                                })}
                              </div>
                            )}
                          </div>
                        </div>
                      )}

                      <div className="flex items-center justify-between gap-2 border-t border-border pt-4">
                        <span className="text-xs text-muted-foreground">
                          {pricingDirty
                            ? t('有未保存的定价修改', 'Unsaved pricing changes')
                            : t('当前定价与服务端一致', 'Pricing synced with server')}
                        </span>
                        <Button
                          type="submit"
                          disabled={savingPricing || pricingForbidden}
                          data-testid="save-product-pricing-btn"
                        >
                          {savingPricing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          {t('保存定价规格', 'Save Pricing Spec')}
                        </Button>
                      </div>
                    </form>
                  )}
                </TabsContent>

                {/* TAB 3: IMAGES, R2 VIDEO & EXTENDED ATTRIBUTES */}
                <TabsContent value="media" className="mt-0 space-y-6">
                  {/* Product Images & Thumbnail */}
                  <div className="rounded-lg border border-border bg-white p-4 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-foreground">
                          {t('商品图片与主图', 'Product Images & Thumbnail')}
                        </h3>
                        <p className="text-xs text-muted-foreground">
                          {t('支持直传图片文件或添加图片 URL，并指定列表主图。', 'Upload images directly or add by URL and set thumbnail.')}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          ref={imageFileInputRef}
                          type="file"
                          accept="image/jpeg,image/png,image/webp,image/gif"
                          className="sr-only"
                          onChange={e => void handleUploadImageFile(e)}
                          data-testid="product-image-file-input"
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={uploadingImage}
                          onClick={() => imageFileInputRef.current?.click()}
                        >
                          {uploadingImage ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <ImagePlus className="h-3.5 w-3.5" />
                          )}
                          {t('上传图片', 'Upload Image')}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={savingMedia}
                          onClick={() => void handleSaveMedia()}
                          data-testid="save-product-media-btn"
                        >
                          {savingMedia && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                          {t('保存图片', 'Save Media')}
                        </Button>
                      </div>
                    </div>

                    <div className="flex gap-2">
                      <Input
                        value={newImageUrl}
                        onChange={e => setNewImageUrl(e.target.value)}
                        placeholder="https://img.3654u.top/..."
                        data-testid="product-image-url-input"
                      />
                      <Button type="button" variant="outline" size="sm" onClick={handleAddImageUrl}>
                        <Plus className="h-3.5 w-3.5" />
                        {t('添加', 'Add')}
                      </Button>
                    </div>

                    {images.length === 0 ? (
                      <div className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                        {t('暂无商品图片', 'No images yet')}
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        {images.map((img, idx) => {
                          const isThumb = thumbnail === img.url
                          return (
                            <div
                              key={`${img.url}-${idx}`}
                              className="group relative rounded-lg border border-border bg-zinc-50 overflow-hidden"
                            >
                              <img
                                src={img.url}
                                alt=""
                                className="h-24 w-full object-cover"
                              />
                              <div className="flex items-center justify-between gap-1 p-1.5 bg-white border-t border-border">
                                <button
                                  type="button"
                                  onClick={() => setThumbnail(img.url)}
                                  className={
                                    isThumb
                                      ? 'inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 cursor-pointer'
                                      : 'inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer'
                                  }
                                >
                                  <Star className="h-3 w-3" />
                                  {isThumb ? t('主图', 'Cover') : t('设为主图', 'Set Cover')}
                                </button>
                                <button
                                  type="button"
                                  aria-label={t('移除图片', 'Remove image')}
                                  onClick={() => {
                                    setImages(prev => prev.filter((_, i) => i !== idx))
                                    if (isThumb) setThumbnail('')
                                  }}
                                  className="text-muted-foreground hover:text-red-600 cursor-pointer"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>

                  {/* R2 Video & Extended Attributes Form */}
                  <form
                    onSubmit={e => void handleSaveAttributes(e)}
                    className="rounded-lg border border-border bg-white p-4 space-y-5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-foreground">
                          {t('R2 商品视频与扩展属性', 'R2 Product Video & Extended Attributes')}
                        </h3>
                        <p className="text-xs text-muted-foreground">
                          {t(
                            '对接真实 store-management/product-attributes 与 r2-video-upload，保存时安全浅合并 metadata.legacy，绝不抹除其他键。',
                            'Synced with store-management/product-attributes & r2-video-upload using safe shallow merge.'
                          )}
                        </p>
                      </div>
                      {attrsDirty && (
                        <Badge variant="warning">{t('有未保存修改', 'Unsaved')}</Badge>
                      )}
                    </div>

                    {attrsError && (
                      <Alert variant="destructive">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertDescription>{attrsError}</AlertDescription>
                      </Alert>
                    )}

                    {attrsLoading ? (
                      <div className="space-y-3">
                        <Skeleton className="h-10 w-full" />
                        <Skeleton className="h-20 w-full" />
                      </div>
                    ) : (
                      <>
                        {/* R2 Video Uploader */}
                        <div className="rounded-lg border border-border bg-zinc-50 p-3.5 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <Film className="h-4 w-4 text-zinc-700" />
                              <Label htmlFor="attr-video-url">
                                {t('Cloudflare R2 视频 (metadata.legacy.video)', 'R2 Video URL')}
                              </Label>
                            </div>
                            <div className="flex items-center gap-2">
                              <input
                                ref={videoFileInputRef}
                                type="file"
                                accept="video/mp4,video/quicktime,.mp4,.m4v,.mov"
                                className="sr-only"
                                onChange={e => void handleUploadR2Video(e)}
                                data-testid="r2-video-file-input"
                              />
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={Boolean(videoUploadStatus)}
                                onClick={() => videoFileInputRef.current?.click()}
                                data-testid="r2-video-upload-btn"
                              >
                                {videoUploadStatus ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Upload className="h-3.5 w-3.5" />
                                )}
                                {t('直传 R2 视频 (MP4/MOV)', 'Upload R2 Video')}
                              </Button>
                              {attrs.video && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => updateAttrField('video', '')}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                  {t('清除', 'Clear')}
                                </Button>
                              )}
                            </div>
                          </div>

                          <Input
                            id="attr-video-url"
                            data-testid="r2-video-url-input"
                            className="font-mono text-xs bg-white"
                            value={attrs.video}
                            onChange={e => updateAttrField('video', e.target.value)}
                            placeholder="https://img.3654u.top/video-....mp4"
                          />

                          {videoUploadStatus && (
                            <p className="text-xs text-zinc-700" role="status" data-testid="r2-video-status">
                              {videoUploadStatus}
                            </p>
                          )}
                          {videoUploadError && (
                            <p className="text-xs text-red-600" role="alert">
                              {videoUploadError}
                            </p>
                          )}

                          {attrs.video && (
                            <div className="flex items-center gap-3 rounded-md border border-border bg-white p-2">
                              <video
                                src={attrs.video}
                                controls
                                preload="metadata"
                                className="h-20 w-36 rounded bg-zinc-900 object-cover shrink-0"
                              />
                              <span className="text-xs font-mono text-muted-foreground break-all">
                                {attrs.video}
                              </span>
                            </div>
                          )}
                        </div>

                        {/* Text Attributes */}
                        <div className="grid grid-cols-1 gap-4">
                          {PRODUCT_ATTRIBUTE_TEXT_KEYS.map(key => (
                            <div key={key} className="space-y-1.5">
                              <Label htmlFor={`attr-${key}`}>{textFieldLabel(key)}</Label>
                              {key === 'cd_no' ? (
                                <Input
                                  id={`attr-${key}`}
                                  data-testid={`attr-${key}-input`}
                                  className="max-w-sm font-mono text-xs"
                                  value={attrs[key]}
                                  onChange={e => updateAttrField(key, e.target.value)}
                                />
                              ) : (
                                <Textarea
                                  id={`attr-${key}`}
                                  data-testid={`attr-${key}-input`}
                                  rows={key === 'specifications' ? 4 : 2}
                                  value={attrs[key]}
                                  onChange={e => updateAttrField(key, e.target.value)}
                                />
                              )}
                            </div>
                          ))}
                        </div>

                        {/* Selling Switches & Sort */}
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          {PRODUCT_ATTRIBUTE_FLAG_KEYS.map(key => (
                            <div
                              key={key}
                              className="flex items-center justify-between gap-2 rounded-lg border border-border bg-zinc-50/70 px-3 py-2.5"
                            >
                              <Label htmlFor={`attr-${key}`} className="text-xs cursor-pointer">
                                {flagFieldLabel(key)}
                              </Label>
                              <Switch
                                id={`attr-${key}`}
                                data-testid={`attr-${key}-switch`}
                                checked={Boolean(attrs[key])}
                                onCheckedChange={val => updateAttrField(key, val)}
                              />
                            </div>
                          ))}

                          <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-zinc-50/70 px-3 py-2">
                            <Label htmlFor="attr-sort" className="text-xs">
                              {t('前台排序权重 (sort)', 'Sort Order')}
                            </Label>
                            <Input
                              id="attr-sort"
                              data-testid="attr-sort-input"
                              type="number"
                              className="h-8 w-24 text-xs tabular-nums bg-white"
                              value={attrs.sort}
                              onChange={e => updateAttrField('sort', Number(e.target.value) || 0)}
                            />
                          </div>
                        </div>

                        <div className="flex items-center justify-end border-t border-border pt-3">
                          <Button
                            type="submit"
                            disabled={savingAttrs || Boolean(videoUploadStatus)}
                            data-testid="save-product-attrs-btn"
                          >
                            {savingAttrs && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            {t('保存扩展属性与视频', 'Save Attributes & Video')}
                          </Button>
                        </div>
                      </>
                    )}
                  </form>
                </TabsContent>
              </Tabs>
            )}
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  )
}
