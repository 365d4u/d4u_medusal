'use client'

import * as React from 'react'
import { toast } from 'sonner'
import { Loader2, Lock } from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type { AdminProductCategory } from '@/lib/admin-types'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { generateSlugHandle, projectCategoryTree } from '@/lib/phase2-domains'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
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
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

interface CategoryEditorSheetProps {
  category: AdminProductCategory | null // null => create
  allCategories: AdminProductCategory[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved: (category: AdminProductCategory, created: boolean) => void
}

export function CategoryEditorSheet({
  category,
  allCategories,
  open,
  onOpenChange,
  onSaved,
}: CategoryEditorSheetProps) {
  const { t } = useAdminI18n()
  const { permissions } = useStaffSession()
  const canWrite = permissions.canWriteNativeProducts

  const [name, setName] = React.useState('')
  const [handle, setHandle] = React.useState('')
  const [handleTouched, setHandleTouched] = React.useState(false)
  const [description, setDescription] = React.useState('')
  const [parentId, setParentId] = React.useState<string>('none')
  const [isActive, setIsActive] = React.useState(true)
  const [isInternal, setIsInternal] = React.useState(false)
  const [rank, setRank] = React.useState('0')
  const [rankError, setRankError] = React.useState<string | null>(null)
  const [saving, setSaving] = React.useState(false)

  React.useEffect(() => {
    if (!open) return
    setRankError(null)
    if (category) {
      setName(category.name || '')
      setHandle(category.handle || '')
      setHandleTouched(true)
      setDescription(category.description || '')
      setParentId(category.parent_category_id || 'none')
      setIsActive(category.is_active !== false)
      setIsInternal(category.is_internal === true)
      setRank(String(Math.max(0, Math.trunc(Number(category.rank ?? 0) || 0))))
    } else {
      setName('')
      setHandle('')
      setHandleTouched(false)
      setDescription('')
      setParentId('none')
      setIsActive(true)
      setIsInternal(false)
      setRank('0')
    }
  }, [category, open])

  const selectableParents = React.useMemo(() => {
    const nodes = projectCategoryTree(allCategories)
    if (!category) return nodes
    return nodes.filter(
      n => n.category.id !== category.id && !n.ancestorIds.includes(category.id)
    )
  }, [allCategories, category])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canWrite || saving) return

    const cleanName = name.trim()
    if (!cleanName) {
      toast.error(t('请输入分类名称', 'Category name is required'))
      return
    }

    // P2-2: Native Medusa requires rank to be a non-negative integer (>= 0)
    const trimmedRank = rank.trim()
    if (!/^\d+$/.test(trimmedRank)) {
      const msg = t('同级排序必须为大于或等于 0 的整数', 'Rank must be a non-negative integer (>= 0)')
      setRankError(msg)
      toast.error(msg)
      return
    }
    const parsedRank = Number(trimmedRank)
    if (!Number.isSafeInteger(parsedRank) || parsedRank < 0) {
      const msg = t('同级排序必须为大于或等于 0 的整数', 'Rank must be a non-negative integer (>= 0)')
      setRankError(msg)
      toast.error(msg)
      return
    }
    setRankError(null)

    const cleanHandle = (handle.trim() || generateSlugHandle(cleanName)).trim()
    const payload = {
      name: cleanName,
      handle: cleanHandle || undefined,
      description: description.trim() || '',
      parent_category_id: parentId === 'none' ? null : parentId,
      is_active: isActive,
      is_internal: isInternal,
      rank: parsedRank,
    }

    setSaving(true)
    try {
      if (category) {
        const updated = await adminApi.updateProductCategory(category.id, payload)
        toast.success(t(`已更新分类「${updated.name}」`, `Updated category "${updated.name}"`))
        onSaved(updated, false)
      } else {
        const created = await adminApi.createProductCategory(payload)
        toast.success(t(`已新建分类「${created.name}」`, `Created category "${created.name}"`))
        onSaved(created, true)
      }
      onOpenChange(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('保存分类失败', 'Failed to save category'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-lg flex flex-col p-0" data-testid="category-editor-sheet">
        <SheetHeader>
          <SheetTitle>
            {category
              ? canWrite
                ? t('编辑分类', 'Edit Category')
                : t('查看分类（只读）', 'View Category (Read-Only)')
              : t('新建分类', 'New Category')}
          </SheetTitle>
          <SheetDescription>
            {t(
              '配置商品分类名称、链接标识、树形层级及前台公开或内部隐藏状态。',
              'Configure category name, handle, hierarchy, and visibility.'
            )}
          </SheetDescription>
        </SheetHeader>

        <form onSubmit={e => void handleSubmit(e)} className="flex flex-1 flex-col justify-between overflow-y-auto">
          <div className="space-y-4 p-6">
            {!canWrite && (
              <Alert variant="warning">
                <Lock className="h-4 w-4" />
                <AlertDescription>
                  {t('当前员工账号对商品分类仅具只读查看权限，新建或修改需超级管理员。', 'Read-only access: creating or editing categories requires superadmin.')}
                </AlertDescription>
              </Alert>
            )}

            <fieldset disabled={!canWrite || saving} className="space-y-4 border-0 p-0 m-0 min-w-0">
              <div className="space-y-1.5">
                <Label htmlFor="cat-name">{t('分类名称 *', 'Category Name *')}</Label>
                <Input
                  id="cat-name"
                  data-testid="category-name-input"
                  value={name}
                  onChange={e => {
                    const val = e.target.value
                    setName(val)
                    if (!handleTouched && !category) {
                      setHandle(generateSlugHandle(val))
                    }
                  }}
                  placeholder={t('例如：Custom Pendants', 'e.g. Custom Pendants')}
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="cat-handle">{t('链接标识', 'Handle')}</Label>
                <Input
                  id="cat-handle"
                  data-testid="category-handle-input"
                  className="font-mono text-xs"
                  value={handle}
                  onChange={e => {
                    setHandleTouched(true)
                    setHandle(e.target.value)
                  }}
                  placeholder="custom-pendants"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="cat-parent">{t('父级分类', 'Parent Category')}</Label>
                <Select disabled={!canWrite || saving} value={parentId} onValueChange={setParentId}>
                  <SelectTrigger id="cat-parent" data-testid="category-parent-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">{t('顶级分类（无父级）', 'Top-level (None)')}</SelectItem>
                    {selectableParents.map(node => (
                      <SelectItem key={node.category.id} value={node.category.id}>
                        {'— '.repeat(node.depth)}
                        {node.category.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="cat-rank">{t('同级排序（非负整数）', 'Sort Rank (>= 0)')}</Label>
                <Input
                  id="cat-rank"
                  data-testid="category-rank-input"
                  type="number"
                  min={0}
                  step={1}
                  className="w-32 tabular-nums"
                  value={rank}
                  onChange={e => {
                    setRank(e.target.value)
                    setRankError(null)
                  }}
                />
                {rankError && (
                  <p className="text-xs text-red-600" data-testid="category-rank-error">
                    {rankError}
                  </p>
                )}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="cat-desc">{t('分类描述', 'Description')}</Label>
                <Textarea
                  id="cat-desc"
                  rows={3}
                  value={description}
                  onChange={e => setDescription(e.target.value)}
                  placeholder={t('可选描述...', 'Optional description...')}
                />
              </div>

              <div className="flex items-center justify-between rounded-lg border border-border bg-zinc-50 px-3.5 py-3">
                <div>
                  <Label htmlFor="cat-active" className="cursor-pointer">
                    {t('启用该分类', 'Active Category')}
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    {t('停用后前台将不再展示该分类。', 'Inactive categories are hidden from storefront.')}
                  </p>
                </div>
                <Switch
                  id="cat-active"
                  data-testid="category-active-switch"
                  disabled={!canWrite || saving}
                  checked={isActive}
                  onCheckedChange={setIsActive}
                />
              </div>

              <div className="flex items-center justify-between rounded-lg border border-border bg-zinc-50 px-3.5 py-3">
                <div>
                  <Label htmlFor="cat-internal" className="cursor-pointer">
                    {t('内部隐藏分类', 'Internal Only')}
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    {t('仅用于运营台内部分组，不对外公开。', 'Visible only inside admin console.')}
                  </p>
                </div>
                <Switch
                  id="cat-internal"
                  data-testid="category-internal-switch"
                  disabled={!canWrite || saving}
                  checked={isInternal}
                  onCheckedChange={setIsInternal}
                />
              </div>
            </fieldset>
          </div>

          <SheetFooter className="shrink-0">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('关闭', 'Close')}
            </Button>
            {canWrite && (
              <Button type="submit" disabled={saving} data-testid="save-category-btn">
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {category ? t('保存分类', 'Save Category') : t('创建分类', 'Create Category')}
              </Button>
            )}
          </SheetFooter>
        </form>
      </SheetContent>
    </Sheet>
  )
}
