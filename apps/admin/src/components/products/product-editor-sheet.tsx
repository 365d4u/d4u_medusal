'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Check,
  Film,
  ImagePlus,
  Info,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Star,
  Store,
  Tag,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import {
  adminApi,
  AdminApiError,
  formatAdminVideoUploadProgress,
  mapAdminMediaUploadError,
  type AdminMediaUploadStage,
} from '@/lib/api-client'
import type {
  AdminProductCategory,
  AdminProductImage,
  AdminProductSummary,
  AdminProductTag,
  AdminProductVariant,
  CustomProductPricingMode,
  CustomProductPricingSpec,
  ProductAttributesRecord,
  ProductPricingSpecSource,
} from '@/lib/admin-types'
import {
  formatDateTime,
  parseMajorToCents,
  translateProductStatus,
} from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import {
  areProductVideoUrlsDuplicate,
  videoSlotPatch,
  buildProductAttributesSavePayload,
  buildProductPricingFormState,
  buildVariantPriceUpdatePayload,
  formatVariantPriceSummary,
  generateSlugHandle,
  isSelfServeDepositEligible,
  MAX_ESTIMATED_PRICE_NOTE_LENGTH,
  normalizeProductAttributes,
  PRODUCT_ATTRIBUTE_FLAG_KEYS,
  PRODUCT_ATTRIBUTE_TEXT_KEYS,
  projectCategoryTree,
  resolveEditableVariantBaseUsdPrice,
  resolveSavedProductAttributesFromResponse,
  updateProductPricingDeposit,
  updateProductPricingMode,
  updateProductPricingSelfServe,
  validateProductPricingForm,
  validateVideoFileForBrowserPreprocess,
  type ProductPricingFormState,
  type ProductVideoBaseline,
} from '@/lib/phase2-domains'
import {
  formatProductPublishStatusError,
  getProductPublishToggleTarget,
  updateProductPublishStatus,
  type ProductPublishStatus,
  type ProductPublishStatusResult,
} from '@/lib/phase3-api'
import {
  buildCreateProductInitialVariants,
  mergePartialProductPreservingRelations,
  productImagesWithSizes,
  removeProductImage,
  buildProductImageUpdate,
  buildNativeMediaPayload,
  phase4CatalogApi,
  resolveProductBoundDisabledSalesChannels,
  resolveSalesChannelMode,
  resolveSalesChannelSubmitPayload,
  validateProductDetailIntegrity,
  type AdminSalesChannel,
  type Phase4ProductDetail,
} from '@/lib/phase4-catalog-api'
import { VariantInventoryPanel } from '@/components/products/variant-inventory-panel'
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
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'

type ProductStatusValue = 'draft' | 'proposed' | 'published' | 'rejected'
const KNOWN_PRODUCT_STATUSES: ReadonlySet<string> = new Set([
  'draft',
  'proposed',
  'published',
  'rejected',
])

type SectionLoadState = {
  status: 'idle' | 'loading' | 'loaded' | 'error'
  loadedProductId: string | null
  errorMessage?: string
  forbidden?: boolean
}

// P1-6: Module-level per-productId in-flight write registries (mirrors custom-product-pricing.tsx).
// Ensures closing & reopening the same productId awaits the in-flight write before fetching baseline,
// and lock release is completely decoupled from component mount or reqSeq!
const inFlightBasicSaves = new Map<string, Promise<AdminProductSummary>>()
const inFlightPricingSaves = new Map<
  string,
  Promise<{ product_id: string; spec: CustomProductPricingSpec }>
>()
const inFlightAttrSaves = new Map<string, Promise<unknown>>()
const inFlightMediaSaves = new Map<string, Promise<AdminProductSummary>>()
const inFlightPublishStatusSaves = new Map<string, Promise<ProductPublishStatusResult>>()
// P1-6: Track in-flight variant price saves across sheet close/reopen by `${productId}:${variantId}`
const inFlightVariantSaves = new Map<string, Promise<AdminProductSummary | undefined>>()

function getInFlightVariantSavesForProduct(
  productId: string
): Array<{ variantId: string; promise: Promise<AdminProductSummary | undefined> }> {
  const prefix = `${productId}:`
  const out: Array<{ variantId: string; promise: Promise<AdminProductSummary | undefined> }> = []
  for (const [key, promise] of inFlightVariantSaves.entries()) {
    if (key.startsWith(prefix)) {
      out.push({ variantId: key.slice(prefix.length), promise })
    }
  }
  return out
}

interface ProductEditorSheetProps {
  sheetInstanceId: number
  productId: string | null // null => create mode
  open: boolean
  onOpenChange: (open: boolean) => void
  categories: AdminProductCategory[]
  categoriesStatus: 'loading' | 'loaded' | 'error'
  categoriesError: string | null
  onRetryCategories: () => void
  tags: AdminProductTag[]
  tagsCount: number | null
  tagsStatus: 'loading' | 'loaded' | 'error'
  tagsError: string | null
  loadingMoreTags: boolean
  loadMoreTagsError: string | null
  onRetryTags: () => void
  onLoadMoreTags: () => void
  onSearchTags: (q: string) => void
  salesChannels: AdminSalesChannel[]
  salesChannelsStatus: 'loading' | 'loaded' | 'error'
  salesChannelsError: string | null
  defaultSalesChannelId: string | null
  defaultLocationId: string | null
  defaultCreateSalesChannelIds: string[]
  onRetrySalesChannels: () => void
  onOpenTagManager: () => void
  lastDeletedTagId: string | null
  onProductSaved: (
    product: AdminProductSummary,
    created: boolean,
    sheetInstanceId: number
  ) => void
  onPricingSaved: (productId: string, spec: CustomProductPricingSpec) => void
  onPublishStatusChanged?: (productId: string, status: ProductPublishStatus) => void
}

type VideoSlotKey = 'catalog_cover_video' | 'video'

function normalizeStatus(raw: string | null | undefined): ProductStatusValue {
  if (raw && KNOWN_PRODUCT_STATUSES.has(raw)) {
    return raw as ProductStatusValue
  }
  return 'draft'
}

function extractVariantUsdInputMap(variants: AdminProductVariant[] | undefined): Record<string, string> {
  const next: Record<string, string> = {}
  for (const v of variants || []) {
    const res = resolveEditableVariantBaseUsdPrice(v)
    if (res.kind === 'found' && Number.isFinite(res.price.amount)) {
      next[v.id] = String(res.price.amount)
    } else {
      next[v.id] = ''
    }
  }
  return next
}

export function ProductEditorSheet({
  sheetInstanceId,
  productId,
  open,
  onOpenChange,
  categories,
  categoriesStatus,
  categoriesError,
  onRetryCategories,
  tags,
  tagsCount,
  tagsStatus,
  tagsError,
  loadingMoreTags,
  loadMoreTagsError,
  onRetryTags,
  onLoadMoreTags,
  onSearchTags,
  salesChannels,
  salesChannelsStatus,
  salesChannelsError,
  defaultSalesChannelId,
  defaultLocationId,
  defaultCreateSalesChannelIds,
  onRetrySalesChannels,
  onOpenTagManager,
  lastDeletedTagId,
  onProductSaved,
  onPricingSaved,
  onPublishStatusChanged,
}: ProductEditorSheetProps) {
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()

  const canWriteNative = permissions.canWriteNativeProducts
  const canPublishProducts = permissions.canPublishProducts
  const canWritePricing = permissions.canWriteProductPricingSpec
  const canWriteAttrs = permissions.canWriteProductAttributesAndVideo

  const [activeId, setActiveId] = React.useState<string | null>(productId)
  const [drawerTab, setDrawerTab] = React.useState<'basic' | 'variants' | 'pricing' | 'media'>('basic')

  const reqSeqRef = React.useRef(0)
  const abortRef = React.useRef<AbortController | null>(null)
  const uploadAbortRefs = React.useRef<Record<VideoSlotKey, AbortController | null>>({
    catalog_cover_video: null,
    video: null,
  })
  const uploadingVideoSlotsRef = React.useRef<Record<VideoSlotKey, boolean>>({
    catalog_cover_video: false,
    video: false,
  })
  const imageUploadAbortRef = React.useRef<AbortController | null>(null)
  const uploadingImageRef = React.useRef(false)
  const savingMediaRef = React.useRef(false)
  const savingAttrsRef = React.useRef(false)
  const mediaDraftVersionRef = React.useRef(0)
  const attrsVideoBaselineRef = React.useRef<ProductVideoBaseline>({
    catalog_cover_video: '',
    video: '',
  })
  const mountedRef = React.useRef(true)

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Section 0: Product Detail load state
  const [productLoadState, setProductLoadState] = React.useState<SectionLoadState>(
    productId
      ? { status: 'loading', loadedProductId: null }
      : { status: 'loaded', loadedProductId: null }
  )
  const [product, setProduct] = React.useState<Phase4ProductDetail | null>(null)

  // Section 1: Basic Info & Taxonomy + Sales Channels + Create Options (P1-1, P1-2, Phase 4B)
  const [title, setTitle] = React.useState('')
  const [subtitle, setSubtitle] = React.useState('')
  const [handle, setHandle] = React.useState('')
  const [handleTouched, setHandleTouched] = React.useState(false)
  const [initialStatus, setInitialStatus] = React.useState<ProductStatusValue>('draft')
  const [status, setStatus] = React.useState<ProductStatusValue>('draft')
  const [description, setDescription] = React.useState('')
  const [selectedCategoryIds, setSelectedCategoryIds] = React.useState<string[]>([])
  const [selectedTagIds, setSelectedTagIds] = React.useState<string[]>([])
  const [selectedSalesChannelIds, setSelectedSalesChannelIds] = React.useState<string[]>([])
  // P0-5: Only send categories/tags/sales_channels in basic update when explicitly edited by operator
  const [categoriesDirty, setCategoriesDirty] = React.useState(false)
  const [tagsDirty, setTagsDirty] = React.useState(false)
  const [salesChannelsDirty, setSalesChannelsDirty] = React.useState(false)
  const [tagSearchInput, setTagSearchInput] = React.useState('')
  // P1-1: Medusa 2.23.2 create-products workflow requires non-empty options
  const [createOptionTitle, setCreateOptionTitle] = React.useState('Style')
  const [createOptionValues, setCreateOptionValues] = React.useState('Default')
  const [createInitialSku, setCreateInitialSku] = React.useState('')
  const [createInitialUsd, setCreateInitialUsd] = React.useState('')
  const [savingBasic, setSavingBasic] = React.useState(false)
  const [togglingPublish, setTogglingPublish] = React.useState(false)
  const [publishStatusError, setPublishStatusError] = React.useState<string | null>(null)
  const togglingPublishRef = React.useRef(false)

  // Section 2: Pricing Spec load state (P0-3 hard lock) + Variant prices (P0-1)
  const [pricingLoadState, setPricingLoadState] = React.useState<SectionLoadState>({
    status: 'idle',
    loadedProductId: null,
  })
  const [pricingSource, setPricingSource] = React.useState<ProductPricingSpecSource>('default_standard')
  const [pricingUpdatedAt, setPricingUpdatedAt] = React.useState<string | null>(null)
  const [pricingForm, setPricingForm] = React.useState<ProductPricingFormState | null>(null)
  const [pricingDirty, setPricingDirty] = React.useState(false)
  const [savingPricing, setSavingPricing] = React.useState(false)
  const [pricingSaveError, setPricingSaveError] = React.useState<string | null>(null)
  const [variantPriceInputs, setVariantPriceInputs] = React.useState<Record<string, string>>({})
  const [savingVariantIds, setSavingVariantIds] = React.useState<Set<string>>(new Set())

  // Section 3: Images (P0-2 preserve id+url), Product Videos & Extended Attributes (P0-3 hard lock)
  const [thumbnail, setThumbnail] = React.useState('')
  const [images, setImages] = React.useState<AdminProductImage[]>([])
  const [newImageUrl, setNewImageUrl] = React.useState('')
  const [uploadingImage, setUploadingImage] = React.useState(false)
  const [savingMedia, setSavingMedia] = React.useState(false)
  const imageFileInputRef = React.useRef<HTMLInputElement | null>(null)

  const [attrsLoadState, setAttrsLoadState] = React.useState<SectionLoadState>({
    status: 'idle',
    loadedProductId: null,
  })
  const [attrs, setAttrs] = React.useState<ProductAttributesRecord | null>(null)
  const [attrsDirty, setAttrsDirty] = React.useState(false)
  const [savingAttrs, setSavingAttrs] = React.useState(false)

  const [videoUploadStatusBySlot, setVideoUploadStatusBySlot] = React.useState<
    Record<VideoSlotKey, string | null>
  >({
    catalog_cover_video: null,
    video: null,
  })
  const [videoUploadErrorBySlot, setVideoUploadErrorBySlot] = React.useState<
    Record<VideoSlotKey, string | null>
  >({
    catalog_cover_video: null,
    video: null,
  })
  const [videoConflictMessage, setVideoConflictMessage] = React.useState<string | null>(null)
  const coverVideoFileInputRef = React.useRef<HTMLInputElement | null>(null)
  const detailVideoFileInputRef = React.useRef<HTMLInputElement | null>(null)
  const anyVideoUploading = Boolean(
    videoUploadStatusBySlot.catalog_cover_video || videoUploadStatusBySlot.video
  )
  const isDuplicateVideoUrl = React.useMemo(
    () => Boolean(attrs && areProductVideoUrlsDuplicate(attrs.catalog_cover_video, attrs.video)),
    [attrs]
  )

  const categoryTree = React.useMemo(() => projectCategoryTree(categories), [categories])

  const applyProductRecord = React.useCallback((p: Phase4ProductDetail) => {
    const resolvedStatus = normalizeStatus(p.status)
    setProduct(p)
    setTitle(p.title || '')
    setSubtitle(p.subtitle || '')
    setHandle(p.handle || '')
    setHandleTouched(true)
    setInitialStatus(resolvedStatus)
    setStatus(resolvedStatus)
    setDescription(p.description || '')
    setSelectedCategoryIds((p.categories || []).map(c => c.id))
    setSelectedTagIds((p.tags || []).map(tg => tg.id))
    setSelectedSalesChannelIds((p.sales_channels || []).map(sc => sc.id))
    setCategoriesDirty(false)
    setTagsDirty(false)
    setSalesChannelsDirty(false)
    setThumbnail(p.thumbnail || '')
    // P0-2: Preserve existing image IDs!
    setImages(productImagesWithSizes(p))
    // P0-1: Only initialize USD inputs for variants with an unambiguous plain base USD price
    setVariantPriceInputs(extractVariantUsdInputMap(p.variants))
  }, [])

  const loadPricingSection = React.useCallback(async (targetId: string, signal?: AbortSignal) => {
    const seq = reqSeqRef.current
    setPricingLoadState({ status: 'loading', loadedProductId: null })
    setPricingSaveError(null)

    // P1-6: If this productId has an in-flight pricing save, await it before reading server baseline!
    const pendingSave = inFlightPricingSaves.get(targetId)
    if (pendingSave) {
      setSavingPricing(true)
      try {
        await pendingSave
      } catch {
        // Proceed to fetch fresh baseline after failed in-flight write
      } finally {
        if (mountedRef.current && seq === reqSeqRef.current) {
          setSavingPricing(inFlightPricingSaves.has(targetId))
        }
      }
    }

    if (signal?.aborted || seq !== reqSeqRef.current) return

    try {
      const s = await adminApi.getProductPricingSpec(targetId, signal)
      if (signal?.aborted || seq !== reqSeqRef.current) return
      setPricingSource(s.source)
      setPricingUpdatedAt(s.spec?.updated_at ?? null)
      setPricingForm(buildProductPricingFormState(s.spec ?? s.resolved_pricing))
      setPricingDirty(false)
      setPricingLoadState({ status: 'loaded', loadedProductId: targetId })
    } catch (err) {
      if (signal?.aborted || seq !== reqSeqRef.current) return
      const isForbidden = err instanceof AdminApiError && err.status === 403
      setPricingForm(null)
      setPricingLoadState({
        status: 'error',
        loadedProductId: null,
        forbidden: isForbidden,
        errorMessage: err instanceof Error ? err.message : 'Failed to load pricing spec',
      })
    }
  }, [])

  const loadAttrsSection = React.useCallback(async (targetId: string, signal?: AbortSignal) => {
    const seq = reqSeqRef.current
    setAttrsLoadState({ status: 'loading', loadedProductId: null })

    // P1-6: Await any in-flight attribute save for this productId before fetching baseline
    const pendingSave = inFlightAttrSaves.get(targetId)
    if (pendingSave) {
      setSavingAttrs(true)
      try {
        await pendingSave
      } catch {
        // Proceed to fetch fresh baseline
      } finally {
        if (mountedRef.current && seq === reqSeqRef.current) {
          setSavingAttrs(inFlightAttrSaves.has(targetId))
        }
      }
    }

    if (signal?.aborted || seq !== reqSeqRef.current) return

    try {
      const res = await adminApi.getProductAttributes(targetId, signal)
      if (signal?.aborted || seq !== reqSeqRef.current) return
      const normalized = normalizeProductAttributes(res.attributes)
      attrsVideoBaselineRef.current = {
        catalog_cover_video: normalized.catalog_cover_video,
        video: normalized.video,
      }
      setAttrs(normalized)
      setAttrsDirty(false)
      setVideoConflictMessage(null)
      setAttrsLoadState({ status: 'loaded', loadedProductId: targetId })
    } catch (err) {
      if (signal?.aborted || seq !== reqSeqRef.current) return
      setAttrs(null)
      setAttrsLoadState({
        status: 'error',
        loadedProductId: null,
        errorMessage: err instanceof Error ? err.message : 'Failed to load extended attributes',
      })
    }
  }, [])

  const loadProductDetail = React.useCallback(
    async (targetId: string, signal?: AbortSignal) => {
      const seq = reqSeqRef.current
      setProductLoadState({ status: 'loading', loadedProductId: null })

      const pendingBasic = inFlightBasicSaves.get(targetId)
      const pendingMedia = inFlightMediaSaves.get(targetId)
      const pendingPublish = inFlightPublishStatusSaves.get(targetId)
      const pendingVariants = getInFlightVariantSavesForProduct(targetId)
      if (pendingBasic || pendingMedia || pendingPublish || pendingVariants.length > 0) {
        if (pendingBasic) setSavingBasic(true)
        if (pendingMedia) setSavingMedia(true)
        if (pendingPublish) setTogglingPublish(true)
        if (pendingVariants.length > 0) {
          setSavingVariantIds(new Set(pendingVariants.map(v => v.variantId)))
        }
        await Promise.allSettled([
          pendingBasic,
          pendingMedia,
          pendingPublish,
          ...pendingVariants.map(v => v.promise),
        ])
        if (mountedRef.current && seq === reqSeqRef.current) {
          setSavingBasic(inFlightBasicSaves.has(targetId))
          setSavingMedia(inFlightMediaSaves.has(targetId))
          setTogglingPublish(inFlightPublishStatusSaves.has(targetId))
          setSavingVariantIds(
            new Set(getInFlightVariantSavesForProduct(targetId).map(v => v.variantId))
          )
        }
      }

      if (signal?.aborted || seq !== reqSeqRef.current) return

      try {
        const p = await phase4CatalogApi.getProductDetail(targetId, signal)
        if (signal?.aborted || seq !== reqSeqRef.current) return
        applyProductRecord(p)
        setProductLoadState({ status: 'loaded', loadedProductId: targetId })
      } catch (err) {
        if (signal?.aborted || seq !== reqSeqRef.current) return
        setProductLoadState({
          status: 'error',
          loadedProductId: null,
          errorMessage: err instanceof Error ? err.message : 'Failed to load product detail',
        })
      }
    },
    [applyProductRecord]
  )

  const refreshProductOptionsAndVariantsOnly = React.useCallback(async (targetId: string) => {
    const seq = reqSeqRef.current
    try {
      const fresh = await phase4CatalogApi.getProductDetail(targetId)
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setProduct(prev =>
        mergePartialProductPreservingRelations(prev, fresh, 'variants_and_options_only')
      )
      setVariantPriceInputs(extractVariantUsdInputMap(fresh.variants))
    } catch {
      // Preserve unsaved basic-tab draft; VariantInventoryPanel handles its own error UI
    }
  }, [])

  const loadAll = React.useCallback(
    async (targetId: string) => {
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      reqSeqRef.current += 1

      await Promise.all([
        loadProductDetail(targetId, controller.signal),
        loadPricingSection(targetId, controller.signal),
        loadAttrsSection(targetId, controller.signal),
      ])
    },
    [loadProductDetail, loadPricingSection, loadAttrsSection]
  )

  React.useEffect(() => {
    setActiveId(productId)
    setThumbnail('')
    setImages([])
    setNewImageUrl('')
    setUploadingImage(false)
    setAttrs(null)
    attrsVideoBaselineRef.current = { catalog_cover_video: '', video: '' }
    setAttrsDirty(false)
    setVideoUploadStatusBySlot({ catalog_cover_video: null, video: null })
    setVideoUploadErrorBySlot({ catalog_cover_video: null, video: null })
    setVideoConflictMessage(null)
    setPublishStatusError(null)
    togglingPublishRef.current = false
    setTogglingPublish(productId ? inFlightPublishStatusSaves.has(productId) : false)
    if (!open) return
    if (productId) {
      void loadAll(productId)
    } else {
      abortRef.current?.abort()
      reqSeqRef.current += 1
      setProductLoadState({ status: 'loaded', loadedProductId: null })
      setProduct(null)
      setTitle('')
      setSubtitle('')
      setHandle('')
      setHandleTouched(false)
      setInitialStatus('draft')
      setStatus('draft')
      setDescription('')
      setSelectedCategoryIds([])
      setSelectedTagIds([])
      setSelectedSalesChannelIds(defaultCreateSalesChannelIds)
      setCategoriesDirty(false)
      setTagsDirty(false)
      setSalesChannelsDirty(false)
      setCreateOptionTitle('Style')
      setCreateOptionValues('Default')
      setCreateInitialSku('')
      setCreateInitialUsd('')
      setPricingLoadState({ status: 'idle', loadedProductId: null })
      setPricingForm(null)
      setPricingSource('default_standard')
      setPricingUpdatedAt(null)
      setPricingDirty(false)
      setAttrsLoadState({ status: 'idle', loadedProductId: null })
      setDrawerTab('basic')
    }
    return () => {
      abortRef.current?.abort()
      uploadAbortRefs.current.catalog_cover_video?.abort()
      uploadAbortRefs.current.video?.abort()
      imageUploadAbortRef.current?.abort()
      uploadingImageRef.current = false
      uploadingVideoSlotsRef.current.catalog_cover_video = false
      uploadingVideoSlotsRef.current.video = false
    }
  }, [productId, open, loadAll])

  const pricingValidation = React.useMemo(
    () => (pricingForm ? validateProductPricingForm(pricingForm, locale) : null),
    [pricingForm, locale]
  )
  const selfServeEligible = React.useMemo(
    () => (pricingForm ? isSelfServeDepositEligible(pricingForm) : false),
    [pricingForm]
  )
  const selfServeChecked = selfServeEligible && Boolean(pricingForm?.self_serve_deposit_enabled)
  const selfServeDisabled = savingPricing || !canWritePricing || !selfServeEligible

  const isProductIntegrityValid = React.useMemo(() => {
    if (!activeId) return true
    return Boolean(product && validateProductDetailIntegrity(product, activeId).ok)
  }, [activeId, product])

  const isProductLoaded =
    !activeId ||
    (productLoadState.status === 'loaded' &&
      productLoadState.loadedProductId === activeId &&
      isProductIntegrityValid)
  const isPricingLoaded =
    Boolean(activeId) &&
    pricingLoadState.status === 'loaded' &&
    pricingLoadState.loadedProductId === activeId &&
    pricingForm !== null
  const isAttrsLoaded =
    Boolean(activeId) &&
    attrsLoadState.status === 'loaded' &&
    attrsLoadState.loadedProductId === activeId &&
    attrs !== null

  const salesChannelMode = React.useMemo(
    () => resolveSalesChannelMode(salesChannels),
    [salesChannels]
  )
  const selectableSalesChannels = salesChannelMode.selectableChannels
  const selectableSalesChannelIdSet = React.useMemo(
    () => new Set(selectableSalesChannels.map(sc => sc.id)),
    [selectableSalesChannels]
  )
  const selectedEnabledSalesChannelIds = React.useMemo(
    () => selectedSalesChannelIds.filter(id => selectableSalesChannelIdSet.has(id)),
    [selectedSalesChannelIds, selectableSalesChannelIdSet]
  )
  const productBoundDisabledSalesChannels = React.useMemo(
    () =>
      salesChannelsStatus === 'loaded'
        ? resolveProductBoundDisabledSalesChannels(
            product?.sales_channels,
            selectableSalesChannels
          )
        : [],
    [salesChannelsStatus, product?.sales_channels, selectableSalesChannels]
  )
  const activeBoundDisabledSalesChannels = React.useMemo(
    () =>
      productBoundDisabledSalesChannels.filter(sc =>
        selectedSalesChannelIds.includes(sc.id)
      ),
    [productBoundDisabledSalesChannels, selectedSalesChannelIds]
  )
  const productWasUnassignedInSingleMode = Boolean(
    activeId &&
      product &&
      salesChannelsStatus === 'loaded' &&
      salesChannelMode.kind === 'single_locked' &&
      !product.sales_channels?.some(sc => sc.id === salesChannelMode.soleChannel.id) &&
      productBoundDisabledSalesChannels.length === 0
  )

  React.useEffect(() => {
    if (!open || salesChannelsStatus !== 'loaded') return
    if (salesChannelMode.kind === 'single_locked') {
      const soleId = salesChannelMode.soleChannel.id
      setSelectedSalesChannelIds(prev =>
        prev.length === 1 && prev[0] === soleId ? prev : [soleId]
      )
      return
    }
    if (activeId || salesChannelsDirty) return
    if (defaultCreateSalesChannelIds.length > 0 && selectedSalesChannelIds.length === 0) {
      setSelectedSalesChannelIds(defaultCreateSalesChannelIds)
    }
  }, [
    open,
    activeId,
    salesChannelsDirty,
    salesChannelsStatus,
    salesChannelMode,
    defaultCreateSalesChannelIds,
    selectedSalesChannelIds.length,
  ])

  const canAssignChannels = canWriteNative && (!activeId || canPublishProducts)
  const basicBlockedByChannelsLoading = canAssignChannels && salesChannelsStatus === 'loading'
  // P1-C: Strictly keep Create locked until sales channels resolve (retry only; no bypass!)
  const createBlockedByChannelsError = !activeId && salesChannelsStatus === 'error'
  const blockedByZeroSalesChannels =
    canAssignChannels && salesChannelsStatus === 'loaded' && salesChannelMode.kind === 'empty'
  const salesChannelSubmitCheck = React.useMemo(() => {
    if (salesChannelsStatus !== 'loaded') return null
    return resolveSalesChannelSubmitPayload({
      mode: activeId ? 'edit' : 'create',
      salesChannels: selectableSalesChannels,
      selectedSalesChannelIds,
      dirty: salesChannelsDirty,
      hasExplicitProductChannels: Boolean(activeId && Array.isArray(product?.sales_channels)),
    })
  }, [
    salesChannelsStatus,
    activeId,
    selectableSalesChannels,
    selectedSalesChannelIds,
    salesChannelsDirty,
    product?.sales_channels,
  ])
  const blockedByEmptyMultiChannelSelection = Boolean(
    canAssignChannels && salesChannelsStatus === 'loaded' &&
      salesChannelMode.kind === 'multi_select' &&
      salesChannelSubmitCheck &&
      !salesChannelSubmitCheck.ok &&
      salesChannelSubmitCheck.reason === 'empty_selection'
  )

  React.useEffect(() => {
    if (!lastDeletedTagId) return
    setSelectedTagIds(prev =>
      prev.includes(lastDeletedTagId) ? prev.filter(id => id !== lastDeletedTagId) : prev
    )
  }, [lastDeletedTagId])

  const createVariantsPreview = React.useMemo(
    () =>
      buildCreateProductInitialVariants({
        optionTitle: createOptionTitle,
        rawValues: createOptionValues,
        skuPrefix: createInitialSku,
        initialUsdAmount: null,
      }),
    [createOptionTitle, createOptionValues, createInitialSku]
  )

  const handleToggleCategory = (catId: string, checked: boolean) => {
    setCategoriesDirty(true)
    setSelectedCategoryIds(prev => {
      if (checked) return prev.includes(catId) ? prev : [...prev, catId]
      return prev.filter(id => id !== catId)
    })
  }

  const handleToggleTag = (tagId: string) => {
    setTagsDirty(true)
    setSelectedTagIds(prev =>
      prev.includes(tagId) ? prev.filter(id => id !== tagId) : [...prev, tagId]
    )
  }

  const handleToggleSalesChannel = (channelId: string, checked: boolean) => {
    if (salesChannelMode.kind !== 'multi_select') return
    if (!selectableSalesChannelIdSet.has(channelId)) return
    setSalesChannelsDirty(true)
    setSelectedSalesChannelIds(prev => {
      if (checked) return prev.includes(channelId) ? prev : [...prev, channelId]
      return prev.filter(id => id !== channelId)
    })
  }

  const handleRemoveDisabledSalesChannel = (channelId: string) => {
    if (salesChannelMode.kind !== 'multi_select') return
    setSalesChannelsDirty(true)
    setSelectedSalesChannelIds(prev => prev.filter(id => id !== channelId))
  }

  const handleSaveBasic = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canWriteNative || savingBasic) return
    if (activeId && !isProductLoaded) return

    const cleanTitle = title.trim()
    if (!cleanTitle) {
      toast.error(t('请输入商品标题', 'Product title is required'))
      return
    }
    const cleanHandle = (handle.trim() || generateSlugHandle(cleanTitle)).trim()
    if (!cleanHandle) {
      toast.error(t('请输入合法的商品标识（字母/数字/连字符）', 'A valid product handle is required'))
      return
    }

    const seq = reqSeqRef.current

    if (basicBlockedByChannelsLoading) {
      toast.error(
        t(
          '正在加载可用销售渠道，请稍候后再保存商品',
          'Still loading available sales channels; please wait before saving.'
        )
      )
      return
    }

    const channelSubmitResolution =
      salesChannelsStatus === 'loaded'
        ? resolveSalesChannelSubmitPayload({
            mode: activeId ? 'edit' : 'create',
            salesChannels: selectableSalesChannels,
            selectedSalesChannelIds,
            dirty: salesChannelsDirty,
            hasExplicitProductChannels: Boolean(activeId && Array.isArray(product?.sales_channels)),
          })
        : null

    if (canAssignChannels && channelSubmitResolution && !channelSubmitResolution.ok) {
      toast.error(
        channelSubmitResolution.reason === 'no_enabled_channels'
          ? t(
              '当前站点暂无可用销售渠道，已暂停保存以防商品无法在前台展示，请重试或联系管理员',
              'No active sales channels are available. Saving is paused; retry or contact an administrator.'
            )
          : t(
              '请至少勾选 1 个启用中的销售渠道后再保存',
              'Select at least 1 active sales channel before saving.'
            )
      )
      return
    }

    if (!activeId) {
      // P1-4: Never submit create while sales channels failed unconfirmed!
      if (createBlockedByChannelsError || !channelSubmitResolution || !channelSubmitResolution.ok) {
        toast.error(
          t(
            '销售渠道尚未加载成功，请先点击「重试」后再创建商品',
            'Sales channels could not be loaded. Retry before creating.'
          )
        )
        return
      }

      // P1-1 + Phase 4B: Validate non-empty options & build 1-to-N initial variants from comma-separated values
      let initialUsdAmount: number | null = null
      if (createInitialUsd.trim()) {
        const parsedCents = parseMajorToCents(createInitialUsd.trim(), { allowZero: false })
        if (parsedCents === null) {
          toast.error(
            t('初始标价格式不合法，请输入正确美元金额（例如 249 或 1,280.00）', 'Invalid initial USD price')
          )
          return
        }
        initialUsdAmount = Number((parsedCents / 100).toFixed(2))
      }

      const builtVariants = buildCreateProductInitialVariants({
        optionTitle: createOptionTitle,
        rawValues: createOptionValues,
        skuPrefix: createInitialSku,
        initialUsdAmount,
      })

      if (!builtVariants.optionTitle || builtVariants.values.length === 0) {
        toast.error(
          t(
            '新建商品必须提供至少一个规格选项名称与选项值（例如 Style / Default）',
            'New products require at least one option title and value (e.g. Style / Default).'
          )
        )
        return
      }

      const payload: Record<string, unknown> = {
        title: cleanTitle,
        subtitle: subtitle.trim() || null,
        handle: cleanHandle,
        status: permissions.isSuperAdmin ? status : 'draft',
        description: description.trim() || null,
        categories: selectedCategoryIds.map(id => ({ id })),
        tags: selectedTagIds.map(id => ({ id })),
        sales_channels: channelSubmitResolution.salesChannelIds.map(id => ({ id })),
        options: [{ title: builtVariants.optionTitle, values: builtVariants.values }],
        variants: builtVariants.variants,
        ...(images.length || thumbnail ? buildNativeMediaPayload({}, thumbnail, images) : {}),
      }

      setSavingBasic(true)
      try {
        const created = await adminApi.createProduct(payload)
        onProductSaved(created, true, sheetInstanceId)
        if (!mountedRef.current || seq !== reqSeqRef.current) return
        setActiveId(created.id)
        applyProductRecord(created as Phase4ProductDetail)
        setProductLoadState({ status: 'loaded', loadedProductId: created.id })
        toast.success(t(`已创建商品「${created.title}」`, `Created product "${created.title}"`))
        void loadAll(created.id)
      } catch (err) {
        if (mountedRef.current) {
          toast.error(err instanceof Error ? err.message : t('创建商品失败', 'Failed to create product'))
        }
      } finally {
        if (mountedRef.current) setSavingBasic(false)
      }
      return
    }

    // Update existing product (P1-2: preserve 4-state status; P0-5: omit untouched categories/tags;
    // single-channel mode always enforces the sole active channel!)
    const targetId = activeId
    if (inFlightBasicSaves.has(targetId)) return

    const includeSalesChannels = Boolean(
      canPublishProducts && channelSubmitResolution?.ok && channelSubmitResolution.includeInPayload
    )
    const nextSalesChannelIds =
      channelSubmitResolution?.ok ? channelSubmitResolution.salesChannelIds : selectedSalesChannelIds

    const payload: Record<string, unknown> = {
      title: cleanTitle,
      subtitle: subtitle.trim() || null,
      handle: cleanHandle,
      ...(permissions.isSuperAdmin && status !== initialStatus ? { status } : {}),
      description: description.trim() || null,
      ...(categoriesDirty ? { categories: selectedCategoryIds.map(id => ({ id })) } : {}),
      ...(tagsDirty ? { tags: selectedTagIds.map(id => ({ id })) } : {}),
      ...(includeSalesChannels
        ? { sales_channels: nextSalesChannelIds.map(id => ({ id })) }
        : {}),
    }

    const savePromise = phase4CatalogApi.updateProduct(targetId, payload).finally(() => {
      if (inFlightBasicSaves.get(targetId) === savePromise) {
        inFlightBasicSaves.delete(targetId)
      }
    })
    inFlightBasicSaves.set(targetId, savePromise)
    setSavingBasic(true)

    // P1-3: Defense-in-depth fallback if upstream omits relations on update response;
    // never revert edited categories/tags/sales_channels back to stale pre-save values!
    const submittedOverrides = {
      ...(categoriesDirty
        ? {
            categories: selectedCategoryIds.map(id => {
              const found = categories.find(c => c.id === id)
              return found
                ? { id: found.id, name: found.name, handle: found.handle }
                : { id, name: id }
            }),
          }
        : {}),
      ...(tagsDirty
        ? {
            tags: selectedTagIds.map(id => {
              const found =
                tags.find(tg => tg.id === id) || (product?.tags || []).find(tg => tg.id === id)
              return found ? { id: found.id, value: found.value } : { id, value: id }
            }),
          }
        : {}),
      ...(includeSalesChannels
        ? {
            sales_channels: nextSalesChannelIds.map(id => {
              const found =
                selectableSalesChannels.find(sc => sc.id === id) ||
                (product?.sales_channels || []).find(sc => sc.id === id)
              return found ? { id: found.id, name: found.name } : { id, name: id }
            }),
          }
        : {}),
    }

    try {
      const updated = await savePromise
      const merged =
        mergePartialProductPreservingRelations(
          product,
          updated as Partial<Phase4ProductDetail>,
          'full_preserving_undefined',
          submittedOverrides
        ) || (updated as Phase4ProductDetail)
      onProductSaved(merged, false, sheetInstanceId)
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      applyProductRecord(merged)
      toast.success(t('商品基础信息已保存', 'Product details saved'))
    } catch (err) {
      if (mountedRef.current) {
        toast.error(err instanceof Error ? err.message : t('保存商品信息失败', 'Failed to save product'))
      }
    } finally {
      if (mountedRef.current) {
        setSavingBasic(inFlightBasicSaves.has(targetId))
      }
    }
  }

  const handlePricingModeChange = (mode: CustomProductPricingMode) => {
    if (!isPricingLoaded || !pricingForm || !canWritePricing || savingPricing) return
    if (pricingForm.pricing_mode === mode) return
    setPricingForm(prev => (prev ? updateProductPricingMode(prev, mode) : prev))
    setPricingDirty(true)
    setPricingSaveError(null)
  }

  const handleSavePricing = async (e: React.FormEvent) => {
    e.preventDefault()
    // P0-3 HARD LOCK: Never submit unless pricing GET succeeded for the exact current activeId!
    if (!activeId || !isPricingLoaded || !pricingForm || !pricingValidation) return
    if (!canWritePricing || savingPricing || inFlightPricingSaves.has(activeId)) return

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
    const savePromise = adminApi
      .updateProductPricingSpec(targetId, pricingValidation.payload)
      .then(updated => ({
        product_id: targetId,
        spec: { ...updated.spec, product_id: targetId } as CustomProductPricingSpec,
      }))
      .finally(() => {
        if (inFlightPricingSaves.get(targetId) === savePromise) {
          inFlightPricingSaves.delete(targetId)
        }
      })

    inFlightPricingSaves.set(targetId, savePromise)
    setSavingPricing(true)

    try {
      const result = await savePromise
      onPricingSaved(targetId, result.spec)
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      setPricingSource('spec')
      setPricingUpdatedAt(result.spec.updated_at ?? new Date().toISOString())
      setPricingForm(buildProductPricingFormState(result.spec))
      setPricingDirty(false)
      setPricingSaveError(null)
      toast.success(t('定制报价规则已保存', 'Pricing specification saved'))
    } catch (err) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      const msg = err instanceof Error ? err.message : t('保存定制报价失败', 'Failed to save pricing')
      setPricingSaveError(msg)
      toast.error(msg)
    } finally {
      if (mountedRef.current) {
        setSavingPricing(inFlightPricingSaves.has(targetId))
      }
    }
  }

  // P0-1 + P0-5 + P1-6: Lossless variant USD update + partial variants merge (preserving categories/tags/images)
  // + cross-instance in-flight lock so close/reopen awaits the write before loading baseline!
  const handleSaveVariantPrice = async (variant: AdminProductVariant) => {
    if (!activeId || !canWriteNative || !isProductLoaded) return
    const targetId = activeId
    const lockKey = `${targetId}:${variant.id}`
    if (savingVariantIds.has(variant.id) || inFlightVariantSaves.has(lockKey)) return

    const resolution = resolveEditableVariantBaseUsdPrice(variant)
    if (resolution.kind !== 'found') {
      toast.error(
        t(
          '无法唯一识别该变体的无规则基础 USD 价格，已阻止覆盖以保护其他币种与规则价。',
          'Cannot uniquely identify a plain base USD price on this variant; update blocked to protect other prices.'
        )
      )
      return
    }

    const raw = (variantPriceInputs[variant.id] || '').trim()
    const cents = parseMajorToCents(raw, { allowZero: false })
    if (cents === null) {
      toast.error(
        t('请输入合法的正数美元金额（例如 299 或 1,280.50）', 'Enter a valid positive USD amount')
      )
      return
    }

    const majorAmount = Number((cents / 100).toFixed(2))
    const built = buildVariantPriceUpdatePayload(variant, majorAmount)
    if (!built.ok) {
      toast.error(t('变体价格结构无法安全合并，已取消提交', 'Variant prices cannot be safely updated'))
      return
    }

    const seq = reqSeqRef.current
    const savePromise = adminApi
      .updateProductVariant(targetId, variant.id, { prices: built.prices })
      .then(res => res.product)
      .finally(() => {
        if (inFlightVariantSaves.get(lockKey) === savePromise) {
          inFlightVariantSaves.delete(lockKey)
        }
      })

    inFlightVariantSaves.set(lockKey, savePromise)
    setSavingVariantIds(prev => new Set(prev).add(variant.id))

    try {
      const returnedProduct = await savePromise
      if (returnedProduct?.variants) {
        const nextVariants = returnedProduct.variants
        const mergedProduct =
          mergePartialProductPreservingRelations(
            product,
            { variants: nextVariants },
            'variants_and_options_only'
          ) || returnedProduct
        onProductSaved(mergedProduct, false, sheetInstanceId)
        if (mountedRef.current && seq === reqSeqRef.current) {
          // P0-5: Merge ONLY `variants` so Medusa's default projection (which omits `categories`/`sales_channels`)
          // NEVER wipes existing `categories`, `tags`, `sales_channels`, or `images`!
          setProduct(prev =>
            mergePartialProductPreservingRelations(
              prev,
              { variants: nextVariants },
              'variants_and_options_only'
            )
          )
          setVariantPriceInputs(extractVariantUsdInputMap(nextVariants))
        }
      }
      if (mountedRef.current && seq === reqSeqRef.current) {
        toast.success(
          t(
            '变体基础美元价已更新（其余价格与规则均已完整保留）',
            'Variant base USD price updated (all other prices & rules preserved)'
          )
        )
      }
    } catch (err) {
      if (mountedRef.current) {
        toast.error(
          err instanceof Error ? err.message : t('更新变体价格失败', 'Failed to update variant price')
        )
      }
    } finally {
      if (mountedRef.current) {
        setSavingVariantIds(prev => {
          const next = new Set(prev)
          if (!inFlightVariantSaves.has(lockKey)) {
            next.delete(variant.id)
          }
          return next
        })
      }
    }
  }

  const handleAddImageUrl = () => {
    if (!canWriteNative || uploadingImageRef.current || savingMediaRef.current) return
    const clean = newImageUrl.trim()
    if (!clean || !/^https?:\/\//i.test(clean)) {
      toast.error(t('请输入以 http:// 或 https:// 开头的图片 URL', 'Enter a valid http(s) image URL'))
      return
    }
    mediaDraftVersionRef.current += 1
    setImages(prev => (prev.some(i => i.url === clean) ? prev : [...prev, { url: clean }]))
    if (!thumbnail) setThumbnail(clean)
    setNewImageUrl('')
  }

  const handleUploadImageFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0]
    e.currentTarget.value = ''
    if (
      !file ||
      !canWriteNative ||
      uploadingImageRef.current ||
      savingMediaRef.current ||
      (activeId && inFlightMediaSaves.has(activeId))
    ) {
      return
    }
    imageUploadAbortRef.current?.abort()
    const controller = new AbortController()
    imageUploadAbortRef.current = controller
    const seq = reqSeqRef.current
    uploadingImageRef.current = true
    setUploadingImage(true)
    try {
      const image = await adminApi.uploadAdminImage(file, controller.signal)
      const { url } = image
      if (!mountedRef.current || controller.signal.aborted || seq !== reqSeqRef.current) return
      // New image omits id; existing images retain their id
      mediaDraftVersionRef.current += 1
      setImages(prev => prev.some(i => i.url === url)
        ? prev.map(i => i.url === url ? { ...i, ...image } : i)
        : [...prev, image])
      setThumbnail(prev => prev || url)
      toast.success(t('图片已上传，请点击「保存图片」生效', 'Image uploaded — click Save Media to persist'))
    } catch (err) {
      if (controller.signal.aborted || seq !== reqSeqRef.current) return
      if (mountedRef.current) {
        toast.error(
          mapAdminMediaUploadError(err, {
            mediaKind: 'image',
            stage: 'upload',
            locale,
          })
        )
      }
    } finally {
      if (imageUploadAbortRef.current === controller) {
        uploadingImageRef.current = false
        if (mountedRef.current) setUploadingImage(false)
      }
    }
  }

  // P0-2 + P1-3: Preserve `{ id, url }` for all existing images and enforce bidirectional mutex with image upload!
  const handleSaveMedia = async () => {
    if (
      !activeId ||
      !canWriteNative ||
      !isProductLoaded ||
      savingMedia ||
      savingMediaRef.current ||
      uploadingImage ||
      uploadingImageRef.current
    ) {
      return
    }
    const targetId = activeId
    if (inFlightMediaSaves.has(targetId)) return

    const seq = reqSeqRef.current
    const capturedDraftVersion = mediaDraftVersionRef.current
    const savePromise = (async () => {
      await inFlightAttrSaves.get(targetId)
      const latest = await phase4CatalogApi.getProductDetail(targetId)
      if (latest.metadata === undefined) {
        throw new Error(t('商品信息不完整，请刷新后重试', 'Product information is incomplete. Refresh and try again.'))
      }
      const payload = buildProductImageUpdate(latest, thumbnail, images)
      return phase4CatalogApi.updateProduct(targetId, payload)
    })().finally(() => {
      if (inFlightMediaSaves.get(targetId) === savePromise) {
        inFlightMediaSaves.delete(targetId)
      }
    })
    inFlightMediaSaves.set(targetId, savePromise)
    savingMediaRef.current = true
    setSavingMedia(true)

    try {
      const updated = await savePromise
      const merged =
        mergePartialProductPreservingRelations(
          product,
          updated as Partial<Phase4ProductDetail>,
          'full_preserving_undefined'
        ) || (updated as Phase4ProductDetail)
      onProductSaved(merged, false, sheetInstanceId)
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      if (mediaDraftVersionRef.current === capturedDraftVersion) {
        applyProductRecord(merged)
      }
      toast.success(t('商品图片与主图已保存', 'Product images saved'))
    } catch (err) {
      if (mountedRef.current) {
        toast.error(err instanceof Error ? err.message : t('保存图片失败', 'Failed to save images'))
      }
    } finally {
      const stillInFlight = inFlightMediaSaves.has(targetId)
      savingMediaRef.current = stillInFlight
      if (mountedRef.current) {
        setSavingMedia(stillInFlight)
      }
    }
  }

  const handleCancelProductVideoUpload = (slot: VideoSlotKey) => {
    const controller = uploadAbortRefs.current[slot]
    if (!controller) return
    controller.abort()
    uploadAbortRefs.current[slot] = null
    uploadingVideoSlotsRef.current[slot] = false
    setVideoUploadStatusBySlot(prev => ({ ...prev, [slot]: null }))
    setVideoUploadErrorBySlot(prev => ({ ...prev, [slot]: null }))
  }

  const handleUploadProductVideo = async (
    slot: VideoSlotKey,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.currentTarget.files?.[0]
    e.currentTarget.value = ''
    if (
      !file ||
      !canWriteAttrs ||
      !isAttrsLoaded ||
      uploadingVideoSlotsRef.current[slot] ||
      savingAttrsRef.current ||
      (activeId && inFlightAttrSaves.has(activeId))
    ) {
      return
    }

    const fileErr = validateVideoFileForBrowserPreprocess(file, locale)
    if (fileErr) {
      setVideoUploadErrorBySlot(prev => ({ ...prev, [slot]: fileErr }))
      toast.error(fileErr)
      return
    }

    uploadAbortRefs.current[slot]?.abort()
    const controller = new AbortController()
    uploadAbortRefs.current[slot] = controller
    const seq = reqSeqRef.current

    const initialMediaVersion = mediaDraftVersionRef.current
    const shouldDeriveCover =
      slot === 'video' && !attrs?.catalog_cover_video?.trim()
    const shouldDerivePoster =
      slot === 'video' &&
      Boolean(
        canWriteNative &&
          isProductLoaded &&
          !thumbnail.trim() &&
          !uploadingImageRef.current &&
          !savingMediaRef.current
      )

    uploadingVideoSlotsRef.current[slot] = true
    setVideoUploadErrorBySlot(prev => ({ ...prev, [slot]: null }))
    setVideoUploadStatusBySlot(prev => ({
      ...prev,
      [slot]: formatAdminVideoUploadProgress(
        { stage: 'optimizing_primary', percent: 0 },
        locale
      ),
    }))

    let stage: AdminMediaUploadStage = 'preprocess'
    try {
      const uploaded = await adminApi.uploadAdminVideo(file, {
        slot,
        deriveCoverVideo: shouldDeriveCover,
        derivePosterImage: shouldDerivePoster,
        signal: controller.signal,
        onProgress: event => {
          if (controller.signal.aborted || seq !== reqSeqRef.current || !mountedRef.current) {
            return
          }
          if (
            event.stage === 'uploading_primary' ||
            event.stage === 'uploading_cover' ||
            event.stage === 'uploading_poster'
          ) {
            stage = 'upload'
          } else if (event.stage === 'finalizing') {
            stage = 'complete'
          } else {
            stage = 'preprocess'
          }
          setVideoUploadStatusBySlot(prev => ({
            ...prev,
            [slot]: formatAdminVideoUploadProgress(event, locale),
          }))
        },
      })
      if (controller.signal.aborted || seq !== reqSeqRef.current || !mountedRef.current) return

      const autoFilledCover = Boolean(
        slot === 'video' && uploaded.coverVideoUrl && !attrs?.catalog_cover_video?.trim()
      )
      setAttrs(prev => {
        if (!prev) return prev
        const next: ProductAttributesRecord = { ...prev, ...videoSlotPatch(slot, uploaded.url, uploaded) }
        if (
          slot === 'video' &&
          uploaded.coverVideoUrl &&
          !prev.catalog_cover_video.trim()
        ) {
          Object.assign(next, videoSlotPatch('catalog_cover_video', uploaded.coverVideoUrl, uploaded.coverVideo))
        }
        return next
      })
      setAttrsDirty(true)

      let autoFilledPoster = false
      if (slot === 'video' && uploaded.posterImage && canWriteNative) {
        const poster = uploaded.posterImage
        const posterUrl = poster.url
        if (!thumbnail.trim() && initialMediaVersion === mediaDraftVersionRef.current &&
            !uploadingImageRef.current && !savingMediaRef.current) {
          mediaDraftVersionRef.current += 1
          setImages(prev => (prev.some(i => i.url === posterUrl) ? prev : [...prev, poster]))
          setThumbnail(prev => prev || posterUrl)
          autoFilledPoster = true
        }
      }

      setVideoUploadStatusBySlot(prev => ({ ...prev, [slot]: null }))
      if (slot === 'catalog_cover_video') {
        toast.success(
          t('封面视频已优化上传，请点击「保存视频」生效', 'Cover video optimized and uploaded — click Save Videos to apply.')
        )
      } else if (autoFilledCover && autoFilledPoster) {
        toast.success(
          t(
            '详情视频已优化上传，已自动生成动态封面与首帧封面图，请分别点击保存生效',
            'Detail video uploaded with auto-generated cover clip and poster image — save Videos and Media to apply.'
          )
        )
      } else if (autoFilledCover) {
        toast.success(
          t(
            '详情视频已优化上传，已自动生成动态封面，请点击「保存视频」生效',
            'Detail video uploaded with auto-generated cover clip — click Save Videos to apply.'
          )
        )
      } else if (autoFilledPoster) {
        toast.success(
          t(
            '详情视频已优化上传，已自动生成首帧封面图，请分别点击保存生效',
            'Detail video uploaded with auto-generated poster image — save Videos and Media to apply.'
          )
        )
      } else {
        toast.success(
          t('详情展示视频已优化上传，请点击「保存视频」生效', 'Detail video optimized and uploaded — click Save Videos to apply.')
        )
      }
    } catch (err) {
      if (controller.signal.aborted || seq !== reqSeqRef.current) return
      const msg = mapAdminMediaUploadError(err, {
        mediaKind: 'video',
        stage,
        locale,
      })
      if (mountedRef.current) {
        setVideoUploadErrorBySlot(prev => ({ ...prev, [slot]: msg }))
        setVideoUploadStatusBySlot(prev => ({ ...prev, [slot]: null }))
        toast.error(msg)
      }
    } finally {
      if (uploadAbortRefs.current[slot] === controller) {
        uploadAbortRefs.current[slot] = null
        uploadingVideoSlotsRef.current[slot] = false
      }
    }
  }

  const updateVideoField = (slot: VideoSlotKey, value: string) => {
    if (!isAttrsLoaded || !canWriteAttrs) return
    setVideoUploadErrorBySlot(prev => (prev[slot] ? { ...prev, [slot]: null } : prev))
    setVideoConflictMessage(null)
    setAttrs(prev => (prev ? { ...prev, ...videoSlotPatch(slot, value) } : prev))
    setAttrsDirty(true)
  }

  const updateAttrField = <K extends keyof ProductAttributesRecord>(
    key: K,
    value: ProductAttributesRecord[K]
  ) => {
    if (!isAttrsLoaded || !canWriteAttrs) return
    setAttrs(prev => {
      if (!prev) return prev
      if (key === 'full_payment_only') {
        const flag = Boolean(value)
        return { ...prev, full_payment_only: flag, semi_full_payment_only: flag }
      }
      return { ...prev, [key]: value }
    })
    setAttrsDirty(true)
  }

  const persistAttributes = async (source: 'videos' | 'attributes') => {
    // P0-3 HARD LOCK + P1-3 mutex: Never submit attributes unless GET succeeded and no video upload is active!
    if (!activeId || !isAttrsLoaded || !attrs) return
    if (
      !canWriteAttrs ||
      savingAttrs ||
      savingAttrsRef.current ||
      anyVideoUploading ||
      uploadingVideoSlotsRef.current.catalog_cover_video ||
      uploadingVideoSlotsRef.current.video ||
      inFlightAttrSaves.has(activeId) ||
      inFlightMediaSaves.has(activeId)
    ) {
      return
    }

    if (areProductVideoUrlsDuplicate(attrs.catalog_cover_video, attrs.video)) {
      toast.error(
        t(
          '首页/目录封面视频不能与商品详情展示视频使用同一地址，请更换其中一个视频链接',
          'Home & catalog cover video cannot use the same URL as the product detail showcase video.'
        )
      )
      return
    }

    const seq = reqSeqRef.current
    const targetId = activeId
    const previousBaseline = { ...attrsVideoBaselineRef.current }
    const payload = buildProductAttributesSavePayload(attrs, previousBaseline)

    const savePromise = adminApi
      .updateProductAttributes(targetId, payload)
      .then(res =>
        resolveSavedProductAttributesFromResponse(attrs, previousBaseline, res.product)
      )
      .finally(() => {
        if (inFlightAttrSaves.get(targetId) === savePromise) {
          inFlightAttrSaves.delete(targetId)
        }
      })

    inFlightAttrSaves.set(targetId, savePromise)
    savingAttrsRef.current = true
    setSavingAttrs(true)
    setVideoConflictMessage(null)

    try {
      const resolved = await savePromise
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      attrsVideoBaselineRef.current = resolved.baseline
      setAttrs(resolved.attrs)
      setAttrsDirty(false)
      setVideoConflictMessage(null)
      toast.success(
        source === 'videos'
          ? t('商品视频已保存', 'Product videos saved')
          : t('扩展属性与商品视频已保存', 'Extended attributes & videos saved')
      )
    } catch (err) {
      if (!mountedRef.current || seq !== reqSeqRef.current) return
      if (err instanceof AdminApiError && err.status === 409) {
        const conflictMsg = t(
          '该商品的视频配置刚被其他页面更新，您的当前编辑已保留。请点击「刷新最新配置」确认最新内容后再重新保存。',
          'This product’s video configuration was updated by another session. Your current draft has been kept — refresh to load the latest version before saving again.'
        )
        setVideoConflictMessage(conflictMsg)
        toast.error(conflictMsg)
      } else {
        toast.error(
          err instanceof Error
            ? err.message
            : source === 'videos'
              ? t('保存商品视频失败', 'Failed to save videos')
              : t('保存扩展属性失败', 'Failed to save attributes')
        )
      }
    } finally {
      const stillInFlight = inFlightAttrSaves.has(targetId)
      savingAttrsRef.current = stillInFlight
      if (mountedRef.current) {
        setSavingAttrs(stillInFlight)
      }
    }
  }

  const handleSaveAttributes = async (e: React.FormEvent) => {
    e.preventDefault()
    await persistAttributes('attributes')
  }

  const publishToggleTarget = React.useMemo(
    () =>
      activeId && isProductLoaded ? getProductPublishToggleTarget(product?.status) : null,
    [activeId, isProductLoaded, product?.status]
  )

  const handleTogglePublishStatus = async () => {
    if (!canPublishProducts || !activeId || !publishToggleTarget) return
    if (togglingPublishRef.current || inFlightPublishStatusSaves.has(activeId)) return

    const targetId = activeId
    const nextStatus = publishToggleTarget
    const seq = reqSeqRef.current
    togglingPublishRef.current = true
    setTogglingPublish(true)
    setPublishStatusError(null)

    const promise = updateProductPublishStatus(targetId, nextStatus).finally(() => {
      if (inFlightPublishStatusSaves.get(targetId) === promise) {
        inFlightPublishStatusSaves.delete(targetId)
      }
    })
    inFlightPublishStatusSaves.set(targetId, promise)

    try {
      const res = await promise
      const updatedStatus = res.product.status
      onPublishStatusChanged?.(targetId, updatedStatus)
      if (mountedRef.current && seq === reqSeqRef.current) {
        setProduct(prev => (prev && prev.id === targetId ? { ...prev, status: updatedStatus } : prev))
        setStatus(updatedStatus)
        setInitialStatus(updatedStatus)
        setPublishStatusError(null)
        void loadProductDetail(targetId)
      }
      toast.success(
        updatedStatus === 'published'
          ? t('商品已上架', 'Product published')
          : t('商品已下架为草稿', 'Product moved to draft')
      )
    } catch (err) {
      const msg = formatProductPublishStatusError(err, locale)
      if (mountedRef.current && seq === reqSeqRef.current) {
        setPublishStatusError(msg)
      }
      toast.error(msg)
    } finally {
      togglingPublishRef.current = false
      if (mountedRef.current && seq === reqSeqRef.current) {
        setTogglingPublish(inFlightPublishStatusSaves.has(targetId))
      }
    }
  }

  // P2-3: Clean human-readable bilingual labels without raw internal keys
  const textFieldLabel = (key: (typeof PRODUCT_ATTRIBUTE_TEXT_KEYS)[number]): string => {
    switch (key) {
      case 'specifications':
        return t('材质与规格参数', 'Specifications')
      case 'short_description':
        return t('简短卖点说明', 'Short Description')
      case 'personal_summary':
        return t('定制工艺摘要', 'Personalization Summary')
      case 'checkout_summary':
        return t('结账页说明摘要', 'Checkout Summary')
      case 'cd_no':
        return t('定制版型编号', 'Design Code')
    }
  }

  const flagFieldLabel = (key: (typeof PRODUCT_ATTRIBUTE_FLAG_KEYS)[number]): string => {
    switch (key) {
      case 'is_semi':
        return t('半定制商品', 'Semi-Custom Product')
      case 'is_ready_to_ship':
        return t('现货速发', 'Ready to Ship')
      case 'semi_deposit':
        return t('半定制支持定金', 'Semi-Custom Deposit')
      case 'full_payment_only':
        return t('仅支持全款支付', 'Full Payment Only')
      case 'show_on_checkout':
        return t('结账页推荐展示', 'Show on Checkout')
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
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <SheetTitle data-testid="product-editor-title">
                {activeId
                  ? product?.title || t('编辑商品', 'Edit Product')
                  : t('新建商品', 'New Product')}
              </SheetTitle>
              {activeId && product?.status && (
                <Badge
                  variant={
                    product.status === 'published'
                      ? 'success'
                      : product.status === 'rejected'
                        ? 'destructive'
                        : product.status === 'proposed'
                          ? 'warning'
                          : 'muted'
                  }
                  data-testid="product-editor-status-badge"
                >
                  {translateProductStatus(product.status, locale)}
                </Badge>
              )}
              {activeId && (
                <Badge variant="outline" className="font-mono text-[11px]">
                  {activeId}
                </Badge>
              )}
            </div>

            {canPublishProducts && publishToggleTarget && (
              <Button
                type="button"
                size="sm"
                variant={publishToggleTarget === 'published' ? 'default' : 'outline'}
                disabled={togglingPublish}
                onClick={() => void handleTogglePublishStatus()}
                className={
                  publishToggleTarget === 'published'
                    ? 'shrink-0 border border-[#0B0B0B] bg-[#0B0B0B] text-[#FFFFFF] hover:bg-[#0B0B0B]/90 dark:border-zinc-100 dark:bg-zinc-100 dark:text-[#0B0B0B] dark:hover:bg-zinc-200'
                    : 'shrink-0 border border-[#E5E2DC] bg-[#FFFFFF] text-[#0B0B0B] hover:bg-[#F7F6F3] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:hover:bg-zinc-900'
                }
                data-testid="product-editor-publish-toggle-btn"
                data-target-status={publishToggleTarget}
              >
                {togglingPublish && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {publishToggleTarget === 'published'
                  ? togglingPublish
                    ? t('上架中...', 'Publishing...')
                    : t('上架', 'Publish')
                  : togglingPublish
                    ? t('下架中...', 'Unpublishing...')
                    : t('下架', 'Unpublish')}
              </Button>
            )}
          </div>
          {publishStatusError && (
            <div
              role="alert"
              data-testid="product-editor-publish-error"
              className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-[#FFFFFF] px-3 py-2 text-xs text-red-700 dark:border-red-900/60 dark:bg-zinc-950 dark:text-red-300"
            >
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{publishStatusError}</span>
              </div>
              <button
                type="button"
                aria-label={t('关闭提示', 'Dismiss')}
                onClick={() => setPublishStatusError(null)}
                className="shrink-0 rounded p-0.5 text-red-600 hover:bg-red-50 cursor-pointer dark:text-red-300 dark:hover:bg-red-950/40"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </SheetHeader>

        <div className="border-b border-border px-6 py-2.5 bg-muted/50 shrink-0">
          <Tabs
            value={drawerTab}
            onValueChange={v =>
              setDrawerTab(v as 'basic' | 'variants' | 'pricing' | 'media')
            }
          >
            <TabsList className="grid w-full grid-cols-4">
              <TabsTrigger value="basic" data-testid="product-sheet-tab-basic">
                {t('基础与渠道', 'Basic & Channels')}
              </TabsTrigger>
              <TabsTrigger
                value="variants"
                disabled={!activeId}
                data-testid="product-sheet-tab-variants"
              >
                {t('规格与库存', 'Variants & Stock')}
              </TabsTrigger>
              <TabsTrigger
                value="pricing"
                disabled={!activeId}
                data-testid="product-sheet-tab-pricing"
              >
                {t('定价与定制', 'Pricing & Quote')}
              </TabsTrigger>
              <TabsTrigger
                value="media"
                disabled={!activeId}
                data-testid="product-sheet-tab-media"
              >
                {t('媒体与属性', 'Media & Attrs')}
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        <ScrollArea className="flex-1">
          <div className="p-6">
            {productLoadState.status === 'loading' ? (
              <div className="space-y-4" data-testid="product-editor-loading">
                <Skeleton className="h-9 w-full" />
                <Skeleton className="h-9 w-2/3" />
                <Skeleton className="h-24 w-full" />
                <Skeleton className="h-32 w-full" />
              </div>
            ) : productLoadState.status === 'error' ? (
              <Alert variant="destructive" data-testid="product-editor-error">
                <AlertTriangle className="h-4 w-4" />
                <AlertTitle>{t('加载商品详情失败', 'Failed to load product')}</AlertTitle>
                <AlertDescription className="mt-2 flex flex-col gap-3">
                  <span>{productLoadState.errorMessage}</span>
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
                onValueChange={v =>
                  setDrawerTab(v as 'basic' | 'variants' | 'pricing' | 'media')
                }
              >
                {/* TAB 1: BASIC INFO & TAXONOMY */}
                <TabsContent value="basic" className="mt-0">
                  {!canWriteNative && (
                    <Alert variant="warning" className="mb-4" data-testid="product-basic-readonly-alert">
                      <Lock className="h-4 w-4" />
                      <AlertDescription>
                        {canPublishProducts
                          ? t(
                              '当前可操作商品上架或下架；编辑基础信息、分类与图片需商品管理权限，定制报价、扩展属性与视频仍可编辑。',
                              'You can publish or unpublish this product. Basic details, taxonomy & images are read-only; pricing spec, attributes & video remain editable.'
                            )
                          : t(
                              '编辑基础信息、分类与图片需商品管理权限；定制报价、扩展属性与视频仍可编辑。',
                              'Basic details, taxonomy & images are read-only; pricing spec, attributes & video remain editable.'
                            )}
                      </AlertDescription>
                    </Alert>
                  )}

                  <form onSubmit={e => void handleSaveBasic(e)} className="space-y-5">
                    <fieldset
                      disabled={!canWriteNative || savingBasic || !isProductLoaded}
                      className="space-y-5 border-0 p-0 m-0 min-w-0"
                    >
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
                          <Label htmlFor="prod-handle">{t('链接标识 *', 'URL Handle *')}</Label>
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

                        {/* P1-2: Complete 4-state status support */}
                        <div className="space-y-1.5">
                          <Label htmlFor="prod-status">{t('商品状态', 'Status')}</Label>
                          <Select
                            disabled={!permissions.isSuperAdmin || savingBasic || !isProductLoaded}
                            value={status}
                            onValueChange={v => setStatus(normalizeStatus(v))}
                          >
                            <SelectTrigger id="prod-status" data-testid="product-status-select">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="published">{t('已上架', 'Published')}</SelectItem>
                              <SelectItem value="draft">{t('草稿', 'Draft')}</SelectItem>
                              <SelectItem value="proposed">{t('待审核', 'Proposed')}</SelectItem>
                              <SelectItem value="rejected">{t('已驳回', 'Rejected')}</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>

                      {/* P1-1: Required options & initial variant for Medusa 2.23.2 create workflow */}
                      {!activeId && (
                        <div className="rounded-lg border border-border bg-muted/50 p-4 space-y-3" data-testid="product-create-options-box">
                          <div className="flex items-start gap-2">
                            <Info className="h-4 w-4 text-muted-foreground mt-0.5 shrink-0" />
                            <div className="text-xs text-muted-foreground space-y-1">
                              <div className="font-semibold text-foreground">
                                {t('初始规格选项与变体（新建必填）', 'Initial Options & Variant (Required)')}
                              </div>
                              <p>
                                {t(
                                  '标品上架还需配置变体价格与销售渠道。',
                                  'Retail items also need variant prices & sales channel.'
                                )}
                              </p>
                            </div>
                          </div>
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <div className="space-y-1.5">
                              <Label htmlFor="create-opt-title">{t('选项名称 *', 'Option Title *')}</Label>
                              <Input
                                id="create-opt-title"
                                data-testid="create-option-title-input"
                                value={createOptionTitle}
                                onChange={e => setCreateOptionTitle(e.target.value)}
                                placeholder="Style"
                                required
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label htmlFor="create-opt-vals">{t('选项值（逗号分隔，多值自动生成多变体）*', 'Option Values (comma-separated, creates 1 variant each) *')}</Label>
                              <Input
                                id="create-opt-vals"
                                data-testid="create-option-values-input"
                                value={createOptionValues}
                                onChange={e => setCreateOptionValues(e.target.value)}
                                placeholder="16 inch, 18 inch, 20 inch"
                                required
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label htmlFor="create-sku">{t('初始 SKU（多值时作前缀）', 'Initial SKU (prefix for multi-values)')}</Label>
                              <Input
                                id="create-sku"
                                data-testid="create-variant-sku-input"
                                className="font-mono text-xs"
                                value={createInitialSku}
                                onChange={e => setCreateInitialSku(e.target.value)}
                                placeholder="RING-14K-001"
                              />
                            </div>
                            <div className="space-y-1.5">
                              <Label htmlFor="create-usd">{t('初始美元标价（可选）', 'Initial USD Price (optional)')}</Label>
                              <Input
                                id="create-usd"
                                data-testid="create-variant-price-input"
                                inputMode="decimal"
                                className="tabular-nums"
                                value={createInitialUsd}
                                onChange={e => setCreateInitialUsd(e.target.value)}
                                placeholder="299.00"
                              />
                            </div>
                          </div>
                          {createVariantsPreview.variants.length > 0 && (
                            <div
                              className="flex flex-wrap items-center gap-1.5 pt-1 text-xs"
                              data-testid="create-variants-preview"
                            >
                              <span className="text-muted-foreground tabular-nums">
                                {t(
                                  `将生成 ${createVariantsPreview.variants.length} 个初始变体：`,
                                  `Generates ${createVariantsPreview.variants.length} initial variant(s):`
                                )}
                              </span>
                              {createVariantsPreview.variants.map(v => (
                                <Badge
                                  key={v.title}
                                  variant="secondary"
                                  className="text-[11px] font-normal"
                                >
                                  {v.title}
                                  {v.sku ? ` · ${v.sku}` : ''}
                                </Badge>
                              ))}
                            </div>
                          )}
                        </div>
                      )}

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

                      {/* Sales Channels (Single-channel read-only lock, multi-channel guarded select, 0-channel block) */}
                      <div className="space-y-2" data-testid="product-sales-channels-section">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-1.5">
                            <Store className="h-3.5 w-3.5 text-muted-foreground" />
                            <Label>{t('销售渠道', 'Sales Channels')}</Label>
                          </div>
                          {salesChannelsStatus === 'loaded' &&
                            salesChannelMode.kind === 'single_locked' && (
                              <span
                                className="text-xs text-muted-foreground"
                                data-testid="sales-channel-mode-label"
                              >
                                {t('默认锁定', 'Default Locked')}
                              </span>
                            )}
                          {salesChannelsStatus === 'loaded' &&
                            salesChannelMode.kind === 'multi_select' && (
                              <span className="text-xs text-muted-foreground tabular-nums">
                                {t(
                                  `已选 ${selectedEnabledSalesChannelIds.length} 个`,
                                  `${selectedEnabledSalesChannelIds.length} selected`
                                )}
                              </span>
                            )}
                        </div>

                        {!canAssignChannels ? (
                          <p className="text-xs text-muted-foreground">
                            {t('保存将保留现有渠道，调整渠道需商品上架/下架权限。', 'Saving preserves current channels. Changing them requires publication access.')}
                          </p>
                        ) : salesChannelsStatus === 'loading' ? (
                          <div className="space-y-2" data-testid="sales-channels-loading-hint">
                            <Skeleton className="h-14 w-full" />
                            <p className="text-xs text-muted-foreground">
                              {t(
                                '正在加载可用销售渠道，加载完成后即可保存商品...',
                                'Loading available sales channels before saving...'
                              )}
                            </p>
                          </div>
                        ) : salesChannelsStatus === 'error' ? (
                          <Alert variant="destructive" data-testid="editor-sales-channels-error">
                            <AlertTriangle className="h-4 w-4" />
                            <AlertDescription className="flex items-center justify-between gap-2">
                              <span>
                                {salesChannelsError ||
                                  t(
                                    '销售渠道加载失败，请重试后再操作',
                                    'Failed to load sales channels; please retry.'
                                  )}
                              </span>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={onRetrySalesChannels}
                                data-testid="editor-sales-channels-retry-btn"
                              >
                                <RefreshCw className="h-3 w-3" />
                                {t('重试', 'Retry')}
                              </Button>
                            </AlertDescription>
                          </Alert>
                        ) : salesChannelMode.kind === 'empty' ? (
                          <div className="space-y-2">
                            <Alert
                              variant="destructive"
                              data-testid="editor-sales-channels-empty-error"
                            >
                              <AlertTriangle className="h-4 w-4" />
                              <AlertTitle>
                                {t('暂无可用销售渠道', 'No Active Sales Channel Available')}
                              </AlertTitle>
                              <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2">
                                <span>
                                  {t(
                                    '当前站点未找到启用中的销售渠道，已暂停保存以防商品归属空渠道而无法在前台展示。请重试或联系管理员检查渠道配置。',
                                    'No active sales channels are available. Saving is paused so products are not left unlisted. Retry or contact an administrator.'
                                  )}
                                </span>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={onRetrySalesChannels}
                                  data-testid="editor-sales-channels-retry-btn"
                                >
                                  <RefreshCw className="h-3 w-3" />
                                  {t('重试', 'Retry')}
                                </Button>
                              </AlertDescription>
                            </Alert>
                            {productBoundDisabledSalesChannels.length > 0 && (
                              <div
                                className="rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] px-3.5 py-2.5 space-y-1.5"
                                data-testid="sales-channel-disabled-bound-notice"
                              >
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {productBoundDisabledSalesChannels.map(sc => (
                                    <span
                                      key={sc.id}
                                      data-testid={`sales-channel-disabled-item-${sc.id}`}
                                      className="inline-flex items-center gap-1.5 rounded-md border border-[#E5E2DC] bg-[#F7F6F3] px-2 py-0.5 text-xs text-muted-foreground"
                                    >
                                      <span>{sc.name}</span>
                                      <Badge variant="muted" className="text-[10px] px-1.5 py-0">
                                        {t('已停用', 'Disabled')}
                                      </Badge>
                                    </span>
                                  ))}
                                </div>
                                <p className="text-xs text-muted-foreground">
                                  {t(
                                    '该商品仅关联已停用渠道，待站点启用正式渠道后即可重新保存迁移。',
                                    'This product is linked only to disabled channel(s) and can be migrated once an active channel is available.'
                                  )}
                                </p>
                              </div>
                            )}
                          </div>
                        ) : salesChannelMode.kind === 'single_locked' ? (
                          <div className="space-y-2">
                            <div
                              className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3.5 py-3"
                              data-testid="sales-channel-single-locked"
                              data-channel-id={salesChannelMode.soleChannel.id}
                            >
                              <div className="flex flex-wrap items-center gap-2">
                                <Lock className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                <span
                                  className="text-sm font-medium text-foreground"
                                  data-testid="sales-channel-locked-name"
                                >
                                  {salesChannelMode.soleChannel.name}
                                </span>
                                <Badge
                                  variant="secondary"
                                  className="border border-[#E5E2DC] bg-[#FFFFFF] text-[10px] font-medium text-foreground px-1.5 py-0"
                                  data-testid={`sales-channel-default-badge-${salesChannelMode.soleChannel.id}`}
                                >
                                  {t('默认渠道', 'Default Channel')}
                                </Badge>
                              </div>
                              <p
                                className="mt-1 text-xs text-muted-foreground"
                                data-testid="sales-channel-locked-hint"
                              >
                                {t(
                                  '当前站点默认归属此渠道',
                                  'This storefront assigns all products to this channel by default.'
                                )}
                              </p>
                            </div>

                            {productWasUnassignedInSingleMode && (
                              <p
                                className="rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] px-3 py-2 text-xs text-muted-foreground"
                                data-testid="sales-channel-auto-assign-notice"
                              >
                                {t(
                                  '该商品此前未归属渠道，保存基础信息时将自动归属至当前默认渠道。',
                                  'This product had no assigned channel and will be linked to this default channel on save.'
                                )}
                              </p>
                            )}

                            {productBoundDisabledSalesChannels.length > 0 && (
                              <div
                                className="rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] px-3.5 py-2.5 space-y-1.5"
                                data-testid="sales-channel-disabled-bound-notice"
                              >
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {productBoundDisabledSalesChannels.map(sc => (
                                    <span
                                      key={sc.id}
                                      data-testid={`sales-channel-disabled-item-${sc.id}`}
                                      className="inline-flex items-center gap-1.5 rounded-md border border-[#E5E2DC] bg-[#F7F6F3] px-2 py-0.5 text-xs text-muted-foreground"
                                    >
                                      <span>{sc.name}</span>
                                      <Badge variant="muted" className="text-[10px] px-1.5 py-0">
                                        {t('已停用', 'Disabled')}
                                      </Badge>
                                    </span>
                                  ))}
                                </div>
                                <p className="text-xs text-muted-foreground">
                                  {t(
                                    '该商品曾绑定以上已停用渠道，保存基础信息后将自动迁移至当前默认渠道并移除停用绑定。',
                                    'This product was linked to the disabled channel(s) above. Saving basic info will migrate it to the default channel and remove disabled links.'
                                  )}
                                </p>
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="space-y-2" data-testid="sales-channel-multi-list">
                            <div className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-2 space-y-1">
                              {selectableSalesChannels.map(sc => {
                                const checked = selectedSalesChannelIds.includes(sc.id)
                                const isStoreDefault = Boolean(
                                  defaultSalesChannelId && sc.id === defaultSalesChannelId
                                )
                                return (
                                  <label
                                    key={sc.id}
                                    className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-[#FFFFFF] cursor-pointer"
                                  >
                                    <Checkbox
                                      checked={checked}
                                      disabled={!canAssignChannels}
                                      data-testid={`sales-channel-checkbox-${sc.id}`}
                                      onCheckedChange={val =>
                                        handleToggleSalesChannel(sc.id, val === true)
                                      }
                                    />
                                    <span className="truncate font-medium text-foreground">
                                      {sc.name}
                                    </span>
                                    {isStoreDefault && (
                                      <Badge
                                        variant="default"
                                        className="text-[10px] px-1.5 py-0"
                                        data-testid={`sales-channel-default-badge-${sc.id}`}
                                      >
                                        {t('默认渠道', 'Default Channel')}
                                      </Badge>
                                    )}
                                  </label>
                                )
                              })}
                            </div>

                            {activeBoundDisabledSalesChannels.length > 0 && (
                              <div
                                className="rounded-lg border border-[#E5E2DC] bg-[#FFFFFF] px-3 py-2.5 space-y-2"
                                data-testid="sales-channel-disabled-bound-notice"
                              >
                                <p className="text-xs text-muted-foreground">
                                  {t(
                                    '历史关联的已停用渠道（仅展示以便移除，不可新增勾选）',
                                    'Previously linked disabled channel(s) — read-only, remove to migrate'
                                  )}
                                </p>
                                <div className="space-y-1.5">
                                  {activeBoundDisabledSalesChannels.map(sc => (
                                    <div
                                      key={sc.id}
                                      data-testid={`sales-channel-disabled-item-${sc.id}`}
                                      className="flex items-center justify-between gap-2 rounded-md border border-[#E5E2DC] bg-[#F7F6F3] px-2.5 py-1.5 text-xs"
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <span className="truncate text-muted-foreground">
                                          {sc.name}
                                        </span>
                                        <Badge variant="muted" className="text-[10px] px-1.5 py-0">
                                          {t('已停用', 'Disabled')}
                                        </Badge>
                                      </div>
                                      {canAssignChannels && (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                          className="h-6 px-2 text-[11px] bg-[#FFFFFF]"
                                          data-testid={`remove-disabled-sales-channel-${sc.id}`}
                                          onClick={() => handleRemoveDisabledSalesChannel(sc.id)}
                                        >
                                          {t('移除', 'Remove')}
                                        </Button>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            {selectedEnabledSalesChannelIds.length === 0 && (
                              <p
                                className="text-xs text-amber-700"
                                data-testid="sales-channel-empty-warning"
                              >
                                {blockedByEmptyMultiChannelSelection
                                  ? t(
                                      '请至少勾选 1 个启用中的销售渠道后再保存，避免商品从前台下架。',
                                      'Select at least 1 active sales channel before saving so the product remains visible on the storefront.'
                                    )
                                  : t(
                                      '未归属任何启用中的销售渠道时，前台商店无法展示该商品。',
                                      'Storefront cannot display this product unless linked to an active sales channel.'
                                    )}
                              </p>
                            )}
                          </div>
                        )}
                      </div>

                      <Separator />

                      {/* Categories Multi-Select Tree (P2-1: distinguish error vs empty) */}
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <Label>{t('所属商品分类（多选）', 'Categories (Multi-select)')}</Label>
                          <span className="text-xs text-muted-foreground tabular-nums">
                            {t(`已选 ${selectedCategoryIds.length} 项`, `${selectedCategoryIds.length} selected`)}
                          </span>
                        </div>
                        {categoriesStatus === 'loading' ? (
                          <Skeleton className="h-20 w-full" />
                        ) : categoriesStatus === 'error' ? (
                          <Alert variant="destructive" data-testid="editor-categories-error">
                            <AlertTriangle className="h-4 w-4" />
                            <AlertDescription className="flex items-center justify-between gap-2">
                              <span>{categoriesError || t('分类列表加载失败', 'Failed to load categories')}</span>
                              <Button type="button" size="sm" variant="outline" onClick={onRetryCategories}>
                                <RefreshCw className="h-3 w-3" />
                                {t('重试', 'Retry')}
                              </Button>
                            </AlertDescription>
                          </Alert>
                        ) : categoryTree.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                            {t('暂无可用分类，可在「分类管理」中新建。', 'No categories available yet.')}
                          </div>
                        ) : (
                          <div className="max-h-48 overflow-y-auto rounded-lg border border-border bg-muted/40 p-2 space-y-1">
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
                                    disabled={!canWriteNative}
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

                      {/* Product Tags Multi-Select (P2-1 error vs empty + P2-2 server search & load more) */}
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Label>{t('商品标签', 'Product Tags')}</Label>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-7 px-2 text-xs"
                              onClick={onOpenTagManager}
                              data-testid="editor-manage-tags-btn"
                            >
                              <Tag className="h-3 w-3" />
                              {t('管理标签', 'Manage Tags')}
                            </Button>
                          </div>
                          <span className="text-xs text-muted-foreground tabular-nums" data-testid="product-tags-count">
                            {t(`已选 ${selectedTagIds.length} 个`, `${selectedTagIds.length} selected`)}
                            {tagsStatus === 'loaded' && tagsCount !== null
                              ? ` · ${t(`已加载 ${tags.length} / 共 ${tagsCount}`, `Loaded ${tags.length} of ${tagsCount}`)}`
                              : ''}
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          <Input
                            value={tagSearchInput}
                            onChange={e => setTagSearchInput(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') {
                                e.preventDefault()
                                onSearchTags(tagSearchInput)
                              }
                            }}
                            placeholder={t('按标签名服务端搜索...', 'Search tags on server...')}
                            className="h-8 text-xs"
                            data-testid="product-tags-search-input"
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => onSearchTags(tagSearchInput)}
                            data-testid="product-tags-search-btn"
                          >
                            {t('搜索', 'Search')}
                          </Button>
                        </div>

                        {tagsStatus === 'loading' ? (
                          <Skeleton className="h-10 w-full" />
                        ) : tagsStatus === 'error' ? (
                          <Alert variant="destructive" data-testid="editor-tags-error">
                            <AlertTriangle className="h-4 w-4" />
                            <AlertDescription className="flex items-center justify-between gap-2">
                              <span>{tagsError || t('标签列表加载失败', 'Failed to load tags')}</span>
                              <Button type="button" size="sm" variant="outline" onClick={onRetryTags}>
                                <RefreshCw className="h-3 w-3" />
                                {t('重试', 'Retry')}
                              </Button>
                            </AlertDescription>
                          </Alert>
                        ) : tags.length === 0 ? (
                          <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
                            {t('暂无匹配的商品标签。', 'No matching product tags found.')}
                          </div>
                        ) : (
                          <div className="space-y-2">
                            <div className="flex flex-wrap gap-2">
                              {tags.map(tag => {
                                const selected = selectedTagIds.includes(tag.id)
                                return (
                                  <button
                                    key={tag.id}
                                    type="button"
                                    disabled={!canWriteNative}
                                    onClick={() => handleToggleTag(tag.id)}
                                    data-testid={`product-tag-${tag.value}`}
                                    className={
                                      selected
                                        ? 'inline-flex items-center gap-1.5 rounded-full border border-primary bg-primary px-3 py-1 text-xs font-medium text-primary-foreground transition-colors cursor-pointer disabled:opacity-60'
                                        : 'inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-foreground hover:bg-accent transition-colors cursor-pointer disabled:opacity-60'
                                    }
                                  >
                                    {selected && <Check className="h-3 w-3" />}
                                    <span>{tag.value}</span>
                                  </button>
                                )
                              })}
                            </div>

                            {loadMoreTagsError && (
                              <Alert variant="destructive" data-testid="tags-load-more-error">
                                <AlertTriangle className="h-3.5 w-3.5" />
                                <AlertDescription className="flex items-center justify-between gap-2 text-xs">
                                  <span>{loadMoreTagsError}</span>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={onLoadMoreTags}
                                    data-testid="tags-load-more-retry-btn"
                                  >
                                    {t('重试', 'Retry')}
                                  </Button>
                                </AlertDescription>
                              </Alert>
                            )}

                            {tagsCount !== null && tags.length < tagsCount && (
                              <div>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={loadingMoreTags}
                                  onClick={onLoadMoreTags}
                                  data-testid="load-more-tags-btn"
                                >
                                  {loadingMoreTags && <Loader2 className="h-3 w-3 animate-spin" />}
                                  {t(
                                    `加载更多标签（剩余 ${tagsCount - tags.length}）`,
                                    `Load More Tags (${tagsCount - tags.length} more)`
                                  )}
                                </Button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </fieldset>

                    <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
                      <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                        {t('关闭', 'Close')}
                      </Button>
                      {canWriteNative && (
                        <Button
                          type="submit"
                          disabled={
                            savingBasic ||
                            !isProductLoaded ||
                            basicBlockedByChannelsLoading ||
                            createBlockedByChannelsError ||
                            blockedByZeroSalesChannels ||
                            blockedByEmptyMultiChannelSelection
                          }
                          data-testid="save-product-basic-btn"
                        >
                          {(savingBasic || basicBlockedByChannelsLoading) && (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          )}
                          {basicBlockedByChannelsLoading
                            ? t('等待渠道加载...', 'Loading Channels...')
                            : activeId
                              ? t('保存基础信息', 'Save Basic Info')
                              : t('创建商品', 'Create Product')}
                        </Button>
                      )}
                    </div>
                  </form>
                </TabsContent>

                {/* TAB 2 (Phase 4B): OPTIONS, VARIANTS CRUD & INVENTORY LOCATION LEVELS */}
                <TabsContent value="variants" className="mt-0">
                  {activeId && product && isProductLoaded && drawerTab === 'variants' ? (
                    <VariantInventoryPanel
                      product={product}
                      defaultLocationId={defaultLocationId}
                      onProductVariantsOptionsUpdated={partial => {
                        const merged = mergePartialProductPreservingRelations(
                          product,
                          partial,
                          'variants_and_options_only'
                        )
                        if (merged) {
                          setProduct(merged)
                          setVariantPriceInputs(extractVariantUsdInputMap(merged.variants))
                          onProductSaved(merged, false, sheetInstanceId)
                        }
                      }}
                      onRequestRefreshOptionsAndVariants={async () => {
                        await refreshProductOptionsAndVariantsOnly(activeId)
                      }}
                    />
                  ) : null}
                </TabsContent>

                {/* TAB 3: PRICING MODE & CUSTOM QUOTE SPEC (P0-3 HARD LOCK + P0-1 LOSSLESS VARIANTS) */}
                <TabsContent value="pricing" className="mt-0 space-y-6">
                  {pricingLoadState.status === 'loading' || pricingLoadState.status === 'idle' ? (
                    <div className="space-y-3" data-testid="pricing-loading">
                      <Skeleton className="h-12 w-full" />
                      <Skeleton className="h-24 w-full" />
                      <Skeleton className="h-20 w-full" />
                    </div>
                  ) : pricingLoadState.status === 'error' || !isPricingLoaded || !pricingForm || !pricingValidation ? (
                    <Alert variant="destructive" data-testid="pricing-load-error">
                      <AlertTriangle className="h-4 w-4" />
                      <AlertTitle>
                        {pricingLoadState.forbidden
                          ? t('无权读取该商品定制报价规则', 'Forbidden: Pricing Spec')
                          : t('定制报价规则加载失败（已禁止写入以防覆盖）', 'Pricing Spec Load Failed (Write Locked)')}
                      </AlertTitle>
                      <AlertDescription className="mt-2 flex flex-col gap-3">
                        <span>
                          {pricingLoadState.errorMessage ||
                            t('无法获取服务端当前报价配置，请先重试加载成功后再修改。', 'Could not load current server pricing spec. Retry before editing.')}
                        </span>
                        {activeId && !pricingLoadState.forbidden && (
                          <div>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => void loadPricingSection(activeId)}
                              data-testid="pricing-retry-btn"
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                              {t('重新加载报价规则', 'Retry Loading Pricing')}
                            </Button>
                          </div>
                        )}
                      </AlertDescription>
                    </Alert>
                  ) : (
                    <form onSubmit={e => void handleSavePricing(e)} noValidate className="space-y-5">
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/50 px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-foreground">
                            {t('定制商品报价规格', 'Custom Product Pricing Spec')}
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

                      {!canWritePricing && (
                        <Alert variant="warning">
                          <Lock className="h-4 w-4" />
                          <AlertDescription>
                            {t('仅只读查看。', 'Read-only.')}
                          </AlertDescription>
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
                              },
                              {
                                value: 'custom_quote' as const,
                                title: t('定制询价', 'Custom Quote'),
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
                                disabled={savingPricing || !canWritePricing}
                                onClick={() => handlePricingModeChange(opt.value)}
                                className={
                                  selected
                                    ? 'flex w-full items-center justify-between gap-2 rounded-lg border-2 border-primary bg-muted/60 px-4 py-3 text-left transition-colors cursor-pointer disabled:opacity-60'
                                    : 'flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-background px-4 py-3 text-left hover:bg-muted/50 transition-colors cursor-pointer disabled:opacity-60'
                                }
                              >
                                <span className="text-sm font-semibold text-foreground">
                                  {opt.title}
                                </span>
                                <span
                                  className={
                                    selected
                                      ? 'h-4 w-4 rounded-full border-[5px] border-primary bg-background'
                                      : 'h-4 w-4 rounded-full border border-muted-foreground/50 bg-background'
                                  }
                                />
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
                                disabled={savingPricing || !canWritePricing}
                                className="tabular-nums"
                                placeholder="100"
                                value={pricingForm.deposit_major}
                                onChange={e => {
                                  const nextValue = e.target.value
                                  setPricingForm(prev =>
                                    prev ? updateProductPricingDeposit(prev, nextValue) : prev
                                  )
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
                                disabled={savingPricing || !canWritePricing}
                                className="tabular-nums"
                                placeholder="950"
                                value={pricingForm.estimated_min_major}
                                onChange={e => {
                                  setPricingForm(prev =>
                                    prev ? { ...prev, estimated_min_major: e.target.value } : prev
                                  )
                                  setPricingDirty(true)
                                  setPricingSaveError(null)
                                }}
                              />
                              {pricingValidation.errors.estimated_min && (
                                <p className="text-xs text-red-600" data-testid="pricing-min-error">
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
                                disabled={savingPricing || !canWritePricing}
                                className="tabular-nums"
                                placeholder="1500"
                                value={pricingForm.estimated_max_major}
                                onChange={e => {
                                  setPricingForm(prev =>
                                    prev ? { ...prev, estimated_max_major: e.target.value } : prev
                                  )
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
                              disabled={savingPricing || !canWritePricing}
                              value={pricingForm.estimated_price_note}
                              onChange={e => {
                                setPricingForm(prev =>
                                  prev ? { ...prev, estimated_price_note: e.target.value } : prev
                                )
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

                          <div
                            data-testid="pricing-self-serve-card"
                            className={
                              selfServeChecked
                                ? 'flex items-center justify-between gap-4 rounded-lg border border-border bg-card px-4 py-3 transition-colors'
                                : 'flex items-center justify-between gap-4 rounded-lg border border-border bg-muted/40 px-4 py-3 transition-colors'
                            }
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <ShieldCheck
                                  className={
                                    selfServeChecked
                                      ? 'h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400'
                                      : 'h-4 w-4 shrink-0 text-muted-foreground'
                                  }
                                />
                                <Label
                                  htmlFor="pricing-self-serve"
                                  className={
                                    selfServeDisabled
                                      ? 'cursor-not-allowed text-muted-foreground'
                                      : 'cursor-pointer text-foreground'
                                  }
                                >
                                  {t('允许客户自助支付启动定金', 'Allow self-serve deposit checkout')}
                                </Label>
                                {selfServeEligible && (
                                  <Badge
                                    variant={selfServeChecked ? 'success' : 'muted'}
                                    className="text-[11px] px-2 py-0"
                                    data-testid="pricing-self-serve-status"
                                  >
                                    {selfServeChecked
                                      ? t('已开启', 'Enabled')
                                      : t('已关闭', 'Disabled')}
                                  </Badge>
                                )}
                              </div>
                              {!selfServeEligible && (
                                <p
                                  className="text-xs text-muted-foreground"
                                  data-testid="pricing-self-serve-hint"
                                >
                                  {t('需先设置启动定金', 'Requires a deposit amount')}
                                </p>
                              )}
                            </div>
                            <Switch
                              id="pricing-self-serve"
                              data-testid="pricing-self-serve-switch"
                              checked={selfServeChecked}
                              disabled={selfServeDisabled}
                              onCheckedChange={checked => {
                                setPricingForm(prev =>
                                  prev ? updateProductPricingSelfServe(prev, checked) : prev
                                )
                                setPricingDirty(true)
                                setPricingSaveError(null)
                              }}
                            />
                          </div>

                          {/* Live Storefront Preview Card */}
                          <div
                            className="rounded-lg border border-border bg-muted/50 p-4 space-y-3"
                            data-testid="custom-pricing-preview"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                <Sparkles className="h-4 w-4 text-foreground" />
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
                                <div className="rounded-md border border-border bg-card p-3">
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
                                <div className="rounded-md border border-border bg-card p-3">
                                  <div className="text-[11px] text-muted-foreground">
                                    {t('商品详情页', 'Product Detail Page')}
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
                          {/* P0-1: Lossless Standard Variants Price Table */}
                          <div className="rounded-lg border border-border overflow-hidden">
                            <div className="bg-muted/50 px-4 py-2.5 border-b border-border flex items-center justify-between">
                              <span className="text-xs font-semibold text-foreground">
                                {t('商品变体与基础价格', 'Product Variants & Base Prices')}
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
                                  const res = resolveEditableVariantBaseUsdPrice(v)
                                  const allPrices = v.prices || []

                                  return (
                                    <div
                                      key={v.id}
                                      data-testid={`variant-row-${v.id}`}
                                      className="flex flex-col gap-2.5 px-4 py-3 bg-card sm:flex-row sm:items-center sm:justify-between"
                                    >
                                      <div className="min-w-0 space-y-1">
                                        <div className="text-sm font-medium text-foreground truncate">
                                          {v.title}
                                        </div>
                                        <div className="text-xs font-mono text-muted-foreground">
                                          SKU: {v.sku || '—'}
                                        </div>
                                        {allPrices.length > 0 && (
                                          <div className="flex flex-wrap gap-1 pt-0.5">
                                            {allPrices.map((pr, idx) => (
                                              <Badge
                                                key={pr.id || `${pr.currency_code}-${idx}`}
                                                variant="outline"
                                                className="text-[10px] font-normal tabular-nums"
                                              >
                                                {formatVariantPriceSummary(pr, locale)}
                                              </Badge>
                                            ))}
                                          </div>
                                        )}
                                      </div>

                                      <div className="flex items-center gap-2 shrink-0">
                                        {res.kind === 'found' ? (
                                          canWriteNative ? (
                                            <>
                                              <div className="relative w-28">
                                                <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">
                                                  $
                                                </span>
                                                <Input
                                                  type="text"
                                                  inputMode="decimal"
                                                  data-testid={`variant-usd-input-${v.id}`}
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
                                                data-testid={`variant-save-btn-${v.id}`}
                                                onClick={() => void handleSaveVariantPrice(v)}
                                              >
                                                {savingV && <Loader2 className="h-3 w-3 animate-spin" />}
                                                {t('改美元价', 'Update USD')}
                                              </Button>
                                            </>
                                          ) : (
                                            <Badge variant="muted" className="text-[11px]">
                                              <Lock className="h-3 w-3" />
                                              {t('需商品管理权限', 'Product access required')}
                                            </Badge>
                                          )
                                        ) : res.kind === 'ambiguous' ? (
                                          <Badge
                                            variant="warning"
                                            className="text-[11px]"
                                            data-testid={`variant-ambiguous-${v.id}`}
                                          >
                                            {t('多条基础 USD 价 · 禁止覆盖', 'Ambiguous USD prices · Locked')}
                                          </Badge>
                                        ) : (
                                          <Badge
                                            variant="muted"
                                            className="text-[11px]"
                                            data-testid={`variant-no-usd-${v.id}`}
                                          >
                                            {t('无基础 USD 价（非美元/规则价）', 'No plain base USD price')}
                                          </Badge>
                                        )}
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
                        {canWritePricing && (
                          <Button
                            type="submit"
                            disabled={savingPricing || !isPricingLoaded}
                            data-testid="save-product-pricing-btn"
                          >
                            {savingPricing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            {t('保存定价规格', 'Save Pricing Spec')}
                          </Button>
                        )}
                      </div>
                    </form>
                  )}
                </TabsContent>

                {/* TAB 3: IMAGES (P0-2), PRODUCT VIDEOS & EXTENDED ATTRIBUTES (P0-3) */}
                <TabsContent value="media" className="mt-0 space-y-6">
                  {/* Product Images & Thumbnail */}
                  <div className="rounded-lg border border-border bg-card p-4 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-foreground">
                        {t('商品图片与主图', 'Product Images & Thumbnail')}
                      </h3>
                      {canWriteNative ? (
                        <div className="flex items-center gap-2">
                          <input
                            ref={imageFileInputRef}
                            type="file"
                            accept="image/jpeg,image/png,image/webp,image/gif"
                            disabled={uploadingImage || savingMedia || !isProductLoaded}
                            className="sr-only"
                            onChange={e => void handleUploadImageFile(e)}
                            data-testid="product-image-file-input"
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={uploadingImage || savingMedia || !isProductLoaded}
                            onClick={() => imageFileInputRef.current?.click()}
                            data-testid="upload-product-image-btn"
                          >
                            {uploadingImage ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <ImagePlus className="h-3.5 w-3.5" />
                            )}
                            {uploadingImage
                              ? t('图片处理并上传中…', 'Uploading image…')
                              : t('上传图片', 'Upload Image')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={savingMedia || uploadingImage || !isProductLoaded}
                            onClick={() => void handleSaveMedia()}
                            data-testid="save-product-media-btn"
                          >
                            {savingMedia && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            {t('保存图片', 'Save Media')}
                          </Button>
                        </div>
                      ) : (
                        <Badge variant="muted" className="text-[11px]">
                          <Lock className="h-3 w-3" />
                          {t('需商品管理权限', 'Product access required')}
                        </Badge>
                      )}
                    </div>

                    {canWriteNative && (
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
                    )}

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
                              key={img.id || `${img.url}-${idx}`}
                              data-testid={`product-image-card-${img.id || idx}`}
                              className="group relative rounded-lg border border-border bg-muted/50 overflow-hidden"
                            >
                              <img src={img.url} alt="" className="h-24 w-full object-cover" />
                              <div className="flex items-center justify-between gap-1 p-1.5 bg-card border-t border-border">
                                <button
                                  type="button"
                                  disabled={!canWriteNative || uploadingImage || savingMedia}
                                  onClick={() => {
                                    mediaDraftVersionRef.current += 1
                                    setThumbnail(img.url)
                                  }}
                                  className={
                                    isThumb
                                      ? 'inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 cursor-pointer disabled:cursor-default'
                                      : 'inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground cursor-pointer disabled:opacity-50'
                                  }
                                >
                                  <Star className="h-3 w-3" />
                                  {isThumb ? t('主图', 'Cover') : t('设为主图', 'Set Cover')}
                                </button>
                                {canWriteNative && (
                                  <button
                                    type="button"
                                    disabled={uploadingImage || savingMedia}
                                    aria-label={t('移除图片', 'Remove image')}
                                    onClick={() => {
                                      mediaDraftVersionRef.current += 1
                                      const next = removeProductImage(images, thumbnail, idx)
                                      setImages(next.images)
                                      setThumbnail(next.thumbnail)
                                    }}
                                    className="text-muted-foreground hover:text-red-600 cursor-pointer disabled:opacity-50"
                                  >
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>

                  {/* Product Videos Card (Independent Dual Slots, P0-3 Write Lock) */}
                  <div
                    className="rounded-lg border border-border bg-card p-4 space-y-4"
                    data-testid="product-videos-card"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <h3 className="text-sm font-semibold text-foreground">
                          {t('商品视频', 'Product Videos')}
                        </h3>
                        {attrsDirty && isAttrsLoaded && (
                          <Badge variant="warning">{t('有未保存修改', 'Unsaved')}</Badge>
                        )}
                      </div>
                      {isAttrsLoaded &&
                        attrs &&
                        (canWriteAttrs ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={savingAttrs || savingMedia || anyVideoUploading || !isAttrsLoaded}
                            onClick={() => void persistAttributes('videos')}
                            data-testid="save-product-videos-btn"
                          >
                            {savingAttrs && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                            {t('保存视频', 'Save Videos')}
                          </Button>
                        ) : (
                          <Badge variant="muted" className="text-[11px]">
                            <Lock className="h-3 w-3" />
                            {t('仅限查看', 'Read-only')}
                          </Badge>
                        ))}
                    </div>

                    {attrsLoadState.status === 'loading' || attrsLoadState.status === 'idle' ? (
                      <div className="space-y-3" data-testid="videos-loading">
                        <Skeleton className="h-24 w-full" />
                        <Skeleton className="h-24 w-full" />
                      </div>
                    ) : attrsLoadState.status === 'error' || !isAttrsLoaded || !attrs ? (
                      <Alert variant="destructive" data-testid="videos-load-error">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertTitle>
                          {t('商品视频加载失败（已禁止写入以防覆盖）', 'Product Videos Load Failed (Write Locked)')}
                        </AlertTitle>
                        <AlertDescription className="mt-2 flex flex-col gap-3">
                          <span>
                            {attrsLoadState.errorMessage ||
                              t('无法读取当前商品视频配置，请先重试加载成功后再修改。', 'Could not load current product videos. Retry before editing.')}
                          </span>
                          {activeId && (
                            <div>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => void loadAttrsSection(activeId)}
                                data-testid="videos-retry-btn"
                              >
                                <RefreshCw className="h-3.5 w-3.5" />
                                {t('重新加载视频配置', 'Retry Loading Videos')}
                              </Button>
                            </div>
                          )}
                        </AlertDescription>
                      </Alert>
                    ) : (
                      <div className="space-y-4">
                        {videoConflictMessage && (
                          <Alert variant="warning" data-testid="videos-conflict-alert">
                            <AlertTriangle className="h-4 w-4" />
                            <AlertTitle>
                              {t('视频配置存在并发更新冲突', 'Concurrent Video Update Detected')}
                            </AlertTitle>
                            <AlertDescription className="mt-1.5 flex flex-col gap-2.5">
                              <span>{videoConflictMessage}</span>
                              {activeId && (
                                <div>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => void loadAttrsSection(activeId)}
                                    data-testid="videos-conflict-refresh-btn"
                                  >
                                    <RefreshCw className="h-3.5 w-3.5" />
                                    {t('刷新最新配置', 'Refresh Latest')}
                                  </Button>
                                </div>
                              )}
                            </AlertDescription>
                          </Alert>
                        )}
                        {isDuplicateVideoUrl && (
                          <Alert variant="destructive" data-testid="videos-same-url-error">
                            <AlertTriangle className="h-4 w-4" />
                            <AlertDescription>
                              {t(
                                '首页/目录封面视频不能与商品详情展示视频使用同一地址，请更换其中一个视频链接。',
                                'Home & catalog cover video cannot use the same URL as the product detail showcase video. Please use different video links.'
                              )}
                            </AlertDescription>
                          </Alert>
                        )}
                        {(
                          [
                            {
                              slot: 'catalog_cover_video' as const,
                              prefix: 'cover-video',
                              inputId: 'attr-cover-video-url',
                              title: t('首页 / 目录封面视频', 'Home & Catalog Cover Video'),
                              description: t(
                                '上传后，首页、目录瀑布流、收藏与分享商品卡片将仅展示此视频；商品详情页不展示',
                                'When set, product cards across home, catalog waterfall, wishlist, and shared collections show only this video. Not shown on product detail pages.'
                              ),
                              placeholder: 'https://img.365d4u.com/cover-video.mp4',
                              fileInputRef: coverVideoFileInputRef,
                            },
                            {
                              slot: 'video' as const,
                              prefix: 'detail-video',
                              inputId: 'attr-detail-video-url',
                              title: t('商品详情展示视频', 'Product Detail Showcase Video'),
                              description: t(
                                '展示在商品详情页画廊；未上传封面视频时目录卡片沿用此视频',
                                'Shown in the product detail gallery. Catalog cards also fall back to this video when no cover video is set.'
                              ),
                              placeholder: 'https://img.365d4u.com/showcase-video.mp4',
                              fileInputRef: detailVideoFileInputRef,
                            },
                          ] as const
                        ).map(cfg => {
                          const slotUrl = attrs[cfg.slot]
                          const slotStatus = videoUploadStatusBySlot[cfg.slot]
                          const slotError = videoUploadErrorBySlot[cfg.slot]
                          const hasVideo = Boolean(slotUrl.trim())
                          return (
                            <div
                              key={cfg.slot}
                              data-testid={`${cfg.prefix}-slot`}
                              className="rounded-lg border border-border bg-muted/50 p-3.5 space-y-3"
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="space-y-1 min-w-0 flex-1">
                                  <div className="flex items-center gap-2">
                                    <Film className="h-4 w-4 text-muted-foreground shrink-0" />
                                    <Label htmlFor={cfg.inputId} className="text-sm font-medium text-foreground">
                                      {cfg.title}
                                    </Label>
                                  </div>
                                  <p
                                    className="text-xs text-muted-foreground leading-relaxed"
                                    data-testid={`${cfg.prefix}-desc`}
                                  >
                                    {cfg.description}
                                  </p>
                                </div>

                                {canWriteAttrs && (
                                  <div className="flex items-center gap-2 shrink-0">
                                    <input
                                      ref={cfg.fileInputRef}
                                      type="file"
                                      accept="video/mp4,video/quicktime,video/webm,.mp4,.m4v,.mov,.webm"
                                      disabled={Boolean(slotStatus) || savingAttrs}
                                      className="sr-only"
                                      onChange={e => void handleUploadProductVideo(cfg.slot, e)}
                                      data-testid={`${cfg.prefix}-file-input`}
                                    />
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={Boolean(slotStatus) || savingAttrs}
                                      onClick={() => cfg.fileInputRef.current?.click()}
                                      data-testid={`${cfg.prefix}-upload-btn`}
                                    >
                                      {slotStatus ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                      ) : (
                                        <Upload className="h-3.5 w-3.5" />
                                      )}
                                      {hasVideo
                                        ? t('替换视频', 'Replace Video')
                                        : t('上传视频 (MP4)', 'Upload Video (MP4)')}
                                    </Button>
                                    {hasVideo && (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        disabled={Boolean(slotStatus) || savingAttrs}
                                        onClick={() => updateVideoField(cfg.slot, '')}
                                        data-testid={`${cfg.prefix}-clear-btn`}
                                      >
                                        <Trash2 className="h-3.5 w-3.5" />
                                        {t('清除', 'Clear')}
                                      </Button>
                                    )}
                                  </div>
                                )}
                              </div>

                              <Input
                                id={cfg.inputId}
                                data-testid={`${cfg.prefix}-url-input`}
                                disabled={!canWriteAttrs || savingAttrs || Boolean(slotStatus)}
                                className="font-mono text-xs bg-background"
                                value={slotUrl}
                                onChange={e => updateVideoField(cfg.slot, e.target.value)}
                                placeholder={cfg.placeholder}
                              />

                              {slotStatus && (
                                <div className="flex items-center justify-between gap-2">
                                  <p
                                    className="text-xs text-foreground/85 tabular-nums"
                                    role="status"
                                    data-testid={`${cfg.prefix}-status`}
                                  >
                                    {slotStatus}
                                  </p>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                                    onClick={() => handleCancelProductVideoUpload(cfg.slot)}
                                    data-testid={`${cfg.prefix}-cancel-btn`}
                                  >
                                    <X className="h-3 w-3" />
                                    {t('取消', 'Cancel')}
                                  </Button>
                                </div>
                              )}
                              {slotError && (
                                <p
                                  className="text-xs text-red-600"
                                  role="alert"
                                  data-testid={`${cfg.prefix}-error`}
                                >
                                  {slotError}
                                </p>
                              )}

                              {hasVideo && (
                                <div
                                  className="flex items-center gap-3 rounded-md border border-border bg-card p-2"
                                  data-testid={`${cfg.prefix}-preview`}
                                >
                                  <video
                                    src={slotUrl}
                                    controls
                                    preload="metadata"
                                    className="h-20 w-36 rounded bg-zinc-900 object-cover shrink-0"
                                  />
                                  <span className="text-xs font-mono text-muted-foreground break-all">
                                    {slotUrl}
                                  </span>
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>

                  {/* Extended Attributes Form (P0-3 HARD LOCK) */}
                  <div
                    className="rounded-lg border border-border bg-card p-4 space-y-5"
                    data-testid="product-attrs-card"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-foreground">
                        {t('扩展属性', 'Extended Attributes')}
                      </h3>
                      {attrsDirty && isAttrsLoaded && (
                        <Badge variant="warning">{t('有未保存修改', 'Unsaved')}</Badge>
                      )}
                    </div>

                    {attrsLoadState.status === 'loading' || attrsLoadState.status === 'idle' ? (
                      <div className="space-y-3" data-testid="attrs-loading">
                        <Skeleton className="h-10 w-full" />
                        <Skeleton className="h-20 w-full" />
                      </div>
                    ) : attrsLoadState.status === 'error' || !isAttrsLoaded || !attrs ? (
                      <Alert variant="destructive" data-testid="attrs-load-error">
                        <AlertTriangle className="h-4 w-4" />
                        <AlertTitle>
                          {t('扩展属性加载失败（已禁止写入以防覆盖）', 'Extended Attributes Load Failed (Write Locked)')}
                        </AlertTitle>
                        <AlertDescription className="mt-2 flex flex-col gap-3">
                          <span>
                            {attrsLoadState.errorMessage ||
                              t('无法读取当前扩展属性与视频链接，请先重试加载成功后再修改。', 'Could not load current attributes. Retry before editing.')}
                          </span>
                          {activeId && (
                            <div>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => void loadAttrsSection(activeId)}
                                data-testid="attrs-retry-btn"
                              >
                                <RefreshCw className="h-3.5 w-3.5" />
                                {t('重新加载扩展属性', 'Retry Loading Attributes')}
                              </Button>
                            </div>
                          )}
                        </AlertDescription>
                      </Alert>
                    ) : (
                      <form onSubmit={e => void handleSaveAttributes(e)} className="space-y-5">
                        {/* Text Attributes */}
                        <div className="grid grid-cols-1 gap-4">
                          {PRODUCT_ATTRIBUTE_TEXT_KEYS.map(key => (
                            <div key={key} className="space-y-1.5">
                              <Label htmlFor={`attr-${key}`}>{textFieldLabel(key)}</Label>
                              {key === 'cd_no' ? (
                                <Input
                                  id={`attr-${key}`}
                                  data-testid={`attr-${key}-input`}
                                  disabled={!canWriteAttrs || savingAttrs}
                                  className="max-w-sm font-mono text-xs"
                                  value={attrs[key]}
                                  onChange={e => updateAttrField(key, e.target.value)}
                                />
                              ) : (
                                <Textarea
                                  id={`attr-${key}`}
                                  data-testid={`attr-${key}-input`}
                                  disabled={!canWriteAttrs || savingAttrs}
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
                              className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2.5"
                            >
                              <Label htmlFor={`attr-${key}`} className="text-xs cursor-pointer">
                                {flagFieldLabel(key)}
                              </Label>
                              <Switch
                                id={`attr-${key}`}
                                data-testid={`attr-${key}-switch`}
                                disabled={!canWriteAttrs || savingAttrs}
                                checked={Boolean(attrs[key])}
                                onCheckedChange={val => updateAttrField(key, val)}
                              />
                            </div>
                          ))}

                          <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2">
                            <Label htmlFor="attr-sort" className="text-xs">
                              {t('前台排序权重', 'Sort Order')}
                            </Label>
                            <Input
                              id="attr-sort"
                              data-testid="attr-sort-input"
                              type="number"
                              disabled={!canWriteAttrs || savingAttrs}
                              className="h-8 w-24 text-xs tabular-nums bg-background"
                              value={attrs.sort}
                              onChange={e => updateAttrField('sort', Number(e.target.value) || 0)}
                            />
                          </div>

                          <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2">
                            <Label htmlFor="attr-fresh-drops-weight" className="text-xs">
                              {t('Fresh Drops 权重', 'Fresh Drops weight')}
                            </Label>
                            <Input
                              id="attr-fresh-drops-weight"
                              aria-describedby="fresh-drops-weight-hint"
                              type="number"
                              min={0}
                              max={Number.MAX_SAFE_INTEGER}
                              step={1}
                              disabled={!canWriteAttrs || savingAttrs}
                              className="h-8 w-24 text-xs tabular-nums bg-background"
                              value={attrs.fresh_drops_weight}
                              onChange={e => updateAttrField('fresh_drops_weight', Number(e.target.value))}
                            />
                          </div>
                          <p id="fresh-drops-weight-hint" className="text-xs text-muted-foreground sm:col-span-2">
                            {t(
                              '仅影响首页 Fresh Drops 和「查看全部」。默认 0，整数越大越靠前，同权重按创建时间从新到旧排列。现货商品不参与。',
                              'Applies only to Fresh Drops and View All. Higher numbers appear first, newest first on ties. Default 0. Ready-to-ship items are excluded.'
                            )}
                          </p>
                        </div>

                        {canWriteAttrs && (
                          <div className="flex items-center justify-end border-t border-border pt-3">
                            <Button
                              type="submit"
                              disabled={savingAttrs || savingMedia || anyVideoUploading || !isAttrsLoaded}
                              data-testid="save-product-attrs-btn"
                            >
                              {savingAttrs && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                              {t('保存扩展属性与视频', 'Save Attributes & Videos')}
                            </Button>
                          </div>
                        )}
                      </form>
                    )}
                  </div>
                </TabsContent>
              </Tabs>
            )}
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  )
}
