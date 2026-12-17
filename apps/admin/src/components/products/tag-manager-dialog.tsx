'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Trash2,
} from 'lucide-react'
import type { AdminProductTag } from '@/lib/admin-types'
import { useAdminI18n } from '@/lib/i18n'
import { phase4CatalogApi } from '@/lib/phase4-catalog-api'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription } from '@/components/ui/alert'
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
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'

interface TagManagerDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  tags: AdminProductTag[]
  tagsCount: number | null
  tagsStatus: 'loading' | 'loaded' | 'error'
  tagsError: string | null
  loadingMoreTags: boolean
  loadMoreTagsError: string | null
  onRetryTags: () => void
  onLoadMoreTags: () => void
  onSearchTags: (q: string) => void
  onTagCreated: (tag: AdminProductTag) => void
  onTagDeleted: (tagId: string) => void
}

export function TagManagerDialog({
  open,
  onOpenChange,
  tags,
  tagsCount,
  tagsStatus,
  tagsError,
  loadingMoreTags,
  loadMoreTagsError,
  onRetryTags,
  onLoadMoreTags,
  onSearchTags,
  onTagCreated,
  onTagDeleted,
}: TagManagerDialogProps) {
  const { t } = useAdminI18n()
  const { permissions } = useStaffSession()
  const canWrite = permissions.canWriteNativeProducts

  const [newTagValue, setNewTagValue] = React.useState('')
  const [creating, setCreating] = React.useState(false)
  const [searchInput, setSearchInput] = React.useState('')
  const [confirmDeleteId, setConfirmDeleteId] = React.useState<string | null>(null)
  const [deletingId, setDeletingId] = React.useState<string | null>(null)

  React.useEffect(() => {
    if (!open) {
      setConfirmDeleteId(null)
      setNewTagValue('')
    }
  }, [open])

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canWrite || creating) return
    const clean = newTagValue.trim()
    if (!clean) {
      toast.error(t('请输入标签名称', 'Tag value is required'))
      return
    }
    if (tags.some(tg => tg.value.trim().toLowerCase() === clean.toLowerCase())) {
      toast.error(t(`标签「${clean}」已存在`, `Tag "${clean}" already exists`))
      return
    }

    setCreating(true)
    try {
      const created = await phase4CatalogApi.createProductTag(clean)
      setNewTagValue('')
      onTagCreated(created)
      toast.success(t(`已创建标签「${created.value}」`, `Created tag "${created.value}"`))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('新建标签失败', 'Failed to create tag'))
    } finally {
      setCreating(false)
    }
  }

  const handleConfirmDelete = async (tag: AdminProductTag) => {
    if (!canWrite || deletingId) return
    setDeletingId(tag.id)
    try {
      await phase4CatalogApi.deleteProductTag(tag.id)
      setConfirmDeleteId(null)
      onTagDeleted(tag.id)
      toast.success(t(`已删除标签「${tag.value}」`, `Deleted tag "${tag.value}"`))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('删除标签失败', 'Failed to delete tag'))
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-xl bg-background"
        data-testid="tag-manager-dialog"
      >
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2 pr-6">
            <Tag className="h-4 w-4 text-foreground" />
            <DialogTitle>{t('管理商品标签', 'Manage Product Tags')}</DialogTitle>
            {tagsStatus === 'loaded' && tagsCount !== null && (
              <Badge variant="muted" className="text-[11px] tabular-nums" data-testid="tag-manager-total">
                {tagsCount}
              </Badge>
            )}
          </div>
        </DialogHeader>

        {!canWrite && (
          <Alert variant="warning" data-testid="tag-manager-readonly-alert">
            <Lock className="h-4 w-4" />
            <AlertDescription>
              {t('仅超管可新建或删除标签。', 'Superadmin required to create or delete tags.')}
            </AlertDescription>
          </Alert>
        )}

        {/* Create New Tag Form (super_admin only) */}
        {canWrite && (
          <form onSubmit={e => void handleCreate(e)} className="flex items-center gap-2">
            <Input
              value={newTagValue}
              onChange={e => setNewTagValue(e.target.value)}
              disabled={creating}
              placeholder={t('输入新标签名，例如：ready-to-ship', 'New tag value, e.g. ready-to-ship')}
              data-testid="tag-manager-create-input"
            />
            <Button
              type="submit"
              size="sm"
              disabled={creating || !newTagValue.trim()}
              data-testid="tag-manager-create-btn"
            >
              {creating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
              {t('新建标签', 'Create Tag')}
            </Button>
          </form>
        )}

        {/* Search Existing Tags */}
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchInput}
              onChange={e => setSearchInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  onSearchTags(searchInput)
                }
              }}
              placeholder={t('搜索标签...', 'Search tags...')}
              className="h-8 pl-8 text-xs"
              data-testid="tag-manager-search-input"
            />
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onSearchTags(searchInput)}
            data-testid="tag-manager-search-btn"
          >
            {t('搜索', 'Search')}
          </Button>
        </div>

        {/* Tags List */}
        {tagsStatus === 'loading' ? (
          <div className="space-y-2 py-2" data-testid="tag-manager-loading">
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-full" />
            <Skeleton className="h-9 w-2/3" />
          </div>
        ) : tagsStatus === 'error' ? (
          <Alert variant="destructive" data-testid="tag-manager-error">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription className="flex items-center justify-between gap-2">
              <span>{tagsError || t('标签加载失败', 'Failed to load tags')}</span>
              <Button type="button" size="sm" variant="outline" onClick={onRetryTags}>
                <RefreshCw className="h-3.5 w-3.5" />
                {t('重试', 'Retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : tags.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
            {t('暂无匹配的商品标签', 'No matching product tags')}
          </div>
        ) : (
          <ScrollArea className="max-h-72 rounded-lg border border-border bg-white">
            <div className="divide-y divide-border">
              {tags.map(tag => {
                const isConfirming = confirmDeleteId === tag.id
                const isDeleting = deletingId === tag.id
                return (
                  <div
                    key={tag.id}
                    data-testid={`tag-manager-row-${tag.id}`}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-foreground truncate">
                        {tag.value}
                      </div>
                      <div className="text-[11px] font-mono text-muted-foreground truncate">
                        {tag.id}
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
                              disabled={Boolean(deletingId)}
                              onClick={() => void handleConfirmDelete(tag)}
                              data-testid={`tag-manager-confirm-delete-${tag.id}`}
                            >
                              {isDeleting && <Loader2 className="h-3 w-3 animate-spin" />}
                              {t('确认删除', 'Confirm Delete')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={Boolean(deletingId)}
                              onClick={() => setConfirmDeleteId(null)}
                            >
                              {t('取消', 'Cancel')}
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={Boolean(deletingId)}
                            onClick={() => setConfirmDeleteId(tag.id)}
                            data-testid={`tag-manager-delete-${tag.id}`}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
                            <span className="sr-only">{t('删除标签', 'Delete tag')}</span>
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </ScrollArea>
        )}

        {loadMoreTagsError && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription className="flex items-center justify-between gap-2 text-xs">
              <span>{loadMoreTagsError}</span>
              <Button type="button" size="sm" variant="outline" onClick={onLoadMoreTags}>
                {t('重试', 'Retry')}
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {tagsCount !== null && tags.length < tagsCount && (
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="tabular-nums">
              {t(`已显示 ${tags.length} / 共 ${tagsCount}`, `Showing ${tags.length} of ${tagsCount}`)}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loadingMoreTags}
              onClick={onLoadMoreTags}
            >
              {loadingMoreTags && <Loader2 className="h-3 w-3 animate-spin" />}
              {t('加载更多', 'Load More')}
            </Button>
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t('关闭', 'Close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
