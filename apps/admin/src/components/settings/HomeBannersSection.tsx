'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowUp,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Image as ImageIcon,
  Link2,
  Loader2,
  MessageSquare,
  MinusCircle,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import { AdminApiError, uploadAdminImageDirect } from '@/lib/api-client'
import {
  BANNER_SEARCH_MIN_COUNT,
  bannerPreviewSrc,
  buildHomeBannersSavePayload,
  createEmptyBannerDraft,
  extractHomepageBannersFromValue,
  filterHomeBanners,
  formatBeijingTimeFromUtcIso,
  formatCompactBannerAction,
  formatCompactBannerSchedule,
  getBannerDisplayTitle,
  getBannerScheduleRangeError,
  getBannerTabCounts,
  moveBannerInVisibleList,
  reactivateArchivedBannerDraft,
  translateBannerStatus,
  validateAndSerializeHomeBanners,
  type HomeBannerDraft,
  type HomeBannerFilterTab,
  type HomepageBannerStatus,
} from '@/lib/homepage-banners'
import { useAdminI18n } from '@/lib/i18n'
import {
  formatPhase3Error,
  isWebsiteVersionConflictError,
  phase3Api,
  type WebsiteContentRecord,
} from '@/lib/phase3-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { HomeBannerRowEditor } from './HomeBannerRowEditor'

export interface HomeBannersSavedPayload {
  value: Record<string, unknown>
  revision: string
  server_now?: string
}

export interface HomeBannersSectionProps {
  record: WebsiteContentRecord
  canWrite: boolean
  onSaved: (payload: HomeBannersSavedPayload) => void
  onReloadWebsite: () => Promise<unknown> | void
}

function formatUploadFailureMessage(err: unknown, isEn: boolean): string {
  if (err instanceof AdminApiError) {
    if (err.code === 'UPLOAD_ABORTED') {
      return isEn ? 'Upload canceled.' : '已取消上传。'
    }
    if (err.status === 403) {
      return isEn
        ? 'Your account cannot upload images directly. Paste an existing image link instead.'
        : '当前账号暂无本地上传图片权限，可直接粘贴已有图片链接。'
    }
    if (err.status === 401) {
      return isEn
        ? 'Session expired. Please sign in again.'
        : '登录会话已失效，请重新登录后再试。'
    }
    if (err.code === 'INVALID_MEDIA_FILE' || err.status === 400) {
      return isEn
        ? 'Unsupported image format or file too large (supports WebP, JPG, PNG, GIF up to 10MB).'
        : '图片格式或文件大小不符合要求（仅支持 WebP / JPG / PNG / GIF，最大 10MB）。'
    }
    if (err.code === 'RATE_LIMITED' || err.status === 429) {
      return isEn
        ? 'Too many uploads. Please wait a moment and try again.'
        : '上传过于频繁，请稍后再试。'
    }
  }
  return isEn
    ? 'Image upload failed. Please retry or paste an image link directly.'
    : '图片上传失败，请稍后重试或直接粘贴图片链接。'
}

function statusBadgeClass(status: HomepageBannerStatus): string {
  switch (status) {
    case 'live':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300'
    case 'scheduled':
      return 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800/70 dark:bg-blue-950/60 dark:text-blue-300'
    case 'ended':
      return 'border-stone-300 bg-stone-100 text-stone-600 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-300'
    case 'disabled':
      return 'border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400'
  }
}

function statusDotClass(status: HomepageBannerStatus): string {
  switch (status) {
    case 'live':
      return 'bg-emerald-600 dark:bg-emerald-400'
    case 'scheduled':
      return 'bg-blue-600 dark:bg-blue-400'
    case 'ended':
      return 'bg-stone-500 dark:bg-zinc-400'
    case 'disabled':
      return 'bg-zinc-400 dark:bg-zinc-500'
  }
}

function ActionMetaIcon({ action }: { action: HomeBannerDraft['clickAction'] }) {
  if (action === 'contact_menu') {
    return <MessageSquare className="h-3 w-3 shrink-0 text-muted-foreground" />
  }
  if (action === 'none') {
    return <MinusCircle className="h-3 w-3 shrink-0 text-muted-foreground" />
  }
  return <Link2 className="h-3 w-3 shrink-0 text-muted-foreground" />
}

export function HomeBannersSection({
  record,
  canWrite,
  onSaved,
  onReloadWebsite,
}: HomeBannersSectionProps) {
  const { locale, t } = useAdminI18n()
  const isEn = locale === 'en'

  const recordRevision = record.revision ?? record.version
  const [drafts, setDrafts] = React.useState<HomeBannerDraft[]>(() =>
    extractHomepageBannersFromValue(record.value)
  )
  const [activeTab, setActiveTab] = React.useState<HomeBannerFilterTab>('active')
  const [searchQuery, setSearchQuery] = React.useState('')
  const [expandedId, setExpandedId] = React.useState<string | null>(null)
  const [pinnedInTabId, setPinnedInTabId] = React.useState<string | null>(null)
  const [expandedTextIds, setExpandedTextIds] = React.useState<Record<string, boolean>>({})
  const [pendingDeleteId, setPendingDeleteId] = React.useState<string | null>(null)

  const [dirty, setDirty] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [reloading, setReloading] = React.useState(false)
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null)
  const [savedFeedback, setSavedFeedback] = React.useState<string | null>(null)
  const [hasConflict, setHasConflict] = React.useState(false)
  const [uploadingSlots, setUploadingSlots] = React.useState<Record<string, boolean>>({})
  const [clockOffsetMs, setClockOffsetMs] = React.useState<number>(() => {
    const serverMs = record.server_now ? Date.parse(record.server_now) : Number.NaN
    return Number.isFinite(serverMs) ? serverMs - Date.now() : 0
  })
  const [nowTickMs, setNowTickMs] = React.useState<number>(() => Date.now())

  const lastSyncedRevisionRef = React.useRef(recordRevision)
  const forceSyncOnNextRecordRef = React.useRef(false)
  const dirtyRef = React.useRef(dirty)
  dirtyRef.current = dirty
  const uploadControllersRef = React.useRef<Map<string, AbortController>>(new Map())
  const rowRefs = React.useRef<Map<string, HTMLDivElement>>(new Map())
  const pendingScrollIdRef = React.useRef<string | null>(null)

  // Keep server-aligned clock accurate as time advances
  React.useEffect(() => {
    if (record.server_now) {
      const serverMs = Date.parse(record.server_now)
      if (Number.isFinite(serverMs)) {
        setClockOffsetMs(serverMs - Date.now())
      }
    }
  }, [record.server_now])

  React.useEffect(() => {
    const timer = window.setInterval(() => {
      setNowTickMs(Date.now())
    }, 30_000)
    return () => window.clearInterval(timer)
  }, [])

  // Sync incoming fresh server snapshots when clean or after an explicit reload
  React.useEffect(() => {
    if (
      forceSyncOnNextRecordRef.current ||
      (recordRevision !== lastSyncedRevisionRef.current && !dirtyRef.current)
    ) {
      forceSyncOnNextRecordRef.current = false
      setDrafts(extractHomepageBannersFromValue(record.value))
      setDirty(false)
      setHasConflict(false)
      setErrorMessage(null)
      setPinnedInTabId(null)
      lastSyncedRevisionRef.current = recordRevision
    }
  }, [record.value, recordRevision])

  // Clear search automatically if banner total drops below the search threshold
  React.useEffect(() => {
    if (drafts.length < BANNER_SEARCH_MIN_COUNT && searchQuery) {
      setSearchQuery('')
    }
  }, [drafts.length, searchQuery])

  // Scroll newly added or reactivated banner row into view cleanly
  React.useEffect(() => {
    const targetId = pendingScrollIdRef.current
    if (!targetId) return
    const node = rowRefs.current.get(targetId)
    if (node) {
      pendingScrollIdRef.current = null
      window.requestAnimationFrame(() => {
        node.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      })
    }
  }, [drafts, activeTab, expandedId])

  // Abort active image uploads on unmount
  React.useEffect(() => {
    const controllers = uploadControllersRef.current
    return () => {
      for (const controller of controllers.values()) {
        controller.abort()
      }
      controllers.clear()
    }
  }, [])

  const serverNowMs = nowTickMs + clockOffsetMs

  const tabCounts = React.useMemo(
    () => getBannerTabCounts(drafts, serverNowMs),
    [drafts, serverNowMs]
  )

  const showSearch = drafts.length >= BANNER_SEARCH_MIN_COUNT
  const effectiveSearchQuery = showSearch ? searchQuery : ''

  const visibleItems = React.useMemo(
    () =>
      filterHomeBanners(drafts, {
        tab: activeTab,
        query: effectiveSearchQuery,
        serverNowMs,
        pinnedDraftId: pinnedInTabId,
      }),
    [drafts, activeTab, effectiveSearchQuery, serverNowMs, pinnedInTabId]
  )

  const visibleRealIndices = React.useMemo(
    () => visibleItems.map(item => item.realIndex),
    [visibleItems]
  )

  const pendingDeleteDraft = React.useMemo(
    () => (pendingDeleteId ? drafts.find(d => d.id === pendingDeleteId) ?? null : null),
    [drafts, pendingDeleteId]
  )

  const markDirty = () => {
    setDirty(true)
    setErrorMessage(null)
    setSavedFeedback(null)
  }

  const handleSelectTab = (nextTab: HomeBannerFilterTab) => {
    setActiveTab(nextTab)
    setPinnedInTabId(null)
    setExpandedId(null)
  }

  const updateDraft = (realIndex: number, updater: (prev: HomeBannerDraft) => HomeBannerDraft) => {
    setDrafts(prev => prev.map((item, idx) => (idx === realIndex ? updater(item) : item)))
    markDirty()
  }

  const handleToggleEnabled = (realIndex: number, draft: HomeBannerDraft, checked: boolean) => {
    setDrafts(prev =>
      prev.map((item, idx) => (idx === realIndex ? { ...item, enabled: checked } : item))
    )
    markDirty()
    if (!checked && activeTab === 'active') {
      if (expandedId === draft.id) setExpandedId(null)
      if (pinnedInTabId === draft.id) setPinnedInTabId(null)
      toast.info(
        t(
          '已设为下架并移至「已下架与已结束」，请点击顶部「保存并生效」',
          'Moved to Archived. Click "Save & Publish" above to apply.'
        )
      )
    }
  }

  const handleReactivateArchived = (realIndex: number, draft: HomeBannerDraft) => {
    const { next, clearedExpiredEnd } = reactivateArchivedBannerDraft(draft, serverNowMs)
    setDrafts(prev => prev.map((item, idx) => (idx === realIndex ? next : item)))
    markDirty()
    if (clearedExpiredEnd) {
      setActiveTab('active')
      setSearchQuery('')
      setExpandedId(next.id)
      setPinnedInTabId(next.id)
      pendingScrollIdRef.current = next.id
      toast.info(
        t(
          '已重新启用并清除过期下架时间，可按需调整排期后保存生效',
          'Re-enabled and cleared expired end time. Adjust schedule if needed, then save.'
        )
      )
    } else {
      if (expandedId === draft.id) setExpandedId(null)
      if (pinnedInTabId === draft.id) setPinnedInTabId(null)
      toast.info(
        t(
          '已重新启用并移至「进行中与待上线」，点击顶部保存后生效',
          'Re-enabled and moved to Active & Scheduled. Save above to apply.'
        )
      )
    }
  }

  const handleToggleExpand = (draftId: string) => {
    setExpandedId(prev => {
      const next = prev === draftId ? null : draftId
      setPinnedInTabId(next)
      return next
    })
  }

  const handleAddBanner = () => {
    const next = createEmptyBannerDraft()
    setDrafts(prev => [...prev, next])
    setActiveTab('active')
    setSearchQuery('')
    setExpandedId(next.id)
    setPinnedInTabId(next.id)
    pendingScrollIdRef.current = next.id
    markDirty()
  }

  const handleConfirmDelete = () => {
    if (!pendingDeleteId) return
    setDrafts(prev => prev.filter(item => item.id !== pendingDeleteId))
    if (expandedId === pendingDeleteId) setExpandedId(null)
    if (pinnedInTabId === pendingDeleteId) setPinnedInTabId(null)
    setPendingDeleteId(null)
    markDirty()
  }

  const handleMoveVisibleBanner = (visiblePos: number, direction: -1 | 1) => {
    setDrafts(prev => moveBannerInVisibleList(prev, visibleRealIndices, visiblePos, direction))
    markDirty()
  }

  const handleReset = () => {
    setDrafts(extractHomepageBannersFromValue(record.value))
    setDirty(false)
    setErrorMessage(null)
    setSavedFeedback(null)
    setHasConflict(false)
    setExpandedId(null)
    setPinnedInTabId(null)
    lastSyncedRevisionRef.current = recordRevision
    toast.info(t('已放弃本地修改，恢复为当前线上配置', 'Discarded local edits'))
  }

  const handleRefreshLatest = async () => {
    if (reloading) return
    setReloading(true)
    setErrorMessage(null)
    setSavedFeedback(null)
    forceSyncOnNextRecordRef.current = true
    try {
      await onReloadWebsite()
      setDirty(false)
      setHasConflict(false)
      setExpandedId(null)
      setPinnedInTabId(null)
      toast.info(t('已刷新最新首页 Banner 配置', 'Refreshed latest homepage banners'))
    } finally {
      setReloading(false)
    }
  }

  const handleImageUpload = async (
    draftId: string,
    slot: 'pc' | 'mobile',
    file: File | null | undefined
  ) => {
    if (!file || !canWrite || saving) return
    const slotKey = `${draftId}:${slot}`
    const prevController = uploadControllersRef.current.get(slotKey)
    if (prevController) {
      prevController.abort()
    }
    const controller = new AbortController()
    uploadControllersRef.current.set(slotKey, controller)
    setUploadingSlots(prev => ({ ...prev, [slotKey]: true }))
    setErrorMessage(null)
    try {
      const uploaded = await uploadAdminImageDirect(file, { signal: controller.signal })
      setDrafts(prev =>
        prev.map(item =>
          item.id === draftId
            ? {
                ...item,
                ...(slot === 'pc'
                  ? { pcImageUrl: uploaded.url }
                  : { mobileImageUrl: uploaded.url }),
              }
            : item
        )
      )
      markDirty()
      toast.success(
        slot === 'pc'
          ? t('电脑端封面图已上传', 'Desktop banner image uploaded')
          : t('手机端封面图已上传', 'Mobile banner image uploaded')
      )
    } catch (err) {
      if (err instanceof AdminApiError && err.code === 'UPLOAD_ABORTED') {
        return
      }
      const msg = formatUploadFailureMessage(err, isEn)
      setErrorMessage(msg)
      toast.error(msg)
    } finally {
      if (uploadControllersRef.current.get(slotKey) === controller) {
        uploadControllersRef.current.delete(slotKey)
      }
      setUploadingSlots(prev => {
        const next = { ...prev }
        delete next[slotKey]
        return next
      })
    }
  }

  const handleSave = async () => {
    if (!canWrite || saving || hasConflict) return
    setErrorMessage(null)

    const checked = validateAndSerializeHomeBanners(drafts, locale)
    if (!checked.ok) {
      setErrorMessage(checked.error)
      return
    }

    const payload = buildHomeBannersSavePayload(checked.slides, recordRevision)
    setSaving(true)
    try {
      const response = await phase3Api.saveWebsiteContent(payload)
      const nextRevision =
        typeof response.revision === 'string' && response.revision.trim()
          ? response.revision.trim()
          : recordRevision
      const nextServerNow = response.server_now
      const nextDrafts = extractHomepageBannersFromValue(response.value)

      lastSyncedRevisionRef.current = nextRevision
      setDrafts(nextDrafts)
      setDirty(false)
      setHasConflict(false)
      setPinnedInTabId(null)
      if (nextServerNow && Number.isFinite(Date.parse(nextServerNow))) {
        setClockOffsetMs(Date.parse(nextServerNow) - Date.now())
        setNowTickMs(Date.now())
      }
      onSaved({
        value: response.value,
        revision: nextRevision,
        server_now: nextServerNow,
      })
      const savedTime = formatBeijingTimeFromUtcIso(
        nextServerNow || new Date(Date.now() + clockOffsetMs).toISOString()
      )
      setSavedFeedback(
        savedTime
          ? t(`已保存并立即生效（北京时间 ${savedTime}）`, `Saved & live (${savedTime} BJT)`)
          : t('首页 Banner 配置已保存并立即生效', 'Homepage banners saved and live')
      )
      toast.success(t('首页 Banner 轮播与排期已保存生效', 'Homepage banner schedule saved'))
    } catch (err) {
      if (isWebsiteVersionConflictError(err)) {
        setHasConflict(true)
        setErrorMessage(
          t(
            '配置已被他人更新，请先刷新最新数据。',
            'Configuration was updated by someone else. Please refresh to load the latest data.'
          )
        )
        return
      }
      setErrorMessage(formatPhase3Error(err, locale))
    } finally {
      setSaving(false)
    }
  }

  const serverBeijingNowLabel = formatBeijingTimeFromUtcIso(new Date(serverNowMs).toISOString())
  const canReorderInCurrentView =
    (activeTab === 'active' || activeTab === 'all') && effectiveSearchQuery.trim() === ''

  const tabs: Array<{
    key: HomeBannerFilterTab
    zh: string
    en: string
    count: number
  }> = [
    { key: 'active', zh: '进行中与待上线', en: 'Active & Scheduled', count: tabCounts.active },
    { key: 'archived', zh: '已下架与已结束', en: 'Hidden & Ended', count: tabCounts.archived },
    { key: 'all', zh: '全部', en: 'All', count: tabCounts.all },
  ]

  return (
    <>
      <Card
        className="border-border bg-card text-card-foreground shadow-none"
        data-testid="home-banners-section"
      >
        {/* Unified Top Header Action Bar */}
        <CardHeader className="border-b border-border pb-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1">
              <CardTitle className="flex flex-wrap items-center gap-2 text-base font-semibold tracking-tight text-foreground">
                <ImageIcon className="h-4 w-4 text-foreground" />
                {t('首页 Banner 轮播与排期', 'Homepage Hero Banners')}
              </CardTitle>
              <CardDescription className="text-xs leading-relaxed text-muted-foreground">
                {t(
                  '按顺序在前台首页轮播展示，支持快捷上下架与定时切换，历史项自动归档。',
                  'Displayed in priority order on the storefront homepage with scheduled Beijing-time go-live and archive tabs.'
                )}
              </CardDescription>
              {serverBeijingNowLabel && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-muted-foreground tabular-nums">
                  <span>
                    {t(
                      `当前北京时间：${serverBeijingNowLabel}`,
                      `Beijing time: ${serverBeijingNowLabel}`
                    )}
                  </span>
                  {savedFeedback && !dirty && (
                    <span
                      className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-medium text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300"
                      data-testid="home-banners-saved-feedback"
                    >
                      <CheckCircle2 className="h-3 w-3" />
                      {savedFeedback}
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={reloading || saving}
                onClick={() => void handleRefreshLatest()}
                className="border-border bg-background text-foreground hover:bg-muted"
                data-testid="home-banners-refresh-btn"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${reloading ? 'animate-spin' : ''}`} />
                {t('刷新最新', 'Refresh')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={dirty ? 'outline' : 'default'}
                disabled={!canWrite || saving || hasConflict}
                onClick={handleAddBanner}
                className={
                  dirty
                    ? 'border-border bg-background text-foreground hover:bg-muted'
                    : 'bg-primary text-primary-foreground hover:bg-primary/90'
                }
                data-testid="home-banners-add-btn"
              >
                <Plus className="h-3.5 w-3.5" />
                {t('新增 Banner', 'Add Banner')}
              </Button>
              {!dirty && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled
                  className="border-border bg-muted/50 text-muted-foreground"
                  data-testid="home-banners-save-btn"
                >
                  <Save className="h-3.5 w-3.5" />
                  {t('保存 Banner 配置', 'Save Banners')}
                </Button>
              )}
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4 pt-4">
          {/* Sticky Top Unsaved Changes Bar (clears 54px admin shell sticky header) */}
          {dirty && !hasConflict && (
            <div
              className="sticky top-[62px] z-20 flex flex-col gap-2.5 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-amber-950 shadow-sm sm:flex-row sm:items-center sm:justify-between dark:border-amber-800/70 dark:bg-amber-950 dark:text-amber-100"
              data-testid="home-banners-unsaved-bar"
            >
              <div
                className="flex items-center gap-2 text-xs font-medium"
                data-testid="home-banners-dirty-badge"
              >
                <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" />
                <span>
                  {t(
                    '有未保存的 Banner 更改，点击保存后前台立即生效',
                    'You have unsaved banner changes. Save to publish immediately on the storefront.'
                  )}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!canWrite || saving}
                  onClick={handleReset}
                  className="border-amber-300 bg-white text-amber-950 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100 dark:hover:bg-amber-900"
                  data-testid="home-banners-reset-btn"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t('放弃更改', 'Discard')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={!canWrite || saving || hasConflict}
                  onClick={() => void handleSave()}
                  className="bg-primary text-primary-foreground hover:bg-primary/90"
                  data-testid="home-banners-save-btn"
                >
                  {saving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  {saving ? t('保存中...', 'Saving...') : t('保存并生效', 'Save & Publish')}
                </Button>
              </div>
            </div>
          )}

          {/* 409 Optimistic Lock Conflict Alert */}
          {hasConflict && (
            <Alert
              variant="warning"
              className="border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-200"
              data-testid="home-banners-conflict-alert"
            >
              <AlertTriangle className="h-4 w-4 text-amber-700 dark:text-amber-400" />
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <AlertTitle className="text-sm font-semibold text-amber-950 dark:text-amber-200">
                    {t('配置已被他人更新，请先刷新最新数据', 'Configuration updated elsewhere')}
                  </AlertTitle>
                  <AlertDescription className="text-xs text-amber-900 dark:text-amber-300">
                    {t(
                      '为避免覆盖同事刚刚保存的首页排期，当前保存已暂停。请先刷新最新数据，核对后再重新保存。',
                      'Saving is paused to avoid overwriting recent changes. Refresh to load the latest data first.'
                    )}
                  </AlertDescription>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={reloading}
                  onClick={() => void handleRefreshLatest()}
                  className="shrink-0 border-amber-400 bg-background text-amber-950 hover:bg-amber-100 dark:border-amber-700 dark:text-amber-200 dark:hover:bg-amber-950"
                  data-testid="home-banners-conflict-refresh-btn"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${reloading ? 'animate-spin' : ''}`} />
                  {t('刷新最新数据', 'Refresh Latest')}
                </Button>
              </div>
            </Alert>
          )}

          {/* Validation / Save Error Alert */}
          {errorMessage && !hasConflict && (
            <Alert variant="destructive" data-testid="home-banners-error-alert">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          )}

          {/* Segmented Status Tabs + Conditional Quick Search (>= 6 banners) */}
          <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
            <div
              className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-border bg-muted p-1"
              role="tablist"
              aria-label={t('Banner 状态筛选', 'Filter banners by status')}
              data-testid="home-banners-tabs"
            >
              {tabs.map(tab => {
                const selected = activeTab === tab.key
                return (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => handleSelectTab(tab.key)}
                    data-testid={`home-banners-tab-${tab.key}`}
                    className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      selected
                        ? 'border border-border bg-background text-foreground shadow-2xs'
                        : 'border border-transparent text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    <span>{t(tab.zh, tab.en)}</span>
                    <span
                      className={`inline-flex h-4 min-w-[18px] items-center justify-center rounded-full px-1.5 text-[10px] font-semibold tabular-nums ${
                        selected
                          ? 'bg-primary text-primary-foreground'
                          : 'bg-background/80 text-muted-foreground border border-border/70'
                      }`}
                      data-testid={`home-banners-tab-count-${tab.key}`}
                    >
                      {tab.count}
                    </span>
                  </button>
                )
              })}
            </div>

            {showSearch && (
              <div className="relative w-full sm:w-[230px]">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder={t('按标题或链接搜索...', 'Search title or link...')}
                  className="h-8 border-border bg-background pl-8 pr-7 text-xs"
                  data-testid="home-banners-search-input"
                />
                {searchQuery && (
                  <button
                    type="button"
                    aria-label={t('清空搜索', 'Clear search')}
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer text-muted-foreground hover:text-foreground"
                    data-testid="home-banners-search-clear"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Empty States vs Compact Banner List */}
          {visibleItems.length === 0 ? (
            <div
              className="rounded-xl border border-dashed border-border bg-muted/40 px-6 py-10 text-center"
              data-testid="home-banners-empty"
            >
              {effectiveSearchQuery.trim() ? (
                <div className="space-y-2.5">
                  <p className="text-sm font-medium text-foreground">
                    {t('未找到匹配的 Banner', 'No matching banners')}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t(
                      '当前分组下没有包含该关键词的记录，可清空搜索或切换到「全部」查看。',
                      'No banners in this tab match your search.'
                    )}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setSearchQuery('')}
                    >
                      {t('清空搜索', 'Clear Search')}
                    </Button>
                    {activeTab !== 'all' && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => handleSelectTab('all')}
                      >
                        {t('查看全部 Banner', 'View All Banners')}
                      </Button>
                    )}
                  </div>
                </div>
              ) : activeTab === 'active' ? (
                <div className="space-y-2.5">
                  <p className="text-sm font-medium text-foreground">
                    {drafts.length === 0
                      ? t('当前暂无首页 Banner', 'No homepage banners yet')
                      : t(
                          '当前没有展示中或待上线的首页 Banner',
                          'No live or scheduled homepage banners'
                        )}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {drafts.length === 0
                      ? t(
                          '点击下方按钮新增首页主图并设定上下架排期。',
                          'Add a homepage banner to upload artwork and schedule display dates.'
                        )
                      : t(
                          `现有 ${tabCounts.archived} 条历史记录收纳在「已下架与已结束」分组，可一键重新启用或新增 Banner。`,
                          `${tabCounts.archived} historical banner(s) are archived. Re-enable one or add a new banner.`
                        )}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    {tabCounts.archived > 0 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => handleSelectTab('archived')}
                        className="border-border bg-background text-foreground hover:bg-muted"
                        data-testid="home-banners-empty-view-archived"
                      >
                        <Archive className="h-3.5 w-3.5" />
                        {t('查看已下架记录', 'View Archived')}
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      disabled={!canWrite || saving || hasConflict}
                      onClick={handleAddBanner}
                      className="bg-primary text-primary-foreground hover:bg-primary/90"
                      data-testid="home-banners-empty-add-btn"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {t('新增首页 Banner', 'Add Homepage Banner')}
                    </Button>
                  </div>
                </div>
              ) : activeTab === 'archived' ? (
                <div className="space-y-1.5">
                  <p className="text-sm font-medium text-foreground">
                    {t('暂无已下架或已结束的 Banner', 'No hidden or ended banners')}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t(
                      '手动下架或到点自动结束的历史 Banner 会集中收纳于此。',
                      'Manually disabled or expired banners will appear here.'
                    )}
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <p className="text-sm font-medium text-foreground">
                    {t('当前暂无首页 Banner', 'No homepage banners yet')}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!canWrite || saving || hasConflict}
                    onClick={handleAddBanner}
                    className="bg-primary text-primary-foreground hover:bg-primary/90"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {t('新增首页 Banner', 'Add Homepage Banner')}
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2.5" data-testid="home-banners-list">
              {visibleItems.map((item, visiblePos) => {
                const { draft, realIndex, status, displayOrder } = item
                const isExpanded = expandedId === draft.id
                const pcSlotKey = `${draft.id}:pc`
                const mobileSlotKey = `${draft.id}:mobile`
                const pcUploading = Boolean(uploadingSlots[pcSlotKey])
                const mobileUploading = Boolean(uploadingSlots[mobileSlotKey])
                const thumbSrc = draft.pcImageUrl.trim() || draft.mobileImageUrl.trim()
                const hasDualArtwork = Boolean(draft.mobileImageUrl.trim())
                const primaryTitle = getBannerDisplayTitle(draft, locale)
                const isFallbackTitle =
                  !draft.title.trim() && !draft.alt.trim() && !draft.eyebrow.trim()
                const scheduleSummary = formatCompactBannerSchedule(draft, locale)
                const actionSummary = formatCompactBannerAction(draft, locale)
                const rangeError = getBannerScheduleRangeError(draft, locale)

                return (
                  <div
                    key={draft.id}
                    ref={node => {
                      if (node) rowRefs.current.set(draft.id, node)
                      else rowRefs.current.delete(draft.id)
                    }}
                    className={`overflow-hidden rounded-xl border bg-card transition-colors ${
                      isExpanded
                        ? 'border-foreground/30 shadow-xs'
                        : 'border-border hover:border-foreground/20'
                    }`}
                    data-testid={`home-banner-card-${realIndex}`}
                    data-banner-id={draft.id}
                    data-banner-status={status}
                  >
                    {/* Compact High-Density Summary Row (~90px) */}
                    <div className="flex flex-col gap-3 px-3.5 py-3 md:flex-row md:items-center md:gap-3.5">
                      {/* Left: Priority Index + Thumbnail */}
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        {displayOrder !== null && (
                          <span
                            className="inline-flex h-6 min-w-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted px-1.5 text-[11px] font-semibold text-foreground tabular-nums"
                            data-testid={`home-banner-order-${realIndex}`}
                          >
                            #{displayOrder}
                          </span>
                        )}

                        <button
                          type="button"
                          onClick={() => handleToggleExpand(draft.id)}
                          aria-label={t('展开或收起编辑', 'Toggle editor')}
                          className="relative aspect-[2000/888] w-[124px] shrink-0 cursor-pointer overflow-hidden rounded-md border border-border bg-muted text-left sm:w-[140px]"
                        >
                          {thumbSrc ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={bannerPreviewSrc(thumbSrc)}
                              alt={primaryTitle}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full w-full items-center justify-center gap-1 text-muted-foreground">
                              <ImageIcon className="h-3.5 w-3.5" />
                              <span className="text-[10px]">
                                {t('待传主图', 'No image')}
                              </span>
                            </div>
                          )}
                          {hasDualArtwork && (
                            <span
                              className="absolute bottom-1 right-1 rounded bg-[#0b0b0b] px-1.5 py-0.5 text-[10px] font-medium leading-none text-white"
                              data-testid={`home-banner-dual-badge-${realIndex}`}
                            >
                              {t('双端', '2x')}
                            </span>
                          )}
                        </button>

                        {/* Middle: Title + Status Pill + Compact Meta */}
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`max-w-[280px] truncate text-sm font-semibold sm:max-w-[360px] ${
                                isFallbackTitle
                                  ? 'font-medium text-muted-foreground'
                                  : 'text-foreground'
                              }`}
                            >
                              {primaryTitle}
                            </span>
                            <Badge
                              variant="outline"
                              className={`gap-1.5 px-2 py-0 text-[11px] font-medium ${statusBadgeClass(status)}`}
                              data-testid={`home-banner-status-${realIndex}`}
                            >
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${statusDotClass(status)}`}
                              />
                              {translateBannerStatus(status, locale)}
                            </Badge>
                            {draft.showDuringLiveSale && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-medium text-foreground">
                                <Radio className="h-2.5 w-2.5" />
                                {t('直播保留', 'Live Sale')}
                              </span>
                            )}
                            {rangeError && (
                              <span className="inline-flex items-center gap-1 rounded-full border border-red-200 bg-red-50 px-2 py-0.5 text-[10px] font-medium text-red-700 dark:border-red-800/70 dark:bg-red-950/60 dark:text-red-300">
                                <AlertTriangle className="h-2.5 w-2.5" />
                                {t('排期有误', 'Invalid dates')}
                              </span>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              <CalendarClock className="h-3 w-3 shrink-0" />
                              {scheduleSummary}
                            </span>
                            <span aria-hidden="true" className="text-border">
                              ·
                            </span>
                            <span className="inline-flex min-w-0 max-w-[260px] items-center gap-1 truncate">
                              <ActionMetaIcon action={draft.clickAction} />
                              <span className="truncate">{actionSummary}</span>
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Right: Quick Action Controls */}
                      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5 border-t border-border/60 pt-2.5 md:border-t-0 md:pt-0">
                        {activeTab === 'archived' ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!canWrite || saving || hasConflict}
                            onClick={() => handleReactivateArchived(realIndex, draft)}
                            className="h-8 border-border bg-background px-2.5 text-xs text-foreground hover:bg-muted"
                            data-testid={`home-banner-reactivate-${realIndex}`}
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            {t('重新启用', 'Re-enable')}
                          </Button>
                        ) : (
                          <>
                            <div className="flex items-center gap-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={
                                  !canWrite ||
                                  !canReorderInCurrentView ||
                                  visiblePos === 0 ||
                                  saving
                                }
                                onClick={() => handleMoveVisibleBanner(visiblePos, -1)}
                                aria-label={t('上移', 'Move up')}
                                title={
                                  !canReorderInCurrentView
                                    ? t('清空搜索后可调整排序', 'Clear search to reorder')
                                    : t('上移', 'Move up')
                                }
                                className="h-8 w-8 border-border bg-background p-0 text-foreground hover:bg-muted"
                                data-testid={`home-banner-up-${realIndex}`}
                              >
                                <ArrowUp className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={
                                  !canWrite ||
                                  !canReorderInCurrentView ||
                                  visiblePos === visibleItems.length - 1 ||
                                  saving
                                }
                                onClick={() => handleMoveVisibleBanner(visiblePos, 1)}
                                aria-label={t('下移', 'Move down')}
                                title={
                                  !canReorderInCurrentView
                                    ? t('清空搜索后可调整排序', 'Clear search to reorder')
                                    : t('下移', 'Move down')
                                }
                                className="h-8 w-8 border-border bg-background p-0 text-foreground hover:bg-muted"
                                data-testid={`home-banner-down-${realIndex}`}
                              >
                                <ArrowDown className="h-3.5 w-3.5" />
                              </Button>
                            </div>

                            {status === 'ended' ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={!canWrite || saving || hasConflict}
                                onClick={() => handleReactivateArchived(realIndex, draft)}
                                className="h-8 border-border bg-background px-2.5 text-xs text-foreground hover:bg-muted"
                                data-testid={`home-banner-reactivate-${realIndex}`}
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                                {t('重新启用', 'Re-enable')}
                              </Button>
                            ) : (
                              <label
                                htmlFor={`banner-enabled-${draft.id}`}
                                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground"
                                title={
                                  draft.enabled
                                    ? t('点击快速下架', 'Click to hide')
                                    : t('点击快速上架', 'Click to enable')
                                }
                              >
                                <span className="text-[11px] text-muted-foreground">
                                  {draft.enabled ? t('上架', 'On') : t('下架', 'Off')}
                                </span>
                                <Switch
                                  id={`banner-enabled-${draft.id}`}
                                  checked={draft.enabled}
                                  disabled={!canWrite || saving}
                                  onCheckedChange={checked =>
                                    handleToggleEnabled(realIndex, draft, checked)
                                  }
                                  data-testid={`home-banner-toggle-${realIndex}`}
                                />
                              </label>
                            )}
                          </>
                        )}

                        <Button
                          type="button"
                          size="sm"
                          variant={isExpanded ? 'secondary' : 'outline'}
                          onClick={() => handleToggleExpand(draft.id)}
                          aria-expanded={isExpanded}
                          className="h-8 border-border px-2.5 text-xs"
                          data-testid={`home-banner-edit-toggle-${realIndex}`}
                        >
                          {isExpanded ? (
                            <>
                              <ChevronUp className="h-3.5 w-3.5" />
                              {t('收起', 'Close')}
                            </>
                          ) : (
                            <>
                              <ChevronDown className="h-3.5 w-3.5" />
                              {t('编辑', 'Edit')}
                            </>
                          )}
                        </Button>

                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!canWrite || saving}
                          onClick={() => setPendingDeleteId(draft.id)}
                          aria-label={t('彻底删除 Banner', 'Delete banner')}
                          title={t('彻底删除', 'Delete')}
                          className="h-8 w-8 border-border bg-background p-0 text-red-600 hover:border-red-200 hover:bg-red-50 dark:text-red-400 dark:hover:border-red-800/70 dark:hover:bg-red-950/60"
                          data-testid={`home-banner-delete-${realIndex}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>

                    {/* Accordion Expanded Single-Item Editor */}
                    {isExpanded && (
                      <HomeBannerRowEditor
                        draft={draft}
                        realIndex={realIndex}
                        canWrite={canWrite}
                        saving={saving}
                        pcUploading={pcUploading}
                        mobileUploading={mobileUploading}
                        showTextFields={Boolean(expandedTextIds[draft.id])}
                        onToggleTextFields={() =>
                          setExpandedTextIds(prev => ({
                            ...prev,
                            [draft.id]: !prev[draft.id],
                          }))
                        }
                        onUpdate={updater => updateDraft(realIndex, updater)}
                        onUploadImage={(slot, file) => void handleImageUpload(draft.id, slot, file)}
                        onCollapse={() => {
                          setExpandedId(null)
                          setPinnedInTabId(null)
                        }}
                      />
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Delete Confirmation Dialog */}
      <Dialog
        open={Boolean(pendingDeleteDraft)}
        onOpenChange={open => {
          if (!open) setPendingDeleteId(null)
        }}
      >
        <DialogContent className="max-w-md" data-testid="home-banner-delete-dialog">
          <DialogHeader>
            <DialogTitle>{t('确认彻底删除该 Banner？', 'Delete this banner?')}</DialogTitle>
            <DialogDescription>
              {t(
                '删除后需点击顶部「保存并生效」才会同步到官网；未保存前可随时点击「放弃更改」恢复。',
                'Changes apply to the storefront after you click "Save & Publish". You can discard before saving.'
              )}
            </DialogDescription>
          </DialogHeader>

          {pendingDeleteDraft && (
            <div className="flex items-center gap-3 rounded-lg border border-border bg-muted/40 p-2.5">
              <div className="aspect-[2000/888] w-24 shrink-0 overflow-hidden rounded border border-border bg-muted">
                {pendingDeleteDraft.pcImageUrl.trim() || pendingDeleteDraft.mobileImageUrl.trim() ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={bannerPreviewSrc(
                      pendingDeleteDraft.pcImageUrl.trim() ||
                        pendingDeleteDraft.mobileImageUrl.trim()
                    )}
                    alt={getBannerDisplayTitle(pendingDeleteDraft, locale)}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                    <ImageIcon className="h-4 w-4" />
                  </div>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold text-foreground">
                  {getBannerDisplayTitle(pendingDeleteDraft, locale)}
                </div>
                <div className="mt-0.5 text-[11px] text-muted-foreground tabular-nums">
                  {formatCompactBannerSchedule(pendingDeleteDraft, locale)}
                </div>
              </div>
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setPendingDeleteId(null)}
              data-testid="home-banner-delete-cancel-btn"
            >
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={handleConfirmDelete}
              data-testid="home-banner-delete-confirm-btn"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t('确认删除', 'Delete Banner')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
