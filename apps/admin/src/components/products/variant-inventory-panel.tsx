'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Boxes,
  Layers,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Warehouse,
} from 'lucide-react'
import { AdminApiError } from '@/lib/api-client'
import { parseMajorToCents } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import {
  formatVariantPriceSummary,
  resolveEditableVariantBaseUsdPrice,
} from '@/lib/phase2-domains'
import {
  awaitInFlightInventoryWritesForItemIds,
  buildLosslessVariantUpdatePayload,
  clearPendingVariantInventoryRestore,
  extractVariantOptionMap,
  extractVariantPrimaryInventoryItem,
  getInFlightInventoryWriteKeysForItemIds,
  getRememberedVariantInventoryLinks,
  isInventoryWriteInFlight,
  makeInventoryWriteKey,
  markPendingVariantInventoryRestore,
  mergeAuthoritativeInventoryItemsIntoVariants,
  mergeInventoryLevelByLocation,
  orderLocationsWithDefaultFirst,
  parseNonNegativeInventoryQuantity,
  phase4CatalogApi,
  rememberVariantInventoryLinks,
  resolveVariantInventoryRestorePlan,
  subscribeInventoryWriteEvents,
  type AdminInventoryItem,
  type AdminProductOption,
  type AdminStockLocation,
  type Phase4ProductDetail,
  type Phase4ProductVariant,
} from '@/lib/phase4-catalog-api'
import {
  buildOptionSyncPayload,
  countOptionValueUsageInVariants,
  initOptionPillsForEdit,
  type OptionPillItem,
  type ProductOptionValueSuggestion,
} from '@/lib/product-option-combobox'
import { OptionValuesCombobox } from '@/components/products/option-values-combobox'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'

interface VariantInventoryPanelProps {
  product: Phase4ProductDetail
  defaultLocationId: string | null
  onProductVariantsOptionsUpdated: (updated: Partial<Phase4ProductDetail>) => void
  onRequestRefreshOptionsAndVariants: () => Promise<void>
}

interface InventoryLoadState {
  status: 'loading' | 'loaded' | 'error'
  errorMessage?: string
  errorCode?: string
  locationsForbidden?: boolean
}

function collectInventoryItemIds(variants: readonly Phase4ProductVariant[]): string[] {
  const ids = new Set<string>()
  for (const v of variants) {
    for (const link of v.inventory_items || []) {
      const id = link.inventory?.id || link.inventory_item_id
      if (id) ids.add(id)
    }
  }
  return Array.from(ids)
}

export function VariantInventoryPanel({
  product,
  defaultLocationId,
  onProductVariantsOptionsUpdated,
  onRequestRefreshOptionsAndVariants,
}: VariantInventoryPanelProps) {
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()
  const canWrite = permissions.canWriteNativeProducts
  const canReadInventoryApi = permissions.canAdjustInventory

  const [inventoryState, setInventoryState] = React.useState<InventoryLoadState>({
    status: 'loading',
  })
  const [richVariants, setRichVariants] = React.useState<Phase4ProductVariant[]>([])
  const [stockLocations, setStockLocations] = React.useState<AdminStockLocation[]>([])

  // Per-(variantId:locationId) stock quantity input draft & inline error
  const [stockInputs, setStockInputs] = React.useState<Record<string, string>>({})
  const [stockErrors, setStockErrors] = React.useState<Record<string, string>>({})
  // Re-render trigger whenever module-level cross-instance inventory write queue changes
  const [, setQueueTick] = React.useState(0)

  // Option dialogs & delete confirm (Item 909: Combobox Multi-Select Pill + atomic rename sync)
  const [optionDialogOpen, setOptionDialogOpen] = React.useState(false)
  const [editingOption, setEditingOption] = React.useState<AdminProductOption | null>(null)
  const [optTitleInput, setOptTitleInput] = React.useState('')
  const [optPills, setOptPills] = React.useState<OptionPillItem[]>([])
  const [optSuggestions, setOptSuggestions] = React.useState<ProductOptionValueSuggestion[]>([])
  const [optSuggestionsLoading, setOptSuggestionsLoading] = React.useState(false)
  const [savingOption, setSavingOption] = React.useState(false)
  const [confirmDeleteOptionId, setConfirmDeleteOptionId] = React.useState<string | null>(null)
  const [deletingOptionId, setDeletingOptionId] = React.useState<string | null>(null)

  // Variant create/edit dialog & delete confirm
  const [variantDialogOpen, setVariantDialogOpen] = React.useState(false)
  const [editingVariant, setEditingVariant] = React.useState<Phase4ProductVariant | null>(null)
  const [varTitle, setVarTitle] = React.useState('')
  const [varSku, setVarSku] = React.useState('')
  const [varManageInventory, setVarManageInventory] = React.useState(true)
  const [varInitialManageInventory, setVarInitialManageInventory] = React.useState(true)
  const [varAllowBackorder, setVarAllowBackorder] = React.useState(false)
  const [varOptions, setVarOptions] = React.useState<Record<string, string>>({})
  const [varUsdInput, setVarUsdInput] = React.useState('')
  const [varInitialUsdInput, setVarInitialUsdInput] = React.useState('')
  const [variantFormError, setVariantFormError] = React.useState<string | null>(null)
  const [savingVariant, setSavingVariant] = React.useState(false)
  const [confirmDeleteVariantId, setConfirmDeleteVariantId] = React.useState<string | null>(null)
  const [deletingVariantId, setDeletingVariantId] = React.useState<string | null>(null)

  const loadSeqRef = React.useRef(0)
  const abortRef = React.useRef<AbortController | null>(null)
  const mountedRef = React.useRef(true)

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const syncStockInputsFromVariants = React.useCallback(
    (variantsList: readonly Phase4ProductVariant[], locs: readonly AdminStockLocation[]) => {
      const next: Record<string, string> = {}
      for (const v of variantsList) {
        const inv = extractVariantPrimaryInventoryItem(v)
        if (!inv) continue
        const levelByLoc = new Map(
          (inv.location_levels || []).map(lvl => [lvl.location_id, lvl])
        )
        const locIds = new Set<string>(locs.map(l => l.id))
        for (const lvl of inv.location_levels || []) locIds.add(lvl.location_id)
        for (const locId of locIds) {
          const lvl = levelByLoc.get(locId)
          next[`${v.id}:${locId}`] = lvl !== undefined ? String(lvl.stocked_quantity) : ''
        }
      }
      setStockInputs(next)
      setStockErrors({})
    },
    []
  )

  const loadInventoryData = React.useCallback(async () => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++loadSeqRef.current

    setInventoryState({ status: 'loading' })
    try {
      // P1-5: Paginate across ALL product variants until server `count` is satisfied (never truncate at 100!)
      const variantsRes = await phase4CatalogApi.listAllProductVariantsWithInventory(
        product.id,
        controller.signal
      )
      if (controller.signal.aborted || seq !== loadSeqRef.current) return

      let fetchedVariants = variantsRes.variants || []
      const itemIds = collectInventoryItemIds(fetchedVariants)

      // P0-2: Before reading authoritative inventory baseline, await ANY in-flight cross-instance
      // writes for these `inventory_item_id`s (survives drawer close/reopen, tab switch, and shared SKU across products!).
      const pendingKeys = getInFlightInventoryWriteKeysForItemIds(itemIds)
      if (pendingKeys.length > 0) {
        setQueueTick(n => n + 1)
        await awaitInFlightInventoryWritesForItemIds(itemIds)
        if (controller.signal.aborted || seq !== loadSeqRef.current) return
        // Re-fetch variants if non-inventory-API user relied on nested projection
        if (!canReadInventoryApi) {
          const refreshed = await phase4CatalogApi.listAllProductVariantsWithInventory(
            product.id,
            controller.signal
          )
          if (controller.signal.aborted || seq !== loadSeqRef.current) return
          fetchedVariants = refreshed.variants || []
        }
      }

      // P1-1: Call real `GET /admin/inventory-items` + `GET /admin/stock-locations` when authorized
      let fetchedLocations: AdminStockLocation[] = []
      let locationsForbidden = false
      if (canReadInventoryApi) {
        const [itemsMap, locationsRes] = await Promise.all([
          itemIds.length > 0
            ? phase4CatalogApi.listInventoryItemsByIds(itemIds, controller.signal)
            : Promise.resolve(new Map<string, AdminInventoryItem>()),
          phase4CatalogApi.listAllStockLocations(controller.signal).catch(err => {
            if (err instanceof AdminApiError && err.status === 403) {
              return { stock_locations: [] as AdminStockLocation[], count: 0, forbidden: true as const }
            }
            throw err
          }),
        ])
        if (controller.signal.aborted || seq !== loadSeqRef.current) return
        fetchedVariants = mergeAuthoritativeInventoryItemsIntoVariants(fetchedVariants, itemsMap)
        fetchedLocations = orderLocationsWithDefaultFirst(
          locationsRes.stock_locations || [],
          defaultLocationId
        )
        locationsForbidden = 'forbidden' in locationsRes && Boolean(locationsRes.forbidden)
      }

      // P1-B: Remember every tracked variant's original `(inventory_item_id, required_quantity)`
      for (const rv of fetchedVariants) {
        rememberVariantInventoryLinks(rv)
      }

      setRichVariants(fetchedVariants)
      setStockLocations(fetchedLocations)
      syncStockInputsFromVariants(fetchedVariants, fetchedLocations)
      setInventoryState({
        status: 'loaded',
        locationsForbidden,
      })
    } catch (err) {
      if (controller.signal.aborted || seq !== loadSeqRef.current) return
      setRichVariants([])
      setInventoryState({
        status: 'error',
        errorCode: err instanceof AdminApiError ? err.code : undefined,
        errorMessage:
          err instanceof Error
            ? err.message
            : t('加载变体库存失败', 'Failed to load variant inventory'),
      })
    }
  }, [product.id, canReadInventoryApi, defaultLocationId, syncStockInputsFromVariants, t])

  React.useEffect(() => {
    void loadInventoryData()
    return () => {
      abortRef.current?.abort()
    }
  }, [loadInventoryData])

  // P0-2 + P1-A: Subscribe to module-level inventory write events.
  // Merge ONLY the settled `event.locationId` level so a delayed response on Location A
  // NEVER overwrites or wipes a level created concurrently at Location B!
  React.useEffect(() => {
    return subscribeInventoryWriteEvents(event => {
      if (!mountedRef.current) return
      setQueueTick(n => n + 1)
      if (event.type === 'settled' && event.updatedItem?.id) {
        const incoming = event.updatedItem
        const targetLoc = event.locationId
        setRichVariants(prev => {
          let touched = false
          const next = prev.map(rv => {
            const links = rv.inventory_items || []
            const matches = links.some(
              l => l.inventory?.id === incoming.id || l.inventory_item_id === incoming.id
            )
            if (!matches) return rv
            touched = true
            return {
              ...rv,
              inventory_items: links.map(l => {
                if (l.inventory?.id !== incoming.id && l.inventory_item_id !== incoming.id) {
                  return l
                }
                const mergedInv =
                  mergeInventoryLevelByLocation(l.inventory, incoming, targetLoc) || incoming
                return { ...l, inventory_item_id: incoming.id, inventory: mergedInv }
              }),
            }
          })
          if (touched && event.updatedLevel) {
            const qtyStr = String(event.updatedLevel.stocked_quantity)
            setStockInputs(prevInputs => {
              const nextInputs = { ...prevInputs }
              for (const rv of next) {
                const inv = extractVariantPrimaryInventoryItem(rv)
                if (inv?.id === incoming.id) {
                  nextInputs[`${rv.id}:${targetLoc}`] = qtyStr
                }
              }
              return nextInputs
            })
          }
          return touched ? next : prev
        })
      }
    })
  }, [])

  const productOptions = product.options || []
  const displayVariants: Phase4ProductVariant[] =
    inventoryState.status === 'loaded' ? richVariants : product.variants || []
  // P1-B: Any pagination failure (empty stall, duplicate no-progress, cap exceeded) MUST hard-lock
  // ALL variant mutations (Add / Edit / Delete + handlers) until full retry succeeds!
  const isPaginationLocked =
    inventoryState.status === 'error' &&
    typeof inventoryState.errorCode === 'string' &&
    inventoryState.errorCode.startsWith('PAGINATION_')

  // ---- Option CRUD (Item 909: Combobox Multi-Select Pill + store suggestions + atomic rename sync) ----

  React.useEffect(() => {
    if (!optionDialogOpen) {
      setOptSuggestions([])
      setOptSuggestionsLoading(false)
      return
    }
    const lookupTitle = (
      editingOption?.is_exclusive === false ? editingOption.title : optTitleInput
    ).trim()
    if (!lookupTitle) {
      setOptSuggestions([])
      setOptSuggestionsLoading(false)
      return
    }

    const controller = new AbortController()
    const timer = setTimeout(() => {
      setOptSuggestionsLoading(true)
      void phase4CatalogApi
        .listProductOptionSuggestions(lookupTitle, controller.signal)
        .then(res => {
          if (controller.signal.aborted) return
          setOptSuggestions(Array.isArray(res.suggestions) ? res.suggestions : [])
        })
        .catch(() => {
          if (controller.signal.aborted) return
          setOptSuggestions([])
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setOptSuggestionsLoading(false)
          }
        })
    }, editingOption ? 0 : 180)

    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [optionDialogOpen, optTitleInput, editingOption])

  // Refresh per-pill variant usage counts if authoritative richVariants finish loading while Edit dialog is open
  React.useEffect(() => {
    if (!optionDialogOpen || !editingOption || inventoryState.status !== 'loaded') return
    const usage = countOptionValueUsageInVariants(editingOption, richVariants)
    setOptPills(prev => {
      let changed = false
      const next = prev.map(p => {
        if (p.originalValue === null) return p
        const nextCount = usage.get(p.originalValue) ?? 0
        if (nextCount === p.variantCount) return p
        changed = true
        return { ...p, variantCount: nextCount }
      })
      return changed ? next : prev
    })
  }, [optionDialogOpen, editingOption, inventoryState.status, richVariants])

  const openCreateOption = () => {
    if (!canWrite) return
    setEditingOption(null)
    setOptTitleInput('')
    setOptPills([])
    setOptSuggestions([])
    setOptionDialogOpen(true)
  }

  const openEditOption = (opt: AdminProductOption) => {
    if (!canWrite) return
    setEditingOption(opt)
    setOptTitleInput(opt.title || '')
    setOptPills(initOptionPillsForEdit(opt, displayVariants))
    setOptSuggestions([])
    setOptionDialogOpen(true)
  }

  const isEditingSharedOption = editingOption?.is_exclusive === false

  const handleSaveOption = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canWrite || savingOption) return
    const cleanTitle = isEditingSharedOption && editingOption ? editingOption.title : optTitleInput.trim()
    const built = buildOptionSyncPayload({ title: cleanTitle, pills: optPills })
    if (!built.ok) {
      if (built.reason === 'empty_title') {
        toast.error(t('请输入规格选项名称', 'Option title is required'))
      } else if (built.reason === 'empty_values') {
        toast.error(t('请至少添加一个规格选项值', 'Add at least one option value'))
      } else {
        toast.error(
          t(
            `选项值「${built.duplicateFirst}」与「${built.duplicateSecond}」归一化后重复，请合并保留一个`,
            `"${built.duplicateFirst}" and "${built.duplicateSecond}" normalize to the same value; keep one`
          )
        )
      }
      return
    }

    setSavingOption(true)
    try {
      if (!editingOption) {
        // P1-2: Always create product-scoped exclusive options (`is_exclusive: true`) so
        // renaming/unlinking never mutates other products or blocks recreating the same name!
        const res = await phase4CatalogApi.batchProductOptions(product.id, {
          add: [{ title: built.payload.title, values: built.payload.values, is_exclusive: true }],
        })
        if (res.product) {
          onProductVariantsOptionsUpdated(res.product)
        } else {
          await onRequestRefreshOptionsAndVariants()
        }
        toast.success(t(`已添加规格选项「${built.payload.title}」`, `Added option "${built.payload.title}"`))
      } else {
        const res = await phase4CatalogApi.syncProductOption(
          product.id,
          editingOption.id,
          built.payload
        )
        // P1-3: Refresh ONLY options & variants — NEVER wipe unsaved basic-tab drafts!
        await onRequestRefreshOptionsAndVariants()
        const syncedCount = res.updated_variant_count ?? 0
        toast.success(
          syncedCount > 0
            ? t(
                `已更新规格选项「${built.payload.title}」，并同步 ${syncedCount} 个关联变体`,
                `Updated option "${built.payload.title}" and synced ${syncedCount} variant(s)`
              )
            : t(`已更新规格选项「${built.payload.title}」`, `Updated option "${built.payload.title}"`)
        )
      }
      setOptionDialogOpen(false)
      void loadInventoryData()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('保存规格选项失败', 'Failed to save option'))
    } finally {
      setSavingOption(false)
    }
  }

  const handleConfirmDeleteOption = async (opt: AdminProductOption) => {
    if (!canWrite || deletingOptionId) return
    setDeletingOptionId(opt.id)
    try {
      const res = await phase4CatalogApi.batchProductOptions(product.id, {
        remove: [opt.id],
      })
      setConfirmDeleteOptionId(null)
      if (res.product) {
        onProductVariantsOptionsUpdated(res.product)
      } else {
        await onRequestRefreshOptionsAndVariants()
      }
      void loadInventoryData()
      toast.success(t(`已移除规格选项「${opt.title}」`, `Removed option "${opt.title}"`))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('移除规格选项失败', 'Failed to remove option'))
    } finally {
      setDeletingOptionId(null)
    }
  }

  // ---- Variant CRUD (Lossless P0-1 prices, P0-5 relation preservation, P1-1 manage_inventory guard) ----

  const openCreateVariant = () => {
    if (!canWrite || isPaginationLocked) return
    setEditingVariant(null)
    setVarTitle('')
    setVarSku('')
    setVarManageInventory(true)
    setVarInitialManageInventory(true)
    setVarAllowBackorder(false)
    const defaults: Record<string, string> = {}
    for (const opt of productOptions) {
      const firstVal = opt.values?.[0]?.value
      if (opt.title && firstVal) {
        defaults[opt.title] = firstVal
      }
    }
    setVarOptions(defaults)
    setVarUsdInput('')
    setVarInitialUsdInput('')
    setVariantFormError(null)
    setVariantDialogOpen(true)
  }

  const openEditVariant = (v: Phase4ProductVariant) => {
    if (!canWrite || isPaginationLocked) return
    rememberVariantInventoryLinks(v)
    setEditingVariant(v)
    setVarTitle(v.title || '')
    setVarSku(v.sku || '')
    const initialManage = v.manage_inventory !== false
    setVarManageInventory(initialManage)
    setVarInitialManageInventory(initialManage)
    setVarAllowBackorder(Boolean(v.allow_backorder))
    setVarOptions(extractVariantOptionMap(v, productOptions))
    const priceRes = resolveEditableVariantBaseUsdPrice(v)
    const initialUsd =
      priceRes.kind === 'found' && Number.isFinite(priceRes.price.amount)
        ? String(priceRes.price.amount)
        : ''
    setVarUsdInput(initialUsd)
    setVarInitialUsdInput(initialUsd)
    setVariantFormError(null)
    setVariantDialogOpen(true)
  }

  const editingPriceResolution = React.useMemo(
    () => (editingVariant ? resolveEditableVariantBaseUsdPrice(editingVariant) : null),
    [editingVariant]
  )

  const canEditUsdInDialog = React.useMemo(() => {
    if (!editingVariant) return true
    if (!editingPriceResolution) return false
    if (editingPriceResolution.kind === 'found') return true
    if (
      editingPriceResolution.kind === 'no_base_usd' &&
      editingPriceResolution.existingPrices.length === 0
    ) {
      return true
    }
    return false
  }, [editingVariant, editingPriceResolution])

  // P1-1: Lock `manage_inventory` toggle on edit when inventory load failed (503) or still loading
  const isManageInventoryToggleLocked =
    Boolean(editingVariant) && inventoryState.status !== 'loaded'

  const handleSaveVariant = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canWrite || savingVariant || isPaginationLocked) return

    const cleanTitle = varTitle.trim()
    if (!cleanTitle) {
      toast.error(t('请输入变体名称', 'Variant title is required'))
      return
    }

    const cleanOptions: Record<string, string> = {}
    for (const opt of productOptions) {
      const val = (varOptions[opt.title] || '').trim()
      if (!val) {
        toast.error(
          t(`请为规格「${opt.title}」选择一个值`, `Select a value for option "${opt.title}"`)
        )
        return
      }
      cleanOptions[opt.title] = val
    }

    setVariantFormError(null)
    setSavingVariant(true)
    try {
      if (!editingVariant) {
        let usdMajor: number | null = null
        if (varUsdInput.trim()) {
          const cents = parseMajorToCents(varUsdInput.trim(), { allowZero: false })
          if (cents === null) {
            toast.error(t('请输入合法的正数 USD 标价', 'Enter a valid positive USD price'))
            setSavingVariant(false)
            return
          }
          usdMajor = Number((cents / 100).toFixed(2))
        }

        const res = await phase4CatalogApi.createProductVariant(product.id, {
          title: cleanTitle,
          sku: varSku.trim() || null,
          manage_inventory: varManageInventory,
          allow_backorder: varAllowBackorder,
          ...(Object.keys(cleanOptions).length > 0 ? { options: cleanOptions } : {}),
          prices: usdMajor !== null ? [{ currency_code: 'usd', amount: usdMajor }] : [],
        })
        if (res.product) {
          onProductVariantsOptionsUpdated(res.product)
        }
        toast.success(t(`已新建变体「${cleanTitle}」`, `Created variant "${cleanTitle}"`))
      } else {
        const usdChanged = canEditUsdInDialog && varUsdInput.trim() !== varInitialUsdInput.trim()
        let nextUsdAmount: number | undefined = undefined
        if (usdChanged && varUsdInput.trim()) {
          const cents = parseMajorToCents(varUsdInput.trim(), { allowZero: false })
          if (cents === null) {
            toast.error(t('请输入合法的正数 USD 标价', 'Enter a valid positive USD price'))
            setSavingVariant(false)
            return
          }
          nextUsdAmount = Number((cents / 100).toFixed(2))
        }

        // P1-1: Only include `manage_inventory` if inventory loaded cleanly AND user explicitly toggled it!
        const manageChanged =
          !isManageInventoryToggleLocked && varManageInventory !== varInitialManageInventory
        const cleanSku = varSku.trim() || null

        const built = buildLosslessVariantUpdatePayload(editingVariant, {
          title: cleanTitle,
          sku: cleanSku,
          ...(manageChanged ? { manage_inventory: varManageInventory } : {}),
          allow_backorder: varAllowBackorder,
          ...(Object.keys(cleanOptions).length > 0 ? { options: cleanOptions } : {}),
          ...(nextUsdAmount !== undefined ? { newBaseUsdAmount: nextUsdAmount } : {}),
        })

        if (!built.ok) {
          toast.error(
            t(
              '该变体包含受保护的多币种或规则价，已阻止覆盖价格',
              'Variant has protected multi-currency or rule prices; price overwrite blocked'
            )
          )
          setSavingVariant(false)
          return
        }

        // P1-A: Snapshot full `(inventory_item_id, required_quantity)` set before disabling tracking,
        // and restore EVERY exact ID & positive quantity (including decimals like 1.5) when re-enabling.
        // NEVER guess `required_quantity: 1` when prior link history is absent!
        if (manageChanged && varInitialManageInventory && !varManageInventory) {
          markPendingVariantInventoryRestore(editingVariant)
        }

        if (manageChanged && !varInitialManageInventory && varManageInventory) {
          const remembered = getRememberedVariantInventoryLinks(editingVariant.id)
          let verifiedRememberedItemsById: Map<string, AdminInventoryItem> | undefined

          if (remembered.length > 0 && canReadInventoryApi) {
            verifiedRememberedItemsById = await phase4CatalogApi.listInventoryItemsByIds(
              remembered.map(l => l.inventory_item_id)
            )
          }

          const restorePlan = resolveVariantInventoryRestorePlan({
            variant: editingVariant,
            rememberedLinks: remembered,
            verifiedRememberedItemsById,
          })

          if (restorePlan.kind === 'block') {
            const blockMsg =
              restorePlan.reason === 'remembered_item_missing'
                ? t(
                    '原关联库存项在服务端已不存在，已阻止自动重绑空库存项。',
                    'Original inventory item no longer exists on server; auto-rebind blocked.'
                  )
                : restorePlan.reason === 'invalid_required_quantity'
                  ? t(
                      '原关联库存项用量无效，已阻止自动重绑。',
                      'Original inventory link required quantity is invalid; auto-rebind blocked.'
                    )
                  : t(
                      '缺少原库存项关联与用量记录，禁止猜测用量 1 自动重绑，请先核实原库存关联。',
                      'Original inventory item ID and required quantity are unconfirmed; guessing quantity 1 is blocked. Verify links before re-enabling.'
                    )
            setVariantFormError(blockMsg)
            toast.error(blockMsg)
            setSavingVariant(false)
            return
          }

          if (restorePlan.kind === 'restore_links') {
            let latestLinkedVariant: Phase4ProductVariant = editingVariant
            for (const link of restorePlan.linksToCreate) {
              const linkRes = await phase4CatalogApi.linkVariantInventoryItem(
                product.id,
                editingVariant.id,
                link
              )
              if (Array.isArray(linkRes.variant?.inventory_items)) {
                latestLinkedVariant = {
                  ...latestLinkedVariant,
                  inventory_items: linkRes.variant.inventory_items,
                }
                setEditingVariant(prev =>
                  prev && prev.id === editingVariant.id
                    ? { ...prev, inventory_items: linkRes.variant!.inventory_items }
                    : prev
                )
              }
            }
            for (const link of restorePlan.linksToUpdate) {
              const linkRes = await phase4CatalogApi.updateVariantInventoryItem(
                product.id,
                editingVariant.id,
                link.inventory_item_id,
                { required_quantity: link.required_quantity }
              )
              if (Array.isArray(linkRes.variant?.inventory_items)) {
                latestLinkedVariant = {
                  ...latestLinkedVariant,
                  inventory_items: linkRes.variant.inventory_items,
                }
                setEditingVariant(prev =>
                  prev && prev.id === editingVariant.id
                    ? { ...prev, inventory_items: linkRes.variant!.inventory_items }
                    : prev
                )
              }
            }

            // Confirm ALL target IDs & exact quantities exist on the variant before enabling tracking!
            const verifyPlan = resolveVariantInventoryRestorePlan({
              variant: latestLinkedVariant,
              rememberedLinks: restorePlan.targetLinks,
            })
            if (verifyPlan.kind !== 'already_linked') {
              const verifyMsg = t(
                '部分库存项关联未完全恢复，已中止开启库存跟踪，请重试补齐全部关联。',
                'Not all target inventory links were confirmed on the variant; aborted enabling tracking. Retry to complete restore.'
              )
              setVariantFormError(verifyMsg)
              toast.error(verifyMsg)
              setSavingVariant(false)
              return
            }
          }
        }

        const res = await phase4CatalogApi.updateProductVariant(
          product.id,
          editingVariant.id,
          built.payload
        )
        if (manageChanged && !varInitialManageInventory && varManageInventory) {
          clearPendingVariantInventoryRestore(editingVariant.id)
        }
        if (res.product) {
          onProductVariantsOptionsUpdated(res.product)
        }
        toast.success(t(`已更新变体「${cleanTitle}」`, `Updated variant "${cleanTitle}"`))
      }

      setVariantDialogOpen(false)
      void loadInventoryData()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('保存变体失败', 'Failed to save variant'))
    } finally {
      setSavingVariant(false)
    }
  }

  const handleConfirmDeleteVariant = async (v: Phase4ProductVariant) => {
    if (!canWrite || deletingVariantId || isPaginationLocked) return
    setDeletingVariantId(v.id)
    try {
      const res = await phase4CatalogApi.deleteProductVariant(product.id, v.id)
      setConfirmDeleteVariantId(null)
      if (res.parent) {
        onProductVariantsOptionsUpdated(res.parent)
      } else {
        await onRequestRefreshOptionsAndVariants()
      }
      void loadInventoryData()
      toast.success(t(`已删除变体「${v.title}」`, `Deleted variant "${v.title}"`))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('删除变体失败', 'Failed to delete variant'))
    } finally {
      setDeletingVariantId(null)
    }
  }

  // ---- Inventory Location Level Stock Adjustment (P0-2 Cross-Instance Serial Queue) ----

  const handleSaveStockQuantity = async (
    variant: Phase4ProductVariant,
    inventoryItem: AdminInventoryItem,
    locationId: string
  ) => {
    if (!permissions.canAdjustInventory || inventoryState.status !== 'loaded') return
    if (isInventoryWriteInFlight(inventoryItem.id, locationId)) return

    const inputKey = `${variant.id}:${locationId}`
    const parsed = parseNonNegativeInventoryQuantity(stockInputs[inputKey] ?? '')
    if (!parsed.ok) {
      const msg =
        parsed.reason === 'negative'
          ? t('库存数量不能为负数', 'Quantity cannot be negative')
          : parsed.reason === 'too_large'
            ? t('库存数量超出上限', 'Quantity exceeds maximum')
            : t('请输入非负整数（如 0、12）', 'Enter a non-negative integer (e.g. 0, 12)')
      setStockErrors(prev => ({ ...prev, [inputKey]: msg }))
      toast.error(msg)
      return
    }

    setStockErrors(prev => {
      const next = { ...prev }
      delete next[inputKey]
      return next
    })

    try {
      const res = await phase4CatalogApi.saveInventoryLocationStock(
        inventoryItem,
        locationId,
        parsed.value,
        canWrite ? { productId: product.id, variant } : undefined
      )
      if (!mountedRef.current) return
      if (!res.inventory_item?.id) {
        void loadInventoryData()
      }
      if (res.stockFlagPending) {
        toast.warning(t('库存已保存，旧缺货标记未清除。', 'Stock saved. The old out-of-stock flag could not be cleared.'))
        return
      }
      toast.success(
        res.mode === 'create'
          ? t(`已初始化仓库库存为 ${parsed.value}`, `Initialized stock quantity to ${parsed.value}`)
          : t(`已更新在库数量为 ${parsed.value}`, `Updated stocked quantity to ${parsed.value}`)
      )
    } catch (err) {
      if (!mountedRef.current) return
      const msg = err instanceof Error ? err.message : t('更新库存失败', 'Failed to update stock')
      setStockErrors(prev => ({ ...prev, [inputKey]: msg }))
      toast.error(msg)
    }
  }

  return (
    <div className="space-y-6" data-testid="variant-inventory-panel">
      {!canWrite && (
        <Alert variant="warning" data-testid="variants-readonly-alert">
          <Lock className="h-4 w-4" />
          <AlertDescription>
            {t(
              '修改规格选项和变体需商品管理权限。库存数量需单独授予库存调整权限。',
              'Product access required to edit options and variants. Stock adjustments require inventory access.'
            )}
          </AlertDescription>
        </Alert>
      )}

      {/* Section 1: Product Options */}
      <div className="rounded-lg border border-border bg-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/50 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm font-semibold text-foreground">
              {t('规格选项', 'Product Options')}
            </span>
            <Badge variant="muted" className="text-[11px] tabular-nums">
              {productOptions.length}
            </Badge>
          </div>
          {canWrite && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={openCreateOption}
              data-testid="add-option-btn"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('新增选项', 'Add Option')}
            </Button>
          )}
        </div>

        {productOptions.length === 0 ? (
          <div className="p-4 text-xs text-muted-foreground">
            {t('暂无规格选项。', 'No product options defined.')}
          </div>
        ) : (
          <div className="divide-y divide-border">
            {productOptions.map(opt => {
              const isConfirming = confirmDeleteOptionId === opt.id
              const isDeleting = deletingOptionId === opt.id
              const isShared = opt.is_exclusive === false
              return (
                <div
                  key={opt.id}
                  data-testid={`product-option-row-${opt.id}`}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium text-foreground">{opt.title}</span>
                      {isShared && (
                        <Badge
                          variant="warning"
                          className="text-[10px] px-1.5 py-0"
                          data-testid={`option-shared-badge-${opt.id}`}
                        >
                          {t('共享规格', 'Shared')}
                        </Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {(opt.values || []).length > 0 ? (
                        (opt.values || []).map(val => (
                          <Badge
                            key={val.id || val.value}
                            variant="secondary"
                            className="text-[11px] font-normal"
                          >
                            {val.value}
                          </Badge>
                        ))
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </div>
                  </div>

                  {canWrite && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      {isConfirming ? (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={Boolean(deletingOptionId)}
                            onClick={() => void handleConfirmDeleteOption(opt)}
                            data-testid={`confirm-delete-option-btn-${opt.id}`}
                          >
                            {isDeleting && <Loader2 className="h-3 w-3 animate-spin" />}
                            {t('确认移除', 'Confirm Remove')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={Boolean(deletingOptionId)}
                            onClick={() => setConfirmDeleteOptionId(null)}
                          >
                            {t('取消', 'Cancel')}
                          </Button>
                        </>
                      ) : (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => openEditOption(opt)}
                            data-testid={`edit-option-btn-${opt.id}`}
                          >
                            <Pencil className="h-3 w-3" />
                            {t('编辑', 'Edit')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => setConfirmDeleteOptionId(opt.id)}
                            data-testid={`delete-option-btn-${opt.id}`}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
                            <span className="sr-only">{t('移除选项', 'Remove option')}</span>
                          </Button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Section 2: Variants & Stock Location Levels */}
      <div className="rounded-lg border border-border bg-card overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/50 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Boxes className="h-4 w-4 text-muted-foreground" />
            <span className="text-sm font-semibold text-foreground">
              {t('变体与现货库存', 'Variants & Stock')}
            </span>
            <Badge
              variant="muted"
              className="text-[11px] tabular-nums"
              data-testid="variant-inventory-count"
            >
              {displayVariants.length}
            </Badge>
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={inventoryState.status === 'loading'}
              onClick={() => void loadInventoryData()}
              data-testid="variant-inventory-refresh-btn"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${inventoryState.status === 'loading' ? 'animate-spin' : ''}`}
              />
              {t('刷新库存', 'Refresh Stock')}
            </Button>
            {canWrite && (
              <Button
                type="button"
                size="sm"
                disabled={isPaginationLocked}
                onClick={openCreateVariant}
                data-testid="add-variant-btn"
              >
                <Plus className="h-3.5 w-3.5" />
                {t('新增变体', 'Add Variant')}
              </Button>
            )}
          </div>
        </div>

        {/* Honest 503 / Pagination Hard-Lock Banner for Inventory & Variants (NEVER render fake 0!) */}
        {inventoryState.status === 'error' && (
          <div className="p-4 border-b border-border">
            <Alert
              variant="destructive"
              data-testid="variant-inventory-load-error"
              data-error-code={inventoryState.errorCode || ''}
            >
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>
                {isPaginationLocked
                  ? t(
                      '变体或库存分页不完整（已锁定全部变体与库存写操作）',
                      'Incomplete Variant/Inventory Pagination (All Variant & Stock Writes Locked)'
                    )
                  : t(
                      '库存数据加载失败（已锁定库存修改与跟踪开关）',
                      'Inventory Load Failed (Stock & Tracking Edits Locked)'
                    )}
              </AlertTitle>
              <AlertDescription className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                <span>{inventoryState.errorMessage}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void loadInventoryData()}
                  data-testid="variant-inventory-retry-btn"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试加载库存', 'Retry Inventory')}
                </Button>
              </AlertDescription>
            </Alert>
          </div>
        )}

        {inventoryState.status === 'loading' && displayVariants.length === 0 ? (
          <div className="space-y-3 p-4" data-testid="variant-inventory-loading">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : displayVariants.length === 0 ? (
          <div className="p-6 text-center text-xs text-muted-foreground">
            {t('暂无商品变体。', 'No product variants yet.')}
          </div>
        ) : (
          <div className="divide-y divide-border">
            {displayVariants.map(v => {
              const isConfirmingDel = confirmDeleteVariantId === v.id
              const isDeleting = deletingVariantId === v.id
              const manageInv = v.manage_inventory !== false
              const invItem =
                inventoryState.status === 'loaded' ? extractVariantPrimaryInventoryItem(v) : null
              const optEntries = Object.entries(extractVariantOptionMap(v, productOptions))

              const locationList: AdminStockLocation[] = (() => {
                const byId = new Map<string, AdminStockLocation>()
                for (const loc of stockLocations) byId.set(loc.id, loc)
                for (const lvl of invItem?.location_levels || []) {
                  if (!byId.has(lvl.location_id)) {
                    byId.set(lvl.location_id, { id: lvl.location_id, name: lvl.location_id })
                  }
                }
                if (byId.size === 0 && defaultLocationId) {
                  byId.set(defaultLocationId, { id: defaultLocationId, name: defaultLocationId })
                }
                return orderLocationsWithDefaultFirst(Array.from(byId.values()), defaultLocationId)
              })()

              return (
                <div
                  key={v.id}
                  data-testid={`variant-inventory-card-${v.id}`}
                  className="p-4 space-y-3"
                >
                  {/* Variant Header Row */}
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-foreground">{v.title}</span>
                        <span className="text-xs font-mono text-muted-foreground">
                          SKU: {v.sku || '—'}
                        </span>
                        {manageInv ? (
                          <Badge variant="outline" className="text-[10px]">
                            {t('跟踪库存', 'Tracked')}
                          </Badge>
                        ) : (
                          <Badge variant="muted" className="text-[10px]">
                            {t('不跟踪库存', 'Not Tracked')}
                          </Badge>
                        )}
                        {v.allow_backorder && (
                          <Badge variant="warning" className="text-[10px]">
                            {t('允许超卖', 'Backorder')}
                          </Badge>
                        )}
                      </div>

                      {optEntries.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {optEntries.map(([k, val]) => (
                            <Badge key={k} variant="secondary" className="text-[11px] font-normal">
                              {k}: {val}
                            </Badge>
                          ))}
                        </div>
                      )}

                      {(v.prices || []).length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {(v.prices || []).map((pr, idx) => (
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

                    {canWrite && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        {isConfirmingDel ? (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={Boolean(deletingVariantId) || isPaginationLocked}
                              onClick={() => void handleConfirmDeleteVariant(v)}
                              data-testid={`confirm-delete-variant-btn-${v.id}`}
                            >
                              {isDeleting && <Loader2 className="h-3 w-3 animate-spin" />}
                              {t('确认删除', 'Confirm Delete')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={Boolean(deletingVariantId)}
                              onClick={() => setConfirmDeleteVariantId(null)}
                            >
                              {t('取消', 'Cancel')}
                            </Button>
                          </>
                        ) : (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isPaginationLocked}
                              onClick={() => openEditVariant(v)}
                              data-testid={`edit-variant-btn-${v.id}`}
                            >
                              <Pencil className="h-3 w-3" />
                              {t('编辑', 'Edit')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={isPaginationLocked}
                              onClick={() => setConfirmDeleteVariantId(v.id)}
                              data-testid={`delete-variant-btn-${v.id}`}
                            >
                              <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
                              <span className="sr-only">{t('删除变体', 'Delete variant')}</span>
                            </Button>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Inventory Location Levels Block */}
                  {manageInv && (
                    <div className="rounded-md border border-border bg-muted/50 p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-1.5 font-medium text-foreground">
                          <Warehouse className="h-3.5 w-3.5 text-muted-foreground" />
                          <span>{t('分仓库存', 'Warehouse Stock')}</span>
                        </div>
                        {invItem?.id && (
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {invItem.id}
                          </span>
                        )}
                      </div>

                      {inventoryState.status === 'loading' ? (
                        <Skeleton className="h-8 w-full" />
                      ) : inventoryState.status === 'error' ? (
                        <div
                          className="text-xs text-red-600"
                          data-testid={`variant-stock-locked-${v.id}`}
                        >
                          {t('库存暂不可用，请先点击上方重试。', 'Stock unavailable; retry above before editing.')}
                        </div>
                      ) : !invItem ? (
                        <div className="text-xs text-muted-foreground">
                          {t('未关联库存项', 'No inventory item linked')}
                        </div>
                      ) : locationList.length === 0 ? (
                        <div className="text-xs text-muted-foreground">
                          {t('暂无可用仓库', 'No stock locations available')}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          {locationList.map(loc => {
                            const level = (invItem.location_levels || []).find(
                              l => l.location_id === loc.id
                            )
                            const inputKey = `${v.id}:${loc.id}`
                            const savingStock = isInventoryWriteInFlight(invItem.id, loc.id)
                            const stockErr = stockErrors[inputKey]
                            const isDefaultLoc = Boolean(
                              defaultLocationId && loc.id === defaultLocationId
                            )

                            return (
                              <div
                                key={loc.id}
                                data-testid={`stock-level-row-${v.id}-${loc.id}`}
                                data-inventory-write-key={makeInventoryWriteKey(invItem.id, loc.id)}
                                className="flex flex-col gap-2 rounded-md border border-border bg-card px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
                              >
                                <div className="min-w-0 space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-xs font-medium text-foreground">
                                      {loc.name}
                                    </span>
                                    {isDefaultLoc && (
                                      <Badge variant="default" className="text-[10px] px-1.5 py-0">
                                        {t('默认仓', 'Default')}
                                      </Badge>
                                    )}
                                    {savingStock && (
                                      <Badge
                                        variant="warning"
                                        className="text-[10px] px-1.5 py-0"
                                        data-testid={`stock-inflight-${v.id}-${loc.id}`}
                                      >
                                        {t('写入中', 'Saving')}
                                      </Badge>
                                    )}
                                  </div>
                                  {level ? (
                                    <div
                                      className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground tabular-nums"
                                      data-testid={`stock-level-stats-${v.id}-${loc.id}`}
                                    >
                                      <span>
                                        {t('在库', 'Stocked')}:{' '}
                                        <strong className="text-foreground">
                                          {level.stocked_quantity}
                                        </strong>
                                      </span>
                                      <span>
                                        {t('预占', 'Reserved')}:{' '}
                                        <strong className="text-foreground">
                                          {level.reserved_quantity}
                                        </strong>
                                      </span>
                                      <span>
                                        {t('可用', 'Available')}:{' '}
                                        <strong className="text-foreground">
                                          {level.available_quantity}
                                        </strong>
                                      </span>
                                    </div>
                                  ) : (
                                    <div
                                      className="text-[11px] text-amber-700 dark:text-amber-400"
                                      data-testid={`stock-level-uninitialized-${v.id}-${loc.id}`}
                                    >
                                      {t('未建库位', 'Not initialized at this location')}
                                    </div>
                                  )}
                                  {stockErr && (
                                    <p
                                      className="text-[11px] text-red-600"
                                      data-testid={`stock-qty-error-${v.id}-${loc.id}`}
                                    >
                                      {stockErr}
                                    </p>
                                  )}
                                </div>

                                {permissions.canAdjustInventory && (
                                  <div className="flex items-center gap-2 shrink-0">
                                    <Input
                                      type="text"
                                      inputMode="numeric"
                                      value={stockInputs[inputKey] ?? ''}
                                      onChange={e => {
                                        const val = e.target.value
                                        setStockInputs(prev => ({ ...prev, [inputKey]: val }))
                                        if (stockErrors[inputKey]) {
                                          setStockErrors(prev => {
                                            const next = { ...prev }
                                            delete next[inputKey]
                                            return next
                                          })
                                        }
                                      }}
                                      placeholder="0"
                                      disabled={savingStock}
                                      className="h-8 w-24 text-xs tabular-nums"
                                      data-testid={`stock-qty-input-${v.id}-${loc.id}`}
                                    />
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      disabled={savingStock}
                                      onClick={() => void handleSaveStockQuantity(v, invItem, loc.id)}
                                      data-testid={`stock-qty-save-${v.id}-${loc.id}`}
                                    >
                                      {savingStock && <Loader2 className="h-3 w-3 animate-spin" />}
                                      {level ? t('更新库存', 'Save Stock') : t('建库位', 'Init Stock')}
                                    </Button>
                                  </div>
                                )}
                              </div>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* Option Create / Edit Dialog (Item 909: Combobox Multi-Select Pill, solid monochrome) */}
      <Dialog open={optionDialogOpen} onOpenChange={setOptionDialogOpen}>
        <DialogContent
          className="max-w-lg bg-white border-stone-200 dark:bg-zinc-950 dark:border-zinc-800"
          data-testid="option-form-dialog"
        >
          <DialogHeader>
            <DialogTitle>
              {editingOption ? t('编辑规格选项', 'Edit Product Option') : t('新增规格选项', 'Add Product Option')}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={e => void handleSaveOption(e)} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="opt-title-input">{t('选项名称 *', 'Option Title *')}</Label>
              <Input
                id="opt-title-input"
                value={optTitleInput}
                onChange={e => setOptTitleInput(e.target.value)}
                placeholder={t('例如：Material / Length / Color', 'e.g. Material / Length / Color')}
                disabled={savingOption || isEditingSharedOption}
                required
                className="bg-white border-stone-300 focus-visible:border-[#0b0b0b] dark:bg-zinc-950 dark:border-zinc-700"
                data-testid="option-form-title-input"
              />
              {isEditingSharedOption && (
                <p
                  className="text-xs text-amber-700 dark:text-amber-400"
                  data-testid="option-shared-rename-locked"
                >
                  {t(
                    '共享规格不支持跨商品改名，仅可维护本商品选项值或解绑。',
                    'Shared option cannot be renamed globally; edit values or unlink for this product only.'
                  )}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label>{t('选项值 *', 'Option Values *')}</Label>
              <OptionValuesCombobox
                mode={editingOption ? 'edit' : 'create'}
                pills={optPills}
                onPillsChange={setOptPills}
                suggestions={optSuggestions}
                suggestionsLoading={optSuggestionsLoading}
                disabled={savingOption}
                optionTitle={isEditingSharedOption && editingOption ? editingOption.title : optTitleInput}
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setOptionDialogOpen(false)}
                disabled={savingOption}
              >
                {t('取消', 'Cancel')}
              </Button>
              <Button
                type="submit"
                disabled={savingOption || optPills.length === 0}
                className="bg-[#0b0b0b] text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-[#0b0b0b] dark:hover:bg-zinc-200"
                data-testid="option-form-submit-btn"
              >
                {savingOption && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {editingOption ? t('保存选项', 'Save Option') : t('创建选项', 'Create Option')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Variant Create / Edit Dialog */}
      <Dialog open={variantDialogOpen} onOpenChange={setVariantDialogOpen}>
        <DialogContent className="max-w-lg bg-background" data-testid="variant-form-dialog">
          <DialogHeader>
            <DialogTitle>
              {editingVariant ? t('编辑商品变体', 'Edit Product Variant') : t('新增商品变体', 'Add Product Variant')}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={e => void handleSaveVariant(e)} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="var-title-input">{t('变体名称 *', 'Variant Title *')}</Label>
                <Input
                  id="var-title-input"
                  value={varTitle}
                  onChange={e => setVarTitle(e.target.value)}
                  placeholder="18 inch / 14K Gold"
                  disabled={savingVariant}
                  required
                  data-testid="variant-form-title-input"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="var-sku-input">SKU</Label>
                <Input
                  id="var-sku-input"
                  value={varSku}
                  onChange={e => setVarSku(e.target.value)}
                  placeholder="CHAIN-18IN-14K"
                  className="font-mono text-xs"
                  disabled={savingVariant}
                  data-testid="variant-form-sku-input"
                />
              </div>
            </div>

            {productOptions.length > 0 && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {productOptions.map(opt => {
                  const vals = (opt.values || []).map(v => v.value).filter(Boolean)
                  const currentVal = varOptions[opt.title] || ''
                  return (
                    <div key={opt.id} className="space-y-1.5">
                      <Label>{opt.title} *</Label>
                      {vals.length > 0 ? (
                        <Select
                          value={currentVal}
                          onValueChange={val =>
                            setVarOptions(prev => ({ ...prev, [opt.title]: val }))
                          }
                          disabled={savingVariant}
                        >
                          <SelectTrigger data-testid={`variant-form-option-${opt.title}`}>
                            <SelectValue placeholder={t('请选择', 'Select value')} />
                          </SelectTrigger>
                          <SelectContent>
                            {vals.map(v => (
                              <SelectItem key={v} value={v}>
                                {v}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Input
                          value={currentVal}
                          onChange={e =>
                            setVarOptions(prev => ({ ...prev, [opt.title]: e.target.value }))
                          }
                          disabled={savingVariant}
                          data-testid={`variant-form-option-${opt.title}`}
                        />
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="var-usd-input">
                {t('基础美元价 (USD)', 'Base USD Price (USD)')}
              </Label>
              {canEditUsdInDialog ? (
                <Input
                  id="var-usd-input"
                  type="text"
                  inputMode="decimal"
                  className="tabular-nums"
                  value={varUsdInput}
                  onChange={e => setVarUsdInput(e.target.value)}
                  placeholder="299.00"
                  disabled={savingVariant}
                  data-testid="variant-form-usd-input"
                />
              ) : (
                <div
                  className="rounded-md border border-border bg-muted/50 px-3 py-2 text-xs text-muted-foreground"
                  data-testid="variant-form-usd-locked"
                >
                  {t(
                    '该变体含非美元/规则价或多条 USD 价，已锁定价格字段（保存基础信息不会改动原有价格）。',
                    'Non-USD, rule, or ambiguous USD prices detected; price field locked (saving metadata preserves existing prices).'
                  )}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2.5">
                  <Label htmlFor="var-manage-inv" className="text-xs cursor-pointer">
                    {t('跟踪库存', 'Manage Inventory')}
                  </Label>
                  <Switch
                    id="var-manage-inv"
                    checked={varManageInventory}
                    disabled={savingVariant || isManageInventoryToggleLocked}
                    onCheckedChange={setVarManageInventory}
                    data-testid="variant-form-manage-inventory-switch"
                  />
                </div>
                <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/50 px-3 py-2.5">
                  <Label htmlFor="var-backorder" className="text-xs cursor-pointer">
                    {t('缺货允许下单', 'Allow Backorder')}
                  </Label>
                  <Switch
                    id="var-backorder"
                    checked={varAllowBackorder}
                    disabled={savingVariant}
                    onCheckedChange={setVarAllowBackorder}
                    data-testid="variant-form-allow-backorder-switch"
                  />
                </div>
              </div>
              {isManageInventoryToggleLocked && (
                <p
                  className="text-xs text-red-600"
                  data-testid="variant-form-manage-inventory-locked"
                >
                  {t(
                    '库存加载未就绪或失败，已锁定库存跟踪开关以防误解绑 SKU。',
                    'Inventory unavailable; inventory tracking switch is locked to protect SKU links.'
                  )}
                </p>
              )}
              {variantFormError && (
                <Alert variant="destructive" data-testid="variant-form-restore-blocked-error">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription className="text-xs">{variantFormError}</AlertDescription>
                </Alert>
              )}
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setVariantDialogOpen(false)}
                disabled={savingVariant}
              >
                {t('取消', 'Cancel')}
              </Button>
              <Button
                type="submit"
                disabled={savingVariant || isPaginationLocked}
                data-testid="variant-form-submit-btn"
              >
                {savingVariant && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {editingVariant ? t('保存变体', 'Save Variant') : t('创建变体', 'Create Variant')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  )
}
