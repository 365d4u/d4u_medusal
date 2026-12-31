'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CalendarClock,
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
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { AdminApiError, uploadAdminImageDirect } from '@/lib/api-client'
import {
  bannerPreviewSrc,
  buildHomeBannersSavePayload,
  createEmptyBannerDraft,
  extractHomepageBannersFromValue,
  formatBeijingTimeFromUtcIso,
  formatNewYorkTimeFromBeijingInput,
  getBannerScheduleRangeError,
  reorderHomeBanners,
  resolveBannerDraftStatus,
  translateBannerStatus,
  validateAndSerializeHomeBanners,
  type HomeBannerDraft,
  type HomepageBannerClickAction,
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'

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
      return 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-300'
    case 'ended':
      return 'border-border bg-muted text-muted-foreground'
    case 'disabled':
      return 'border-zinc-200 bg-zinc-100 text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-300'
  }
}

function statusDotClass(status: HomepageBannerStatus): string {
  switch (status) {
    case 'live':
      return 'bg-emerald-600 dark:bg-emerald-400'
    case 'scheduled':
      return 'bg-amber-500 dark:bg-amber-400'
    case 'ended':
      return 'bg-muted-foreground'
    case 'disabled':
      return 'bg-zinc-400 dark:bg-zinc-500'
  }
}

function hasAnyOptionalCopy(draft: HomeBannerDraft): boolean {
  return Boolean(
    draft.alt.trim() ||
      draft.eyebrow.trim() ||
      draft.title.trim() ||
      draft.subtitle.trim() ||
      draft.ctaLabel.trim()
  )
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
  const [dirty, setDirty] = React.useState(false)
  const [saving, setSaving] = React.useState(false)
  const [reloading, setReloading] = React.useState(false)
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null)
  const [hasConflict, setHasConflict] = React.useState(false)
  const [expandedTextIds, setExpandedTextIds] = React.useState<Record<string, boolean>>({})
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
      lastSyncedRevisionRef.current = recordRevision
    }
  }, [record.value, recordRevision])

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

  const statusCounts = React.useMemo(() => {
    const counts: Record<HomepageBannerStatus, number> = {
      live: 0,
      scheduled: 0,
      ended: 0,
      disabled: 0,
    }
    for (const draft of drafts) {
      const status = resolveBannerDraftStatus(draft, serverNowMs)
      counts[status] += 1
    }
    return counts
  }, [drafts, serverNowMs])

  const updateDraft = (index: number, updater: (prev: HomeBannerDraft) => HomeBannerDraft) => {
    setDrafts(prev => prev.map((item, idx) => (idx === index ? updater(item) : item)))
    setDirty(true)
    setErrorMessage(null)
  }

  const handleAddBanner = () => {
    const next = createEmptyBannerDraft()
    setDrafts(prev => [...prev, next])
    setDirty(true)
    setErrorMessage(null)
  }

  const handleDeleteBanner = (index: number) => {
    setDrafts(prev => prev.filter((_, idx) => idx !== index))
    setDirty(true)
    setErrorMessage(null)
  }

  const handleMoveBanner = (from: number, to: number) => {
    setDrafts(prev => reorderHomeBanners(prev, from, to))
    setDirty(true)
    setErrorMessage(null)
  }

  const handleReset = () => {
    setDrafts(extractHomepageBannersFromValue(record.value))
    setDirty(false)
    setErrorMessage(null)
    setHasConflict(false)
    lastSyncedRevisionRef.current = recordRevision
    toast.info(t('已还原为当前已保存的 Banner 排期', 'Reverted to last saved banner schedule'))
  }

  const handleRefreshLatest = async () => {
    if (reloading) return
    setReloading(true)
    setErrorMessage(null)
    forceSyncOnNextRecordRef.current = true
    try {
      await onReloadWebsite()
      setDirty(false)
      setHasConflict(false)
      toast.info(t('已刷新最新首页 Banner 配置', 'Refreshed latest homepage banners'))
    } finally {
      setReloading(false)
    }
  }

  const handleImageUpload = async (
    index: number,
    slot: 'pc' | 'mobile',
    file: File | null | undefined
  ) => {
    if (!file || !canWrite || saving) return
    const draft = drafts[index]
    if (!draft) return
    const slotKey = `${draft.id}:${slot}`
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
          item.id === draft.id
            ? {
                ...item,
                ...(slot === 'pc' ? { pcImageUrl: uploaded.url } : { mobileImageUrl: uploaded.url }),
              }
            : item
        )
      )
      setDirty(true)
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
      if (nextServerNow && Number.isFinite(Date.parse(nextServerNow))) {
        setClockOffsetMs(Date.parse(nextServerNow) - Date.now())
        setNowTickMs(Date.now())
      }
      onSaved({
        value: response.value,
        revision: nextRevision,
        server_now: nextServerNow,
      })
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

  return (
    <Card
      className="border-border bg-card text-card-foreground shadow-none"
      data-testid="home-banners-section"
    >
      <CardHeader className="border-b border-border pb-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1">
            <CardTitle className="flex flex-wrap items-center gap-2 text-base font-semibold tracking-tight text-foreground">
              <ImageIcon className="h-4 w-4 text-foreground" />
              {t('首页 Banner 轮播与定时排期', 'Homepage Hero Banners & Schedule')}
            </CardTitle>
            <CardDescription className="text-xs leading-relaxed text-muted-foreground">
              {t(
                '按列表顺序在前台首页轮播展示，支持一键上下架及按北京时间定时自动切换，保存后立即生效。',
                'Displayed in order on the storefront homepage with one-click visibility and scheduled go-live/end times.'
              )}
            </CardDescription>
            <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted px-2.5 py-0.5 font-medium text-foreground tabular-nums">
                {t(`共 ${drafts.length} 张`, `${drafts.length} total`)}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-medium text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/60 dark:text-emerald-300 tabular-nums">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-600 dark:bg-emerald-400" />
                {t(`展示中 ${statusCounts.live}`, `${statusCounts.live} live`)}
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 font-medium text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/60 dark:text-amber-300 tabular-nums">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-500 dark:bg-amber-400" />
                {t(`待上线 ${statusCounts.scheduled}`, `${statusCounts.scheduled} scheduled`)}
              </span>
              {statusCounts.ended > 0 && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 py-0.5 font-medium text-muted-foreground tabular-nums">
                  {t(`已结束 ${statusCounts.ended}`, `${statusCounts.ended} ended`)}
                </span>
              )}
              {statusCounts.disabled > 0 && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-100 px-2.5 py-0.5 font-medium text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-300 tabular-nums">
                  {t(`已下架 ${statusCounts.disabled}`, `${statusCounts.disabled} hidden`)}
                </span>
              )}
              {serverBeijingNowLabel && (
                <span className="text-muted-foreground tabular-nums">
                  {t(`当前北京时间：${serverBeijingNowLabel}`, `Beijing time: ${serverBeijingNowLabel}`)}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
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
              disabled={!canWrite || saving || hasConflict}
              onClick={handleAddBanner}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
              data-testid="home-banners-add-btn"
            >
              <Plus className="h-3.5 w-3.5" />
              {t('新增 Banner', 'Add Banner')}
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4 pt-5">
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

        {errorMessage && !hasConflict && (
          <Alert variant="destructive" data-testid="home-banners-error-alert">
            <AlertTriangle className="h-4 w-4" />
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        )}

        {drafts.length === 0 ? (
          <div
            className="rounded-lg border border-dashed border-border bg-muted/60 px-6 py-10 text-center"
            data-testid="home-banners-empty"
          >
            <p className="text-sm font-medium text-foreground">
              {t('当前暂无首页 Banner', 'No homepage banners yet')}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {t(
                '点击右上角「新增 Banner」上传活动主图并设定上下架排期。',
                'Click "Add Banner" to upload artwork and schedule display dates.'
              )}
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {drafts.map((draft, idx) => {
              const status = resolveBannerDraftStatus(draft, serverNowMs)
              const startNy = formatNewYorkTimeFromBeijingInput(draft.startsAtBeijing)
              const endNy = formatNewYorkTimeFromBeijingInput(draft.endsAtBeijing)
              const rangeError = getBannerScheduleRangeError(draft, locale)
              const pcSlotKey = `${draft.id}:pc`
              const mobileSlotKey = `${draft.id}:mobile`
              const pcUploading = Boolean(uploadingSlots[pcSlotKey])
              const mobileUploading = Boolean(uploadingSlots[mobileSlotKey])
              const hasCopy = hasAnyOptionalCopy(draft)
              const showTextFields = Boolean(expandedTextIds[draft.id])
              const mobilePreviewSrc = draft.mobileImageUrl.trim() || draft.pcImageUrl.trim()

              return (
                <div
                  key={draft.id}
                  className="rounded-xl border border-border bg-card overflow-hidden"
                  data-testid={`home-banner-card-${idx}`}
                  data-banner-id={draft.id}
                  data-banner-status={status}
                >
                  {/* Card Header: Order, 4-State Status Badge, One-Click Toggle, Sort & Delete */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-muted/60 px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="inline-flex h-6 min-w-7 items-center justify-center rounded-md border border-border bg-background px-1.5 text-xs font-semibold text-foreground tabular-nums">
                        #{idx + 1}
                      </span>
                      <Badge
                        variant="outline"
                        className={`gap-1.5 font-medium ${statusBadgeClass(status)}`}
                        data-testid={`home-banner-status-${idx}`}
                      >
                        <span className={`h-1.5 w-1.5 rounded-full ${statusDotClass(status)}`} />
                        {translateBannerStatus(status, locale)}
                      </Badge>
                      {draft.title.trim() ? (
                        <span className="max-w-[260px] truncate text-xs font-medium text-foreground">
                          {draft.title.trim()}
                        </span>
                      ) : draft.alt.trim() ? (
                        <span className="max-w-[260px] truncate text-xs text-muted-foreground">
                          {draft.alt.trim()}
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          {t('纯图片 Banner', 'Image-only Banner')}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      <label
                        htmlFor={`banner-enabled-${draft.id}`}
                        className="inline-flex items-center gap-2 rounded-full border border-border bg-background px-3 py-1 text-xs font-medium text-foreground cursor-pointer"
                      >
                        <span>{draft.enabled ? t('已上架', 'On') : t('已下架', 'Off')}</span>
                        <Switch
                          id={`banner-enabled-${draft.id}`}
                          checked={draft.enabled}
                          disabled={!canWrite || saving}
                          onCheckedChange={checked =>
                            updateDraft(idx, prev => ({ ...prev, enabled: checked }))
                          }
                          data-testid={`home-banner-toggle-${idx}`}
                        />
                      </label>

                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!canWrite || idx === 0 || saving}
                          onClick={() => handleMoveBanner(idx, idx - 1)}
                          aria-label={t('上移', 'Move up')}
                          className="h-8 w-8 border-border bg-background p-0 text-foreground hover:bg-muted"
                          data-testid={`home-banner-up-${idx}`}
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!canWrite || idx === drafts.length - 1 || saving}
                          onClick={() => handleMoveBanner(idx, idx + 1)}
                          aria-label={t('下移', 'Move down')}
                          className="h-8 w-8 border-border bg-background p-0 text-foreground hover:bg-muted"
                          data-testid={`home-banner-down-${idx}`}
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!canWrite || saving}
                          onClick={() => handleDeleteBanner(idx)}
                          aria-label={t('删除 Banner', 'Delete banner')}
                          className="h-8 w-8 border-border bg-background p-0 text-red-600 hover:border-red-200 hover:bg-red-50 dark:text-red-400 dark:hover:border-red-800/70 dark:hover:bg-red-950/60"
                          data-testid={`home-banner-delete-${idx}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  </div>

                  {/* Card Body */}
                  <div className="space-y-4 p-4">
                    {/* 1. Desktop & Mobile Artwork Uploads + Previews */}
                    <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
                      {/* Desktop Cover (2000×888) */}
                      <div className="space-y-2 rounded-lg border border-border bg-card p-3">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="text-xs font-semibold text-foreground">
                              {t('电脑端封面图', 'Desktop Artwork')}
                            </div>
                            <div className="text-[11px] text-muted-foreground">
                              {t('推荐尺寸 2000 × 888', 'Recommended 2000 × 888')}
                            </div>
                          </div>
                          <label className="inline-flex shrink-0">
                            <input
                              type="file"
                              accept="image/*"
                              className="sr-only"
                              disabled={!canWrite || saving || pcUploading}
                              onChange={e => {
                                const file = e.target.files?.[0]
                                e.target.value = ''
                                void handleImageUpload(idx, 'pc', file)
                              }}
                              data-testid={`home-banner-pc-file-${idx}`}
                            />
                            <span
                              className={`inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-muted px-2.5 text-xs font-medium text-foreground transition-colors ${
                                !canWrite || saving || pcUploading
                                  ? 'opacity-50 pointer-events-none'
                                  : 'cursor-pointer hover:border-primary hover:bg-primary hover:text-primary-foreground'
                              }`}
                            >
                              {pcUploading ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Upload className="h-3.5 w-3.5" />
                              )}
                              {pcUploading ? t('上传中...', 'Uploading...') : t('上传图片', 'Upload')}
                            </span>
                          </label>
                        </div>

                        <div className="relative aspect-[2000/888] w-full overflow-hidden rounded-md border border-border bg-muted">
                          {draft.pcImageUrl.trim() ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={bannerPreviewSrc(draft.pcImageUrl.trim())}
                              alt={draft.alt.trim() || `Desktop Banner #${idx + 1}`}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-muted-foreground">
                              <ImageIcon className="h-5 w-5" />
                              <span className="text-[11px]">
                                {t('暂未设置电脑端图片（2000×888）', 'No desktop image yet (2000×888)')}
                              </span>
                            </div>
                          )}
                        </div>

                        <Input
                          value={draft.pcImageUrl}
                          disabled={!canWrite || saving}
                          placeholder={t('或粘贴电脑端图片链接（https://...）', 'Or paste desktop image URL')}
                          onChange={e => {
                            const val = e.target.value
                            updateDraft(idx, prev => ({ ...prev, pcImageUrl: val }))
                          }}
                          className="h-8 border-border bg-background text-xs"
                          data-testid={`home-banner-pc-url-${idx}`}
                        />
                      </div>

                      {/* Mobile Cover (1200×1200) */}
                      <div className="space-y-2 rounded-lg border border-border bg-card p-3">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <div className="text-xs font-semibold text-foreground">
                              {t('手机端封面图', 'Mobile Artwork')}
                            </div>
                            <div className="text-[11px] text-muted-foreground">
                              {t('推荐尺寸 1200 × 1200（留空沿用电脑端）', 'Recommended 1200 × 1200 (optional)')}
                            </div>
                          </div>
                          <label className="inline-flex shrink-0">
                            <input
                              type="file"
                              accept="image/*"
                              className="sr-only"
                              disabled={!canWrite || saving || mobileUploading}
                              onChange={e => {
                                const file = e.target.files?.[0]
                                e.target.value = ''
                                void handleImageUpload(idx, 'mobile', file)
                              }}
                              data-testid={`home-banner-mobile-file-${idx}`}
                            />
                            <span
                              className={`inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md border border-border bg-muted px-2.5 text-xs font-medium text-foreground transition-colors ${
                                !canWrite || saving || mobileUploading
                                  ? 'opacity-50 pointer-events-none'
                                  : 'cursor-pointer hover:border-primary hover:bg-primary hover:text-primary-foreground'
                              }`}
                            >
                              {mobileUploading ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Upload className="h-3.5 w-3.5" />
                              )}
                              {mobileUploading ? t('上传中...', 'Uploading...') : t('上传图片', 'Upload')}
                            </span>
                          </label>
                        </div>

                        <div className="flex items-center gap-3">
                          <div className="relative h-[108px] w-[108px] shrink-0 overflow-hidden rounded-md border border-border bg-muted">
                            {mobilePreviewSrc ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img
                                src={bannerPreviewSrc(mobilePreviewSrc)}
                                alt={draft.alt.trim() || `Mobile Banner #${idx + 1}`}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <div className="flex h-full w-full flex-col items-center justify-center gap-1 text-muted-foreground">
                                <ImageIcon className="h-4 w-4" />
                                <span className="text-[10px]">1200×1200</span>
                              </div>
                            )}
                          </div>
                          <div className="flex-1 space-y-1.5 min-w-0">
                            <p className="text-[11px] leading-relaxed text-muted-foreground">
                              {draft.mobileImageUrl.trim()
                                ? t('已配置独立手机端方图。', 'Using dedicated 1:1 mobile artwork.')
                                : draft.pcImageUrl.trim()
                                  ? t('当前留空，手机端将自动沿用电脑端图片。', 'Blank — mobile will fall back to desktop artwork.')
                                  : t('上传 1:1 方图可让手机首屏文字更清晰。', 'Upload a 1:1 square image for crisp mobile display.')}
                            </p>
                            <Input
                              value={draft.mobileImageUrl}
                              disabled={!canWrite || saving}
                              placeholder={t('或粘贴手机端图片链接（可选）', 'Or paste mobile image URL (optional)')}
                              onChange={e => {
                                const val = e.target.value
                                updateDraft(idx, prev => ({ ...prev, mobileImageUrl: val }))
                              }}
                              className="h-8 border-border bg-background text-xs"
                              data-testid={`home-banner-mobile-url-${idx}`}
                            />
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* 2. Scheduling Panel (Beijing Time UTC+8 -> Real-time US Eastern EST/EDT) */}
                    <div className="rounded-lg border border-border bg-muted/60 p-3.5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                          <CalendarClock className="h-3.5 w-3.5 text-foreground" />
                          {t('定时上下架排期（按北京时间 UTC+8 设置）', 'Schedule (Beijing Time, UTC+8)')}
                        </div>
                        <span className="text-[11px] text-muted-foreground">
                          {t(
                            '实时对照美东时间（自动适配冬/夏令时），到点前台自动切换',
                            'Live US Eastern (EST/EDT) preview — storefront switches automatically on time'
                          )}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                        {/* Starts At */}
                        <div className="space-y-1.5 rounded-md border border-border bg-card p-3">
                          <div className="flex items-center justify-between gap-2">
                            <Label
                              htmlFor={`banner-start-${draft.id}`}
                              className="text-xs font-medium text-foreground"
                            >
                              {t('定时上架时间（北京时间）', 'Start Time (Beijing)')}
                            </Label>
                            {draft.startsAtBeijing && canWrite && !saving && (
                              <button
                                type="button"
                                onClick={() =>
                                  updateDraft(idx, prev => ({ ...prev, startsAtBeijing: '' }))
                                }
                                className="inline-flex items-center gap-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                                data-testid={`home-banner-start-clear-${idx}`}
                              >
                                <X className="h-3 w-3" />
                                {t('清除', 'Clear')}
                              </button>
                            )}
                          </div>
                          <Input
                            id={`banner-start-${draft.id}`}
                            type="datetime-local"
                            value={draft.startsAtBeijing}
                            disabled={!canWrite || saving}
                            onChange={e => {
                              const val = e.target.value
                              updateDraft(idx, prev => ({ ...prev, startsAtBeijing: val }))
                            }}
                            className="h-8 border-border bg-background text-xs tabular-nums"
                            data-testid={`home-banner-start-${idx}`}
                          />
                          <div
                            className="text-[11px] text-muted-foreground tabular-nums"
                            data-testid={`home-banner-start-ny-${idx}`}
                          >
                            {startNy ? (
                              <span className="inline-flex items-center gap-1 font-medium text-foreground">
                                <span className="text-muted-foreground font-normal">
                                  {t('对应美东时间：', 'US Eastern: ')}
                                </span>
                                {startNy}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">
                                {t('留空 = 保存后立即生效', 'Leave blank to go live immediately')}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Ends At */}
                        <div className="space-y-1.5 rounded-md border border-border bg-card p-3">
                          <div className="flex items-center justify-between gap-2">
                            <Label
                              htmlFor={`banner-end-${draft.id}`}
                              className="text-xs font-medium text-foreground"
                            >
                              {t('定时下架时间（北京时间）', 'End Time (Beijing)')}
                            </Label>
                            {draft.endsAtBeijing && canWrite && !saving && (
                              <button
                                type="button"
                                onClick={() =>
                                  updateDraft(idx, prev => ({ ...prev, endsAtBeijing: '' }))
                                }
                                className="inline-flex items-center gap-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                                data-testid={`home-banner-end-clear-${idx}`}
                              >
                                <X className="h-3 w-3" />
                                {t('清除', 'Clear')}
                              </button>
                            )}
                          </div>
                          <Input
                            id={`banner-end-${draft.id}`}
                            type="datetime-local"
                            value={draft.endsAtBeijing}
                            disabled={!canWrite || saving}
                            onChange={e => {
                              const val = e.target.value
                              updateDraft(idx, prev => ({ ...prev, endsAtBeijing: val }))
                            }}
                            className="h-8 border-border bg-background text-xs tabular-nums"
                            data-testid={`home-banner-end-${idx}`}
                          />
                          <div
                            className="text-[11px] text-muted-foreground tabular-nums"
                            data-testid={`home-banner-end-ny-${idx}`}
                          >
                            {endNy ? (
                              <span className="inline-flex items-center gap-1 font-medium text-foreground">
                                <span className="text-muted-foreground font-normal">
                                  {t('对应美东时间：', 'US Eastern: ')}
                                </span>
                                {endNy}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">
                                {t('留空 = 长期展示直至手动下架', 'Leave blank to display indefinitely')}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {rangeError && (
                        <p
                          className="text-xs font-medium text-red-600 dark:text-red-400"
                          data-testid={`home-banner-range-error-${idx}`}
                        >
                          {rangeError}
                        </p>
                      )}
                    </div>

                    {/* 3. Click Action & Live Sale Toggle */}
                    <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start">
                      <div className="space-y-2.5">
                        <div className="text-xs font-semibold text-foreground">
                          {t('点击行为', 'Click Behavior')}
                        </div>
                        <div
                          className="flex flex-wrap gap-2"
                          role="radiogroup"
                          aria-label={t('点击行为', 'Click Behavior')}
                        >
                          {(
                            [
                              {
                                value: 'link',
                                icon: Link2,
                                zh: '跳转链接',
                                en: 'Open Link',
                              },
                              {
                                value: 'contact_menu',
                                icon: MessageSquare,
                                zh: '呼出 Message Us 联系菜单',
                                en: 'Open Message Us Menu',
                              },
                              {
                                value: 'none',
                                icon: MinusCircle,
                                zh: '纯展示（不可点击）',
                                en: 'Display Only',
                              },
                            ] as const
                          ).map(option => {
                            const Icon = option.icon
                            const active = draft.clickAction === option.value
                            return (
                              <button
                                key={option.value}
                                type="button"
                                role="radio"
                                aria-checked={active}
                                disabled={!canWrite || saving}
                                onClick={() =>
                                  updateDraft(idx, prev => ({
                                    ...prev,
                                    clickAction: option.value as HomepageBannerClickAction,
                                  }))
                                }
                                data-testid={`home-banner-action-${idx}-${option.value}`}
                                className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer disabled:opacity-50 ${
                                  active
                                    ? 'border-primary bg-primary text-primary-foreground'
                                    : 'border-border bg-background text-foreground hover:bg-muted'
                                }`}
                              >
                                <Icon className="h-3.5 w-3.5" />
                                {t(option.zh, option.en)}
                              </button>
                            )
                          })}
                        </div>

                        {draft.clickAction === 'link' ? (
                          <div className="space-y-1">
                            <Label
                              htmlFor={`banner-link-${draft.id}`}
                              className="text-[11px] text-muted-foreground"
                            >
                              {t('跳转地址（必填，支持站内路径如 /shop 或完整网址）', 'Destination Link (required, e.g. /shop or https://...)')}
                            </Label>
                            <Input
                              id={`banner-link-${draft.id}`}
                              value={draft.linkUrl}
                              disabled={!canWrite || saving}
                              placeholder="/shop"
                              onChange={e => {
                                const val = e.target.value
                                updateDraft(idx, prev => ({ ...prev, linkUrl: val }))
                              }}
                              className="h-8 border-border bg-background text-xs"
                              data-testid={`home-banner-link-${idx}`}
                            />
                          </div>
                        ) : draft.clickAction === 'contact_menu' ? (
                          <p className="text-[11px] text-muted-foreground">
                            {t(
                              '访客点击 Banner 时留在首页，直接弹出右下角 Message Us 联系菜单。',
                              'Clicking the banner opens the Message Us contact menu right on the homepage.'
                            )}
                          </p>
                        ) : (
                          <p className="text-[11px] text-muted-foreground">
                            {t(
                              '纯视觉海报展示，前台不绑定点击跳转，不会自动附加默认链接。',
                              'Pure visual display — no click link or default fallback will be added.'
                            )}
                          </p>
                        )}
                      </div>

                      {/* Live Sale Switch */}
                      <div className="rounded-lg border border-border bg-muted/60 px-3.5 py-2.5 lg:min-w-[240px]">
                        <div className="flex items-center justify-between gap-3">
                          <Label
                            htmlFor={`banner-live-sale-${draft.id}`}
                            className="flex items-center gap-1.5 text-xs font-medium text-foreground cursor-pointer"
                          >
                            <Radio className="h-3.5 w-3.5 text-foreground" />
                            {t('直播专场时保留展示', 'Keep During Live Sale')}
                          </Label>
                          <Switch
                            id={`banner-live-sale-${draft.id}`}
                            checked={draft.showDuringLiveSale}
                            disabled={!canWrite || saving}
                            onCheckedChange={checked =>
                              updateDraft(idx, prev => ({
                                ...prev,
                                showDuringLiveSale: checked,
                              }))
                            }
                            data-testid={`home-banner-live-sale-${idx}`}
                          />
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                          {t(
                            '开启后，官网有直播热卖商品时该 Banner 仍保留展示。',
                            'When enabled, this banner remains visible while Live Sale products are active.'
                          )}
                        </p>
                      </div>
                    </div>

                    {/* 4. Optional Collapsible Text Overlay & Accessibility Copy */}
                    <div className="border-t border-border pt-3">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedTextIds(prev => ({
                            ...prev,
                            [draft.id]: !showTextFields,
                          }))
                        }
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                        data-testid={`home-banner-copy-toggle-${idx}`}
                      >
                        {showTextFields ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                        {t(
                          '可选文字与无障碍说明（纯图 Banner 可全部留空）',
                          'Optional Copy & Alt Text (leave blank for image-only banners)'
                        )}
                        {hasCopy && !showTextFields && (
                          <span className="ml-1 rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-medium text-foreground">
                            {t('已填说明', 'Filled')}
                          </span>
                        )}
                      </button>

                      {showTextFields && (
                        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                          <div className="space-y-1 md:col-span-2">
                            <Label
                              htmlFor={`banner-alt-${draft.id}`}
                              className="text-[11px] text-muted-foreground"
                            >
                              {t('图片说明（无障碍与搜索描述）', 'Image Description (Alt Text)')}
                            </Label>
                            <Input
                              id={`banner-alt-${draft.id}`}
                              value={draft.alt}
                              disabled={!canWrite || saving}
                              placeholder={t('例如：2027 新年定制活动主图', 'e.g. New Year Custom Jewelry Campaign')}
                              onChange={e => {
                                const val = e.target.value
                                updateDraft(idx, prev => ({ ...prev, alt: val }))
                              }}
                              className="h-8 border-border bg-background text-xs"
                              data-testid={`home-banner-alt-${idx}`}
                            />
                          </div>
                          <div className="space-y-1">
                            <Label
                              htmlFor={`banner-eyebrow-${draft.id}`}
                              className="text-[11px] text-muted-foreground"
                            >
                              {t('眉标（可选）', 'Eyebrow (Optional)')}
                            </Label>
                            <Input
                              id={`banner-eyebrow-${draft.id}`}
                              value={draft.eyebrow}
                              disabled={!canWrite || saving}
                              placeholder={t('留空则不显示', 'Optional')}
                              onChange={e => {
                                const val = e.target.value
                                updateDraft(idx, prev => ({ ...prev, eyebrow: val }))
                              }}
                              className="h-8 border-border bg-background text-xs"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label
                              htmlFor={`banner-title-${draft.id}`}
                              className="text-[11px] text-muted-foreground"
                            >
                              {t('主标题（可选）', 'Headline (Optional)')}
                            </Label>
                            <Input
                              id={`banner-title-${draft.id}`}
                              value={draft.title}
                              disabled={!canWrite || saving}
                              placeholder={t('留空则不显示', 'Optional')}
                              onChange={e => {
                                const val = e.target.value
                                updateDraft(idx, prev => ({ ...prev, title: val }))
                              }}
                              className="h-8 border-border bg-background text-xs"
                              data-testid={`home-banner-title-${idx}`}
                            />
                          </div>
                          <div className="space-y-1">
                            <Label
                              htmlFor={`banner-subtitle-${draft.id}`}
                              className="text-[11px] text-muted-foreground"
                            >
                              {t('副标题（可选）', 'Subtitle (Optional)')}
                            </Label>
                            <Input
                              id={`banner-subtitle-${draft.id}`}
                              value={draft.subtitle}
                              disabled={!canWrite || saving}
                              placeholder={t('留空则不显示', 'Optional')}
                              onChange={e => {
                                const val = e.target.value
                                updateDraft(idx, prev => ({ ...prev, subtitle: val }))
                              }}
                              className="h-8 border-border bg-background text-xs"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label
                              htmlFor={`banner-cta-${draft.id}`}
                              className="text-[11px] text-muted-foreground"
                            >
                              {t('按钮文案（可选）', 'Button Label (Optional)')}
                            </Label>
                            <Input
                              id={`banner-cta-${draft.id}`}
                              value={draft.ctaLabel}
                              disabled={!canWrite || saving}
                              placeholder={t('留空则不显示', 'Optional')}
                              onChange={e => {
                                const val = e.target.value
                                updateDraft(idx, prev => ({ ...prev, ctaLabel: val }))
                              }}
                              className="h-8 border-border bg-background text-xs"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {/* Sticky Footer Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
          <div className="flex items-center gap-2">
            {dirty && (
              <Badge
                variant="warning"
                data-testid="home-banners-dirty-badge"
              >
                {t('有未保存的 Banner 排期修改', 'Unsaved banner changes')}
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!canWrite || !dirty || saving}
              onClick={handleReset}
              className="border-border bg-background text-foreground hover:bg-muted"
              data-testid="home-banners-reset-btn"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t('还原更改', 'Reset')}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={!canWrite || saving || hasConflict || !dirty}
              onClick={() => void handleSave()}
              className="bg-primary text-primary-foreground hover:bg-primary/90"
              data-testid="home-banners-save-btn"
            >
              {saving ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Save className="h-3.5 w-3.5" />
              )}
              {saving
                ? t('保存中...', 'Saving...')
                : t('保存 Banner 排期', 'Save Banner Schedule')}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
