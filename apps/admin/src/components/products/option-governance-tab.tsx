'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowUp,
  Check,
  GitMerge,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react'
import type {
  ProductOptionGovernanceGroup,
  ProductOptionGovernanceResponse,
  ProductOptionGovernanceValue,
  ProductOptionLibraryDocument,
} from '@d4u/contracts/product-options'
import { useAdminI18n } from '@/lib/i18n'
import {
  addStandardOptionGroup,
  filterGovernanceValues,
  moveStandardOptionValueOrder,
  normalizeOptionTitleKey,
  setStandardOptionValueStatus,
  upsertStandardOptionValue,
} from '@/lib/option-governance'
import { phase4CatalogApi } from '@/lib/phase4-catalog-api'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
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
import { OptionMergeDialog } from './option-merge-dialog'
import { OptionProductsDialog } from './option-products-dialog'

interface OptionGovernanceTabProps {
  onOpenProduct: (productId: string) => void
  onGroupCountChange?: (count: number) => void
}

export function OptionGovernanceTab({
  onOpenProduct,
  onGroupCountChange,
}: OptionGovernanceTabProps) {
  const { t } = useAdminI18n()
  const { permissions } = useStaffSession()
  const canWrite = permissions.canWriteNativeProducts

  const [loading, setLoading] = React.useState(true)
  const [savingLibrary, setSavingLibrary] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)
  const [data, setData] = React.useState<ProductOptionGovernanceResponse | null>(null)

  const [selectedGroupKey, setSelectedGroupKey] = React.useState<string>('')
  const [groupSearch, setGroupSearch] = React.useState('')
  const [valueSearch, setValueSearch] = React.useState('')
  const [onlyDirty, setOnlyDirty] = React.useState(false)
  const [selectedValues, setSelectedValues] = React.useState<string[]>([])

  // Inline add standard value
  const [newStandardValue, setNewStandardValue] = React.useState('')

  // Add standard group modal
  const [addGroupOpen, setAddGroupOpen] = React.useState(false)
  const [newGroupTitle, setNewGroupTitle] = React.useState('')
  const [newGroupValuesText, setNewGroupValuesText] = React.useState('')

  // Linked products modal
  const [productsDialog, setProductsDialog] = React.useState<{
    open: boolean
    title: string
    value: string
  }>({ open: false, title: '', value: '' })

  // Merge dialog
  const [mergeDialog, setMergeDialog] = React.useState<{
    open: boolean
    fromValues: string[]
  }>({ open: false, fromValues: [] })

  const reqSeqRef = React.useRef(0)

  const loadGovernance = React.useCallback(async () => {
    const seq = ++reqSeqRef.current
    setLoading(true)
    setError(null)
    try {
      const res = await phase4CatalogApi.getOptionGovernance()
      if (seq !== reqSeqRef.current) return
      setData(res)
      onGroupCountChange?.(res.groups.length)
      setSelectedGroupKey(prev => {
        if (prev && res.groups.some(g => g.normalized_title === prev)) {
          return prev
        }
        return res.groups[0]?.normalized_title ?? ''
      })
    } catch (err) {
      if (seq !== reqSeqRef.current) return
      setError(
        err instanceof Error
          ? err.message
          : t('加载规格治理数据失败，请稍后重试', 'Failed to load option governance data')
      )
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false)
      }
    }
  }, [onGroupCountChange, t])

  React.useEffect(() => {
    void loadGovernance()
  }, [loadGovernance])

  const filteredGroups = React.useMemo(() => {
    const list = data?.groups ?? []
    const q = groupSearch.trim().toLowerCase()
    if (!q) return list
    return list.filter(g => g.title.toLowerCase().includes(q))
  }, [data, groupSearch])

  const activeGroup: ProductOptionGovernanceGroup | null = React.useMemo(() => {
    if (!data?.groups.length) return null
    return (
      data.groups.find(g => g.normalized_title === selectedGroupKey) ??
      filteredGroups[0] ??
      data.groups[0] ??
      null
    )
  }, [data, selectedGroupKey, filteredGroups])

  // Clear checked rows when switching group
  React.useEffect(() => {
    setSelectedValues([])
    setNewStandardValue('')
  }, [activeGroup?.normalized_title])

  const visibleValues = React.useMemo(() => {
    if (!activeGroup) return []
    return filterGovernanceValues(activeGroup.values, {
      query: valueSearch,
      onlyDirty,
    })
  }, [activeGroup, valueSearch, onlyDirty])

  const activeStandardValues = React.useMemo(
    () => (activeGroup?.values ?? []).filter(v => v.is_standard),
    [activeGroup]
  )

  const persistLibrary = React.useCallback(
    async (nextLibrary: ProductOptionLibraryDocument, successMessage: string, focusGroupTitle?: string) => {
      if (!data || savingLibrary || !canWrite) return false
      setSavingLibrary(true)
      try {
        await phase4CatalogApi.saveOptionLibrary({
          expected_revision: data.revision,
          library: nextLibrary,
        })
        toast.success(successMessage)
        if (focusGroupTitle) {
          setSelectedGroupKey(normalizeOptionTitleKey(focusGroupTitle))
        }
        await loadGovernance()
        return true
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : t('保存标准规格库失败，请刷新后重试', 'Failed to save standard option library')
        toast.error(msg)
        return false
      } finally {
        setSavingLibrary(false)
      }
    },
    [data, savingLibrary, canWrite, loadGovernance, t]
  )

  const handleAddStandardGroup = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!data || !canWrite) return
    const initialValues = newGroupValuesText
      .split(/[\n,，]+/)
      .map(s => s.trim())
      .filter(Boolean)

    const mutated = addStandardOptionGroup(data.library, newGroupTitle, initialValues)
    if (!mutated.ok) {
      if (mutated.reason === 'empty_title') {
        toast.error(t('请输入标准规格组名称', 'Please enter an option group name'))
      } else if (mutated.reason === 'duplicate_group') {
        toast.error(
          t(
            `规格组「${mutated.conflictValue}」已在标准规格库中`,
            `Option group "${mutated.conflictValue}" already exists`
          )
        )
      } else if (mutated.reason === 'duplicate_value') {
        toast.error(
          t(
            `预设选项值中存在重复项「${mutated.conflictValue}」`,
            `Duplicate preset value "${mutated.conflictValue}"`
          )
        )
      } else {
        toast.error(t('包含无效的选项值，请检查输入', 'Contains invalid option value'))
      }
      return
    }

    const saved = await persistLibrary(
      mutated.library,
      t(`已新增标准规格组「${newGroupTitle.trim()}」`, `Added standard group "${newGroupTitle.trim()}"`),
      newGroupTitle.trim()
    )
    if (saved) {
      setAddGroupOpen(false)
      setNewGroupTitle('')
      setNewGroupValuesText('')
    }
  }

  const handleAddStandardValue = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!data || !activeGroup || !canWrite) return
    const clean = newStandardValue.trim()
    const mutated = upsertStandardOptionValue(data.library, activeGroup.title, clean)
    if (!mutated.ok) {
      if (mutated.reason === 'empty_value') {
        toast.error(t('请输入要新增的标准选项值', 'Please enter a standard option value'))
      } else if (mutated.reason === 'duplicate_value') {
        toast.error(
          t(
            `标准规格库中已存在近似写法「${mutated.conflictValue}」`,
            `Similar standard value "${mutated.conflictValue}" already exists`
          )
        )
      } else {
        toast.error(t('选项值无效，请包含字母、数字或中文字符', 'Invalid option value'))
      }
      return
    }

    const saved = await persistLibrary(
      mutated.library,
      t(`已添加标准值「${clean}」`, `Added standard value "${clean}"`)
    )
    if (saved) {
      setNewStandardValue('')
    }
  }

  const handlePromoteToStandard = async (item: ProductOptionGovernanceValue) => {
    if (!data || !activeGroup || !canWrite) return
    const mutated = upsertStandardOptionValue(data.library, activeGroup.title, item.value)
    if (!mutated.ok) {
      if (mutated.reason === 'duplicate_value') {
        toast.error(
          t(
            `该规格组已有近似标准值「${mutated.conflictValue}」，请使用「合并为…」统一写法`,
            `A similar standard "${mutated.conflictValue}" already exists. Use Merge instead.`
          )
        )
      } else {
        toast.error(t('设为标准失败', 'Failed to promote to standard'))
      }
      return
    }
    await persistLibrary(
      mutated.library,
      t(`已将「${item.value}」设为标准选项值`, `Marked "${item.value}" as standard`)
    )
  }

  const handleToggleArchive = async (
    item: ProductOptionGovernanceValue,
    nextStatus: 'active' | 'archived'
  ) => {
    if (!data || !activeGroup || !canWrite) return
    const mutated = setStandardOptionValueStatus(
      data.library,
      activeGroup.title,
      item.value,
      nextStatus
    )
    if (!mutated.ok) return
    await persistLibrary(
      mutated.library,
      nextStatus === 'archived'
        ? t(`已归档标准值「${item.value}」`, `Archived "${item.value}"`)
        : t(`已恢复标准值「${item.value}」`, `Restored "${item.value}"`)
    )
  }

  const handleMoveOrder = async (
    item: ProductOptionGovernanceValue,
    direction: 'up' | 'down'
  ) => {
    if (!data || !activeGroup || !canWrite) return
    const mutated = moveStandardOptionValueOrder(
      data.library,
      activeGroup.title,
      item.value,
      direction
    )
    if (!mutated.ok) return
    await persistLibrary(
      mutated.library,
      t('已更新标准选项排序', 'Updated standard value order')
    )
  }

  const toggleSelectValue = (val: string, checked: boolean) => {
    setSelectedValues(prev => {
      if (checked) {
        return prev.includes(val) ? prev : [...prev, val]
      }
      return prev.filter(v => v !== val)
    })
  }

  const allVisibleSelected =
    visibleValues.length > 0 && visibleValues.every(v => selectedValues.includes(v.value))

  if (loading && !data) {
    return (
      <div className="space-y-4" data-testid="option-governance-loading">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[1, 2, 3, 4].map(i => (
            <Skeleton key={i} className="h-20 w-full rounded-lg" />
          ))}
        </div>
        <div className="grid gap-4 lg:grid-cols-[260px_1fr]">
          <Skeleton className="h-80 w-full rounded-lg" />
          <Skeleton className="h-80 w-full rounded-lg" />
        </div>
      </div>
    )
  }

  if (error && !data) {
    return (
      <Alert variant="destructive" data-testid="option-governance-error">
        <AlertTriangle className="h-4 w-4" />
        <AlertTitle>{t('规格管理加载失败', 'Failed to load Options Governance')}</AlertTitle>
        <AlertDescription className="mt-2 flex items-center justify-between gap-3">
          <span>{error}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void loadGovernance()}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            {t('重试', 'Retry')}
          </Button>
        </AlertDescription>
      </Alert>
    )
  }

  const summary = data?.summary ?? {
    group_count: 0,
    value_count: 0,
    standard_value_count: 0,
    dirty_cluster_count: 0,
    dirty_value_count: 0,
    unstandardized_value_count: 0,
  }

  return (
    <div className="space-y-4" data-testid="option-governance-tab">
      {/* Top KPI Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card className="border-stone-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
          <CardContent className="p-4">
            <div className="text-xs text-stone-500 dark:text-zinc-400">
              {t('全店规格组', 'Option Groups')}
            </div>
            <div
              className="mt-1 text-2xl font-semibold tabular-nums text-[#0b0b0b] dark:text-zinc-100"
              data-testid="option-governance-stat-groups"
            >
              {summary.group_count}
            </div>
          </CardContent>
        </Card>
        <Card className="border-stone-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
          <CardContent className="p-4">
            <div className="text-xs text-stone-500 dark:text-zinc-400">
              {t('已启用标准值', 'Active Standard Values')}
            </div>
            <div
              className="mt-1 text-2xl font-semibold tabular-nums text-[#0b0b0b] dark:text-zinc-100"
              data-testid="option-governance-stat-standards"
            >
              {summary.standard_value_count}
            </div>
          </CardContent>
        </Card>
        <Card className="border-stone-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
          <CardContent className="p-4">
            <div className="text-xs text-stone-500 dark:text-zinc-400">
              {t('疑似待合并脏词', 'Duplicate / Dirty Values')}
            </div>
            <div
              className="mt-1 text-2xl font-semibold tabular-nums text-[#0b0b0b] dark:text-zinc-100"
              data-testid="option-governance-stat-dirty"
            >
              {summary.dirty_value_count}
            </div>
          </CardContent>
        </Card>
        <Card className="border-stone-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
          <CardContent className="p-4">
            <div className="text-xs text-stone-500 dark:text-zinc-400">
              {t('仅商品在用（未入标准库）', 'In-Use Only (Not Standardized)')}
            </div>
            <div
              className="mt-1 text-2xl font-semibold tabular-nums text-[#0b0b0b] dark:text-zinc-100"
              data-testid="option-governance-stat-unstandardized"
            >
              {summary.unstandardized_value_count}
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Main Split Workspace */}
      <div className="grid gap-4 lg:grid-cols-[270px_1fr]">
        {/* Left: Option Groups List */}
        <Card className="border-stone-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
          <CardContent className="p-3.5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-sm font-semibold text-[#0b0b0b] dark:text-zinc-100">
                <SlidersHorizontal className="h-4 w-4" />
                <span>{t('规格组', 'Option Groups')}</span>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 w-7 p-0"
                  disabled={loading}
                  onClick={() => void loadGovernance()}
                  title={t('刷新规格统计', 'Refresh')}
                  data-testid="option-governance-refresh-btn"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                </Button>
                {canWrite && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 border-stone-300 px-2 text-xs hover:bg-[#0b0b0b] hover:text-white dark:border-zinc-700"
                    onClick={() => setAddGroupOpen(true)}
                    data-testid="option-add-group-btn"
                  >
                    <Plus className="mr-1 h-3.5 w-3.5" />
                    {t('新增规格组', 'New Group')}
                  </Button>
                )}
              </div>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" />
              <Input
                value={groupSearch}
                onChange={e => setGroupSearch(e.target.value)}
                placeholder={t('筛选规格组…', 'Filter groups…')}
                className="h-8 border-stone-200 bg-white pl-8 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                data-testid="option-group-search-input"
              />
            </div>

            <div className="space-y-1" data-testid="option-group-list">
              {filteredGroups.length === 0 ? (
                <div className="rounded-md border border-stone-200 bg-stone-50 px-3 py-6 text-center text-xs text-stone-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
                  {t('暂无规格组，可点击上方「新增规格组」预设标准规格。', 'No option groups yet.')}
                </div>
              ) : (
                filteredGroups.map(group => {
                  const isSelected = activeGroup?.normalized_title === group.normalized_title
                  return (
                    <button
                      key={group.normalized_title}
                      type="button"
                      onClick={() => setSelectedGroupKey(group.normalized_title)}
                      data-testid={`option-group-item-${group.title}`}
                      className={`w-full rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                        isSelected
                          ? 'border-[#0b0b0b] bg-[#0b0b0b] text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-[#0b0b0b]'
                          : 'border-transparent bg-white text-[#0b0b0b] hover:border-stone-200 hover:bg-stone-50 dark:bg-zinc-950 dark:text-zinc-100 dark:hover:border-zinc-800 dark:hover:bg-zinc-900'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-semibold">{group.title}</span>
                        {group.dirty_value_count > 0 && (
                          <span
                            className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
                              isSelected
                                ? 'bg-white/20 text-white dark:bg-black/15 dark:text-[#0b0b0b]'
                                : 'bg-stone-200 text-[#0b0b0b] dark:bg-zinc-800 dark:text-zinc-100'
                            }`}
                            data-testid={`option-group-dirty-badge-${group.title}`}
                          >
                            {t(`${group.dirty_value_count} 待合并`, `${group.dirty_value_count} to merge`)}
                          </span>
                        )}
                      </div>
                      <div
                        className={`mt-1 flex items-center justify-between gap-2 text-[11px] tabular-nums ${
                          isSelected
                            ? 'text-stone-300 dark:text-zinc-600'
                            : 'text-stone-500 dark:text-zinc-400'
                        }`}
                      >
                        <span>
                          {t(
                            `${group.value_count} 个值 · ${group.product_count} 件商品`,
                            `${group.value_count} values · ${group.product_count} products`
                          )}
                        </span>
                        {group.system_sensitive && (
                          <span
                            className={`shrink-0 rounded px-1 py-0.2 text-[10px] ${
                              isSelected
                                ? 'bg-white/15 text-white dark:bg-black/10 dark:text-[#0b0b0b]'
                                : 'border border-stone-300 text-stone-600 dark:border-zinc-700 dark:text-zinc-300'
                            }`}
                          >
                            {group.system_sensitivity_kind === 'payment_type'
                              ? t('系统规则', 'System')
                              : t('展示关联', 'Display')}
                          </span>
                        )}
                      </div>
                    </button>
                  )
                })
              )}
            </div>
          </CardContent>
        </Card>

        {/* Right: Selected Option Group Governance Workspace */}
        <Card className="border-stone-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
          <CardContent className="p-4 space-y-4">
            {!activeGroup ? (
              <div className="py-16 text-center text-sm text-stone-500 dark:text-zinc-400">
                {t('请从左侧选择一个规格组开始治理。', 'Select an option group from the left.')}
              </div>
            ) : (
              <>
                {/* Group Header */}
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-stone-200 pb-3 dark:border-zinc-800">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2
                        className="text-base font-semibold text-[#0b0b0b] dark:text-zinc-100"
                        data-testid="option-active-group-title"
                      >
                        {activeGroup.title}
                      </h2>
                      {activeGroup.in_library && (
                        <Badge className="bg-[#0b0b0b] text-[10px] text-white dark:bg-zinc-100 dark:text-[#0b0b0b]">
                          {t('标准规格组', 'Standard Group')}
                        </Badge>
                      )}
                      {activeGroup.system_sensitive && (
                        <Badge
                          variant="outline"
                          className="border-stone-300 text-[10px] text-stone-700 dark:border-zinc-700 dark:text-zinc-300"
                          data-testid="option-group-sensitive-badge"
                        >
                          <ShieldAlert className="mr-1 h-3 w-3" />
                          {activeGroup.system_sensitivity_kind === 'payment_type'
                            ? t('系统规则关联', 'System Rule Linked')
                            : t('官网展示关联', 'Storefront Display Linked')}
                        </Badge>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-stone-500 dark:text-zinc-400">
                      {t(
                        `共 ${activeGroup.value_count} 个选项值（标准 ${activeGroup.standard_value_count} 个），关联 ${activeGroup.product_count} 件商品、${activeGroup.variant_count} 个变体。`,
                        `${activeGroup.value_count} values (${activeGroup.standard_value_count} standard) across ${activeGroup.product_count} products and ${activeGroup.variant_count} variants.`
                      )}
                    </p>
                  </div>

                  {/* Quick inline add standard value */}
                  {canWrite && (
                    <form
                      onSubmit={handleAddStandardValue}
                      className="flex items-center gap-2"
                      data-testid="option-add-standard-value-form"
                    >
                      <Input
                        value={newStandardValue}
                        onChange={e => setNewStandardValue(e.target.value)}
                        placeholder={t('输入新标准值…', 'Add standard value…')}
                        className="h-8 w-44 border-stone-300 bg-white text-xs dark:border-zinc-700 dark:bg-zinc-950"
                        data-testid="option-new-standard-value-input"
                      />
                      <Button
                        type="submit"
                        size="sm"
                        disabled={savingLibrary}
                        className="h-8 bg-[#0b0b0b] px-3 text-xs text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-[#0b0b0b]"
                        data-testid="option-add-standard-value-btn"
                      >
                        {savingLibrary ? (
                          <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Plus className="mr-1 h-3.5 w-3.5" />
                        )}
                        {t('新增标准值', 'Add Standard')}
                      </Button>
                    </form>
                  )}
                </div>

                {/* System rule notice */}
                {activeGroup.system_sensitive && activeGroup.system_sensitivity_note && (
                  <div
                    className="flex items-start gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-xs text-stone-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
                    data-testid="option-group-sensitive-note"
                  >
                    <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-stone-600 dark:text-zinc-400" />
                    <span>{activeGroup.system_sensitivity_note}</span>
                  </div>
                )}

                {/* Filter & Batch Merge Toolbar */}
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative w-56">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-stone-400" />
                      <Input
                        value={valueSearch}
                        onChange={e => setValueSearch(e.target.value)}
                        placeholder={t('搜索选项值或别名…', 'Search option values…')}
                        className="h-8 border-stone-200 bg-white pl-8 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                        data-testid="option-value-search-input"
                      />
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant={onlyDirty ? 'default' : 'outline'}
                      onClick={() => setOnlyDirty(prev => !prev)}
                      className={
                        onlyDirty
                          ? 'h-8 bg-[#0b0b0b] text-xs text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-[#0b0b0b]'
                          : 'h-8 border-stone-300 text-xs text-stone-700 hover:bg-stone-50 dark:border-zinc-700 dark:text-zinc-300'
                      }
                      data-testid="option-filter-dirty-btn"
                    >
                      <Sparkles className="mr-1.5 h-3.5 w-3.5" />
                      {t('仅看疑似待合并脏词', 'Dirty / Duplicates Only')}
                      {activeGroup.dirty_value_count > 0 && (
                        <span className="ml-1.5 rounded-full bg-white/20 px-1.5 py-0 text-[10px] tabular-nums">
                          {activeGroup.dirty_value_count}
                        </span>
                      )}
                    </Button>
                  </div>

                  {canWrite && selectedValues.length > 0 && (
                    <div
                      className="flex items-center gap-2 rounded-lg border border-stone-300 bg-stone-50 px-2.5 py-1 dark:border-zinc-700 dark:bg-zinc-900"
                      data-testid="option-batch-merge-bar"
                    >
                      <span className="text-xs font-medium text-[#0b0b0b] dark:text-zinc-100">
                        {t(`已勾选 ${selectedValues.length} 项`, `${selectedValues.length} selected`)}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 bg-[#0b0b0b] px-2.5 text-xs text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-[#0b0b0b]"
                        onClick={() =>
                          setMergeDialog({ open: true, fromValues: [...selectedValues] })
                        }
                        data-testid="option-batch-merge-btn"
                      >
                        <GitMerge className="mr-1 h-3.5 w-3.5" />
                        {t('批量合并为…', 'Merge Selected…')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs text-stone-600"
                        onClick={() => setSelectedValues([])}
                      >
                        {t('取消', 'Clear')}
                      </Button>
                    </div>
                  )}
                </div>

                {/* Values Table */}
                <div className="rounded-lg border border-stone-200 dark:border-zinc-800">
                  <Table>
                    <TableHeader>
                      <TableRow className="border-stone-200 bg-stone-50/70 hover:bg-stone-50/70 dark:border-zinc-800 dark:bg-zinc-900/60">
                        {canWrite && (
                          <TableHead className="w-10">
                            <Checkbox
                              checked={allVisibleSelected}
                              onCheckedChange={checked => {
                                if (checked === true) {
                                  setSelectedValues(visibleValues.map(v => v.value))
                                } else {
                                  setSelectedValues([])
                                }
                              }}
                              aria-label={t('全选当前选项值', 'Select all visible values')}
                              data-testid="option-select-all-checkbox"
                            />
                          </TableHead>
                        )}
                        <TableHead className="text-xs font-medium text-stone-600 dark:text-zinc-400">
                          {t('选项值', 'Option Value')}
                        </TableHead>
                        <TableHead className="w-28 text-xs font-medium text-stone-600 dark:text-zinc-400">
                          {t('状态', 'Status')}
                        </TableHead>
                        <TableHead className="w-24 text-right text-xs font-medium text-stone-600 dark:text-zinc-400">
                          {t('关联商品', 'Products')}
                        </TableHead>
                        <TableHead className="w-24 text-right text-xs font-medium text-stone-600 dark:text-zinc-400">
                          {t('关联变体', 'Variants')}
                        </TableHead>
                        <TableHead className="w-64 text-right text-xs font-medium text-stone-600 dark:text-zinc-400">
                          {t('操作', 'Actions')}
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {visibleValues.length === 0 ? (
                        <TableRow>
                          <TableCell
                            colSpan={canWrite ? 6 : 5}
                            className="py-10 text-center text-xs text-stone-500 dark:text-zinc-400"
                          >
                            {onlyDirty
                              ? t('当前规格组下没有疑似待合并的重复拼写。', 'No duplicate or dirty spellings detected in this group.')
                              : t('没有匹配的选项值。', 'No matching option values.')}
                          </TableCell>
                        </TableRow>
                      ) : (
                        visibleValues.map(item => {
                          const isChecked = selectedValues.includes(item.value)
                          const stdPos = item.is_standard
                            ? activeStandardValues.findIndex(v => v.value === item.value)
                            : -1
                          return (
                            <TableRow
                              key={item.value}
                              className="border-stone-200 hover:bg-stone-50/70 dark:border-zinc-800 dark:hover:bg-zinc-900/50"
                              data-testid={`option-value-row-${item.value}`}
                            >
                              {canWrite && (
                                <TableCell>
                                  <Checkbox
                                    checked={isChecked}
                                    onCheckedChange={checked =>
                                      toggleSelectValue(item.value, checked === true)
                                    }
                                    aria-label={t(`选择 ${item.value}`, `Select ${item.value}`)}
                                    data-testid={`option-value-checkbox-${item.value}`}
                                  />
                                </TableCell>
                              )}
                              <TableCell className="py-2.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-sm font-medium text-[#0b0b0b] dark:text-zinc-100">
                                    {item.value}
                                  </span>
                                  {item.is_dirty_candidate && (
                                    <span
                                      className="rounded border border-stone-300 bg-stone-100 px-1.5 py-0.5 text-[10px] text-stone-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300"
                                      data-testid={`option-dirty-hint-${item.value}`}
                                    >
                                      {item.is_plural_similar
                                        ? t(
                                            `单复数近似 · 建议合并为「${item.cluster_canonical}」`,
                                            `Plural match · suggest "${item.cluster_canonical}"`
                                          )
                                        : t(
                                            `疑似重复 · 建议合并为「${item.cluster_canonical}」`,
                                            `Duplicate · suggest "${item.cluster_canonical}"`
                                          )}
                                    </span>
                                  )}
                                  {item.has_shared_option_usage && (
                                    <span className="rounded border border-stone-200 px-1.5 py-0.5 text-[10px] text-stone-500 dark:border-zinc-800 dark:text-zinc-400">
                                      {t('含共享规格', 'Shared option')}
                                    </span>
                                  )}
                                </div>
                                {item.aliases.length > 0 && (
                                  <div className="mt-0.5 text-[11px] text-stone-500 dark:text-zinc-400">
                                    {t(
                                      `历史归并别名：${item.aliases.slice(0, 4).join('、')}${item.aliases.length > 4 ? '…' : ''}`,
                                      `Merged aliases: ${item.aliases.slice(0, 4).join(', ')}${item.aliases.length > 4 ? '…' : ''}`
                                    )}
                                  </div>
                                )}
                              </TableCell>
                              <TableCell>
                                {item.is_standard ? (
                                  <span
                                    className="inline-flex items-center rounded-full bg-[#0b0b0b] px-2 py-0.5 text-[11px] font-medium text-white dark:bg-zinc-100 dark:text-[#0b0b0b]"
                                    data-testid={`option-status-badge-${item.value}`}
                                  >
                                    {t('标准', 'Standard')}
                                  </span>
                                ) : item.library_status === 'archived' ? (
                                  <span
                                    className="inline-flex items-center rounded-full border border-dashed border-stone-300 bg-white px-2 py-0.5 text-[11px] text-stone-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400"
                                    data-testid={`option-status-badge-${item.value}`}
                                  >
                                    {t('已归档', 'Archived')}
                                  </span>
                                ) : (
                                  <span
                                    className="inline-flex items-center rounded-full border border-stone-200 bg-stone-100 px-2 py-0.5 text-[11px] text-stone-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300"
                                    data-testid={`option-status-badge-${item.value}`}
                                  >
                                    {t('仅商品在用', 'In Use Only')}
                                  </span>
                                )}
                              </TableCell>
                              <TableCell className="text-right tabular-nums">
                                {item.product_count > 0 ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setProductsDialog({
                                        open: true,
                                        title: activeGroup.title,
                                        value: item.value,
                                      })
                                    }
                                    className="inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium text-[#0b0b0b] underline decoration-stone-300 underline-offset-4 hover:bg-stone-100 cursor-pointer dark:text-zinc-100 dark:decoration-zinc-700 dark:hover:bg-zinc-800"
                                    data-testid={`option-product-count-btn-${item.value}`}
                                  >
                                    {item.product_count}
                                  </button>
                                ) : (
                                  <span className="text-xs text-stone-400">0</span>
                                )}
                              </TableCell>
                              <TableCell className="text-right text-xs tabular-nums text-stone-700 dark:text-zinc-300">
                                {item.variant_count}
                              </TableCell>
                              <TableCell className="text-right">
                                {canWrite && (
                                  <div className="inline-flex items-center justify-end gap-1">
                                    {item.is_standard && (
                                      <>
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="ghost"
                                          className="h-7 w-7 p-0 text-stone-500 hover:text-[#0b0b0b]"
                                          disabled={savingLibrary || stdPos <= 0}
                                          onClick={() => void handleMoveOrder(item, 'up')}
                                          title={t('上移排序', 'Move up')}
                                          data-testid={`option-move-up-${item.value}`}
                                        >
                                          <ArrowUp className="h-3.5 w-3.5" />
                                        </Button>
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="ghost"
                                          className="h-7 w-7 p-0 text-stone-500 hover:text-[#0b0b0b]"
                                          disabled={
                                            savingLibrary ||
                                            stdPos < 0 ||
                                            stdPos >= activeStandardValues.length - 1
                                          }
                                          onClick={() => void handleMoveOrder(item, 'down')}
                                          title={t('下移排序', 'Move down')}
                                          data-testid={`option-move-down-${item.value}`}
                                        >
                                          <ArrowDown className="h-3.5 w-3.5" />
                                        </Button>
                                      </>
                                    )}

                                    {item.product_count > 0 && (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        className="h-7 border-stone-300 px-2 text-xs hover:bg-[#0b0b0b] hover:text-white dark:border-zinc-700"
                                        onClick={() =>
                                          setMergeDialog({ open: true, fromValues: [item.value] })
                                        }
                                        data-testid={`option-merge-row-btn-${item.value}`}
                                      >
                                        <GitMerge className="mr-1 h-3 w-3" />
                                        {t('重命名 / 合并', 'Rename / Merge')}
                                      </Button>
                                    )}

                                    {!item.is_standard && item.library_status !== 'archived' && (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        className="h-7 px-2 text-xs text-stone-700 hover:bg-stone-100 hover:text-[#0b0b0b] dark:text-zinc-300"
                                        disabled={savingLibrary}
                                        onClick={() => void handlePromoteToStandard(item)}
                                        data-testid={`option-promote-btn-${item.value}`}
                                      >
                                        <Check className="mr-1 h-3 w-3" />
                                        {t('设为标准', 'Set Standard')}
                                      </Button>
                                    )}

                                    {item.is_standard && (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        className="h-7 px-2 text-xs text-stone-500 hover:bg-stone-100 hover:text-[#0b0b0b] dark:text-zinc-400"
                                        disabled={savingLibrary}
                                        onClick={() => void handleToggleArchive(item, 'archived')}
                                        data-testid={`option-archive-btn-${item.value}`}
                                      >
                                        <Archive className="mr-1 h-3 w-3" />
                                        {t('归档', 'Archive')}
                                      </Button>
                                    )}

                                    {item.library_status === 'archived' && (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        className="h-7 px-2 text-xs text-stone-700 hover:bg-stone-100 hover:text-[#0b0b0b] dark:text-zinc-300"
                                        disabled={savingLibrary}
                                        onClick={() => void handleToggleArchive(item, 'active')}
                                        data-testid={`option-restore-btn-${item.value}`}
                                      >
                                        <RotateCcw className="mr-1 h-3 w-3" />
                                        {t('恢复标准', 'Restore')}
                                      </Button>
                                    )}
                                  </div>
                                )}
                              </TableCell>
                            </TableRow>
                          )
                        })
                      )}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Add Standard Group Modal */}
      <Dialog open={addGroupOpen} onOpenChange={setAddGroupOpen}>
        <DialogContent
          className="max-w-md border-stone-200 bg-white text-[#0b0b0b] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
          data-testid="option-add-group-dialog"
        >
          <DialogHeader>
            <DialogTitle className="text-base font-semibold">
              {t('新增标准规格组', 'New Standard Option Group')}
            </DialogTitle>
            <DialogDescription className="text-xs text-stone-600 dark:text-zinc-400">
              {t(
                '预设的规格组与标准选项值将自动出现在商品编辑下拉推荐中，即使暂未绑定任何商品。',
                'Preset option groups and standard values appear at the top of product option pickers even before products use them.'
              )}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleAddStandardGroup} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="new-option-group-title" className="text-xs font-medium">
                {t('规格组名称', 'Option Group Name')}
              </Label>
              <Input
                id="new-option-group-title"
                value={newGroupTitle}
                onChange={e => setNewGroupTitle(e.target.value)}
                placeholder={t('例如：Material、Color、Chain Length', 'e.g. Material, Color, Chain Length')}
                className="border-stone-300 bg-white text-sm dark:border-zinc-700 dark:bg-zinc-950"
                data-testid="option-new-group-title-input"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="new-option-group-values" className="text-xs font-medium">
                {t('初始标准值（可选，每行一个或用逗号分隔）', 'Initial Standard Values (optional, one per line or comma-separated)')}
              </Label>
              <Textarea
                id="new-option-group-values"
                value={newGroupValuesText}
                onChange={e => setNewGroupValuesText(e.target.value)}
                rows={4}
                placeholder={t('Brass Moissanite\n14K Solid Gold\n925 Sterling Silver', 'Brass Moissanite\n14K Solid Gold\n925 Sterling Silver')}
                className="border-stone-300 bg-white text-xs dark:border-zinc-700 dark:bg-zinc-950"
                data-testid="option-new-group-values-textarea"
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAddGroupOpen(false)}
              >
                {t('取消', 'Cancel')}
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={savingLibrary}
                className="bg-[#0b0b0b] text-white hover:bg-stone-800 dark:bg-zinc-100 dark:text-[#0b0b0b]"
                data-testid="option-new-group-submit-btn"
              >
                {savingLibrary && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                {t('保存标准规格组', 'Save Standard Group')}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Linked Products Modal */}
      <OptionProductsDialog
        open={productsDialog.open}
        onOpenChange={open => setProductsDialog(prev => ({ ...prev, open }))}
        optionTitle={productsDialog.title}
        optionValue={productsDialog.value}
        onOpenProduct={onOpenProduct}
      />

      {/* Cross-Product Merge Modal */}
      <OptionMergeDialog
        open={mergeDialog.open}
        onOpenChange={open => setMergeDialog(prev => ({ ...prev, open }))}
        group={activeGroup}
        fromValues={mergeDialog.fromValues}
        onCompleted={() => {
          setSelectedValues([])
          void loadGovernance()
        }}
      />
    </div>
  )
}
