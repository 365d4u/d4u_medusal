'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Eye,
  EyeOff,
  Film,
  Image as ImageIcon,
  Loader2,
  MessageSquareText,
  Play,
  Plus,
  Send,
  Trash2,
  Upload,
} from 'lucide-react'
import {
  computeStageVersionCapacity,
  formatUnifiedOrderError,
  isStageMediaConflictError,
  resolveStageVersionVisibility,
  translateStageMediaBucket,
  unifiedOrdersApi,
  type OrderStageMediaBucket,
  type OrderStageMediaGroup,
  type OrderStageMediaResponse,
  type UnifiedOrderStageMedia,
} from '@/lib/unified-orders-api'
import {
  STAGE_MEDIA_FILE_ACCEPT,
  formatStageMediaUploadProgress,
  uploadOrderStageMediaDirect,
  type StageMediaUploadProgressEvent,
} from '@/lib/stage-media-upload'
import { formatDateTime } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import {
  countVisibleMediaInVersion,
  isAdminOrderStageLiveChatNoticeEnabled,
} from '@/lib/stage-live-chat-notice-helpers'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

type StageMediaItem = OrderStageMediaResponse['media']

export interface StageMediaManagerProps {
  orderId: string
  groups: OrderStageMediaGroup[]
  onRefreshOrder: () => Promise<void>
  onOpenLightbox: (media: UnifiedOrderStageMedia) => void
  onOpenStageNotice?: (stageBucket: OrderStageMediaBucket, versionNo: number) => void
}

interface BucketUploadState {
  currentIndex: number
  totalCount: number
  progressText: string
}

const MAX_REVISION_NOTE_LENGTH = 2000

export function StageMediaManager({
  orderId,
  groups,
  onRefreshOrder,
  onOpenLightbox,
  onOpenStageNotice,
}: StageMediaManagerProps) {
  const { locale, t } = useAdminI18n()
  const stageLiveChatNoticeEnabled = isAdminOrderStageLiveChatNoticeEnabled()

  const [selectedVersions, setSelectedVersions] = React.useState<
    Partial<Record<OrderStageMediaBucket, number>>
  >({})
  const [uploadStateByBucket, setUploadStateByBucket] = React.useState<
    Partial<Record<OrderStageMediaBucket, BucketUploadState>>
  >({})
  const [bucketErrors, setBucketErrors] = React.useState<
    Partial<Record<OrderStageMediaBucket, string>>
  >({})
  const [togglingMediaId, setTogglingMediaId] = React.useState<string | null>(null)
  const [togglingVersion, setTogglingVersion] = React.useState<{
    bucket: OrderStageMediaBucket
    versionNo: number
    targetVisible: boolean
  } | null>(null)

  // New Version solid dialog state
  const [newVersionTarget, setNewVersionTarget] = React.useState<OrderStageMediaGroup | null>(null)
  const [revisionNoteInput, setRevisionNoteInput] = React.useState('')
  const [creatingVersion, setCreatingVersion] = React.useState(false)
  const [newVersionError, setNewVersionError] = React.useState<string | null>(null)

  const fileInputRefs = React.useRef<
    Partial<Record<OrderStageMediaBucket, HTMLInputElement | null>>
  >({})

  // Reset local selection & errors whenever the order changes
  React.useEffect(() => {
    setSelectedVersions({})
    setUploadStateByBucket({})
    setBucketErrors({})
    setTogglingVersion(null)
    setNewVersionTarget(null)
    setRevisionNoteInput('')
    setNewVersionError(null)
  }, [orderId])

  const totalVisibleCount = React.useMemo(
    () => groups.reduce((sum, group) => sum + group.media_count, 0),
    [groups]
  )

  const resolveActiveVersion = (group: OrderStageMediaGroup) => {
    const selectedNo = selectedVersions[group.bucket]
    if (selectedNo !== undefined) {
      const matched = group.versions.find(v => v.version_no === selectedNo)
      if (matched) return matched
    }
    return (
      group.versions.find(v => v.version_no === group.latest_version_no) ??
      group.versions[0] ?? {
        id: null,
        stage_bucket: group.bucket,
        version_no: group.latest_version_no || 1,
        revision_note: null,
        created_by: null,
        created_at: null,
        media: [] as StageMediaItem[],
      }
    )
  }

  const handleOpenNewVersionDialog = (group: OrderStageMediaGroup) => {
    if (!group.can_create_version) return
    setNewVersionTarget(group)
    setRevisionNoteInput('')
    setNewVersionError(null)
  }

  const handleSubmitNewVersion = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!newVersionTarget) return
    const trimmedNote = revisionNoteInput.trim()
    if (trimmedNote.length > MAX_REVISION_NOTE_LENGTH) {
      setNewVersionError(
        t(
          `修改意见最多 ${MAX_REVISION_NOTE_LENGTH} 字。`,
          `Revision note must be at most ${MAX_REVISION_NOTE_LENGTH} characters.`
        )
      )
      return
    }

    setCreatingVersion(true)
    setNewVersionError(null)
    try {
      const res = await unifiedOrdersApi.createStageMediaVersion(orderId, {
        stage_bucket: newVersionTarget.bucket,
        ...(trimmedNote ? { revision_note: trimmedNote } : {}),
      })
      const bucket = newVersionTarget.bucket
      const createdNo = res.version.version_no
      setSelectedVersions(prev => ({ ...prev, [bucket]: createdNo }))
      setBucketErrors(prev => ({ ...prev, [bucket]: undefined }))
      setNewVersionTarget(null)
      setRevisionNoteInput('')
      toast.success(
        t(
          `已创建「${translateStageMediaBucket(bucket, locale)}」v${createdNo}`,
          `Created ${translateStageMediaBucket(bucket, locale)} v${createdNo}`
        )
      )
      await onRefreshOrder()
    } catch (err) {
      const msg = formatUnifiedOrderError(err, locale)
      setNewVersionError(msg)
      if (isStageMediaConflictError(err)) {
        await onRefreshOrder()
      }
    } finally {
      setCreatingVersion(false)
    }
  }

  const handleFilesSelected = async (
    group: OrderStageMediaGroup,
    versionNo: number,
    currentRegisteredCount: number,
    fileList: FileList | null
  ) => {
    if (!fileList || fileList.length === 0) return
    const files = Array.from(fileList)
    const bucket = group.bucket

    // Clear native input so selecting the same file again still triggers onChange
    const inputEl = fileInputRefs.current[bucket]
    if (inputEl) inputEl.value = ''

    const capacity = computeStageVersionCapacity(
      currentRegisteredCount,
      group.max_items_per_version
    )
    if (capacity.remainingSlots === 0) {
      const msg = t(
        `当前版本已达 ${capacity.maxItems} 个素材上限，可点击「新建版本」继续添加`,
        `This version has reached the ${capacity.maxItems}-item limit. Click "New Version" to add more.`
      )
      setBucketErrors(prev => ({ ...prev, [bucket]: msg }))
      toast.error(msg)
      return
    }
    if (files.length > capacity.remainingSlots) {
      const msg = t(
        `当前版本最多还可添加 ${capacity.remainingSlots} 个素材（已使用 ${capacity.countLabel}），请减少所选文件或点击「新建版本」继续添加`,
        `This version can accept at most ${capacity.remainingSlots} more file(s) (${capacity.countLabel} used). Select fewer files or create a new version.`
      )
      setBucketErrors(prev => ({ ...prev, [bucket]: msg }))
      toast.error(msg)
      return
    }

    setBucketErrors(prev => ({ ...prev, [bucket]: undefined }))
    let uploadedCount = 0
    let shouldRefresh = false

    try {
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i]
        setUploadStateByBucket(prev => ({
          ...prev,
          [bucket]: {
            currentIndex: i + 1,
            totalCount: files.length,
            progressText: t('正在准备文件…', 'Preparing file…'),
          },
        }))

        const handleProgress = (event: StageMediaUploadProgressEvent) => {
          setUploadStateByBucket(prev => ({
            ...prev,
            [bucket]: {
              currentIndex: i + 1,
              totalCount: files.length,
              progressText: formatStageMediaUploadProgress(event, locale),
            },
          }))
        }

        try {
          await uploadOrderStageMediaDirect({
            orderId,
            stageBucket: bucket,
            versionNo,
            file,
            isVisible: true,
            locale,
            onProgress: handleProgress,
          })
          uploadedCount += 1
          shouldRefresh = true
        } catch (err) {
          const msg = formatUnifiedOrderError(err, locale)
          setBucketErrors(prev => ({ ...prev, [bucket]: msg }))
          toast.error(msg)
          if (isStageMediaConflictError(err)) {
            shouldRefresh = true
          }
          break
        }
      }

      if (uploadedCount > 0) {
        setSelectedVersions(prev => ({ ...prev, [bucket]: versionNo }))
        toast.success(
          t(
            `已添加 ${uploadedCount} 个「${translateStageMediaBucket(bucket, locale)}」v${versionNo} 素材`,
            `Added ${uploadedCount} file(s) to ${translateStageMediaBucket(bucket, locale)} v${versionNo}`
          )
        )
      }
    } finally {
      setUploadStateByBucket(prev => {
        const next = { ...prev }
        delete next[bucket]
        return next
      })
      if (shouldRefresh) {
        await onRefreshOrder()
      }
    }
  }

  const handleDelete = async (media: StageMediaItem) => {
    if (togglingMediaId || togglingVersion || !window.confirm(t('删除这份素材？', 'Delete this file?'))) return
    setTogglingMediaId(media.id)
    try {
      await unifiedOrdersApi.deleteStageMedia(orderId, media.id)
      await onRefreshOrder()
    } catch (err) {
      toast.error(formatUnifiedOrderError(err, locale))
    } finally {
      setTogglingMediaId(null)
    }
  }

  const handleToggleVisibility = async (
    bucket: OrderStageMediaBucket,
    media: StageMediaItem
  ) => {
    if (togglingMediaId || togglingVersion) return
    setTogglingMediaId(media.id)
    setBucketErrors(prev => ({ ...prev, [bucket]: undefined }))
    const nextVisible = !media.is_visible
    try {
      await unifiedOrdersApi.updateStageMediaVisibility(orderId, media.id, {
        is_visible: nextVisible,
      })
      toast.success(
        nextVisible
          ? t('素材已设为公开可见', 'Media set to visible')
          : t('素材已隐藏', 'Media hidden')
      )
      await onRefreshOrder()
    } catch (err) {
      const msg = formatUnifiedOrderError(err, locale)
      setBucketErrors(prev => ({ ...prev, [bucket]: msg }))
      toast.error(msg)
      if (isStageMediaConflictError(err)) {
        await onRefreshOrder()
      }
    } finally {
      setTogglingMediaId(null)
    }
  }

  const handleToggleVersionVisibility = async (
    bucket: OrderStageMediaBucket,
    versionNo: number,
    nextVisible: boolean
  ) => {
    if (togglingMediaId || togglingVersion) return
    setTogglingVersion({ bucket, versionNo, targetVisible: nextVisible })
    setBucketErrors(prev => ({ ...prev, [bucket]: undefined }))
    try {
      const res = await unifiedOrdersApi.updateStageMediaVersionVisibility(orderId, {
        stage_bucket: bucket,
        version_no: versionNo,
        is_visible: nextVisible,
      })
      if (res.updated_count === 0) {
        toast.success(
          nextVisible
            ? t(`v${versionNo} 素材已全部公开`, `All v${versionNo} media are already visible`)
            : t(`v${versionNo} 素材已全部隐藏`, `All v${versionNo} media are already hidden`)
        )
      } else {
        toast.success(
          nextVisible
            ? t(
                `已公开 v${versionNo} 共 ${res.updated_count} 个素材`,
                `Shown ${res.updated_count} item(s) in v${versionNo}`
              )
            : t(
                `已隐藏 v${versionNo} 共 ${res.updated_count} 个素材`,
                `Hidden ${res.updated_count} item(s) in v${versionNo}`
              )
        )
      }
      await onRefreshOrder()
    } catch (err) {
      const msg = formatUnifiedOrderError(err, locale)
      setBucketErrors(prev => ({ ...prev, [bucket]: msg }))
      toast.error(msg)
      if (isStageMediaConflictError(err)) {
        await onRefreshOrder()
      }
    } finally {
      setTogglingVersion(null)
    }
  }

  return (
    <>
      <section
        className="rounded-xl border border-[#E5E2DC] bg-card p-4 space-y-4 dark:border-border"
        data-testid="detail-stage-media-section"
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">
            {t('阶段素材', 'Stage Media')}
          </h3>
          <Badge variant="muted" className="tabular-nums" data-testid="stage-media-total-count">
            {totalVisibleCount}
          </Badge>
        </div>

        <div className="space-y-3">
          {groups.map((group, idx) => {
            const stageLabel = translateStageMediaBucket(group.bucket, locale)
            const activeVersion = resolveActiveVersion(group)
            const capacity = computeStageVersionCapacity(
              activeVersion.media.length,
              group.max_items_per_version
            )
            const versionVisibility = resolveStageVersionVisibility(activeVersion.media)
            const visibleCountInVersion = countVisibleMediaInVersion(activeVersion.media)
            const isBulkShowing =
              togglingVersion?.bucket === group.bucket &&
              togglingVersion.versionNo === activeVersion.version_no &&
              togglingVersion.targetVisible === true
            const isBulkHiding =
              togglingVersion?.bucket === group.bucket &&
              togglingVersion.versionNo === activeVersion.version_no &&
              togglingVersion.targetVisible === false
            const isAnyVisibilityBusy = Boolean(togglingVersion) || Boolean(togglingMediaId)
            const uploadState = uploadStateByBucket[group.bucket]
            const isUploading = Boolean(uploadState)
            const bucketError = bucketErrors[group.bucket]

            return (
              <div
                key={group.bucket}
                data-testid={`stage-media-bucket-${group.bucket}`}
                data-unlocked="true"
                className="rounded-lg border border-[#E5E2DC] bg-background p-3.5 space-y-3 dark:border-border"
              >
                {/* Stage Header */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="text-xs font-semibold text-foreground">
                      {`${idx + 1}. ${stageLabel}`}
                    </span>
                    <Badge variant="muted" className="px-1.5 py-0 text-[10px] tabular-nums">
                      {t(`可见 ${group.media_count}`, `${group.media_count} visible`)}
                    </Badge>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={!group.can_create_version || isUploading}
                      title={
                        group.can_create_version
                          ? t('基于当前版本新建下一版本', 'Create a new version')
                          : t(
                              '当前最新版本需至少有 1 个可见素材后才能新建版本',
                              'Add at least one visible file to the latest version first'
                            )
                      }
                      onClick={() => handleOpenNewVersionDialog(group)}
                      className="h-7 px-2.5 text-xs bg-background"
                      data-testid={`stage-new-version-btn-${group.bucket}`}
                    >
                      <Plus className="h-3 w-3" />
                      {t('新建版本', 'New Version')}
                    </Button>

                    <Button
                      type="button"
                      size="sm"
                      disabled={isUploading || capacity.isFull}
                      title={
                        capacity.isFull
                          ? t(
                              `当前版本已达 ${capacity.maxItems} 个素材上限，可点击「新建版本」继续添加`,
                              `This version has reached the ${capacity.maxItems}-item limit. Create a new version to add more.`
                            )
                          : t(
                              `添加素材（当前版本剩余 ${capacity.remainingSlots} 个名额）`,
                              `Add media (${capacity.remainingSlots} slot(s) remaining)`
                            )
                      }
                      onClick={() => fileInputRefs.current[group.bucket]?.click()}
                      className="h-7 bg-[#0B0B0B] px-2.5 text-xs text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
                      data-testid={`stage-add-media-btn-${group.bucket}`}
                    >
                      {isUploading ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Upload className="h-3 w-3" />
                      )}
                      {t('添加素材', 'Add Media')}
                    </Button>

                    <input
                      ref={el => {
                        fileInputRefs.current[group.bucket] = el
                      }}
                      type="file"
                      accept={STAGE_MEDIA_FILE_ACCEPT}
                      multiple
                      className="hidden"
                      data-testid={`stage-file-input-${group.bucket}`}
                      onChange={e =>
                        void handleFilesSelected(
                          group,
                          activeVersion.version_no,
                          activeVersion.media.length,
                          e.target.files
                        )
                      }
                    />
                  </div>
                </div>

                {/* Upload Progress Bar (Solid Minimalist) */}
                {uploadState ? (
                  <div
                    className="flex items-center justify-between gap-2 rounded-md border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-xs text-foreground dark:border-border dark:bg-muted/50"
                    data-testid={`stage-upload-progress-${group.bucket}`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-foreground" />
                      <span className="truncate font-medium">{uploadState.progressText}</span>
                    </div>
                    {uploadState.totalCount > 1 ? (
                      <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                        {uploadState.currentIndex}/{uploadState.totalCount}
                      </span>
                    ) : null}
                  </div>
                ) : null}

                {/* Bucket Error Banner */}
                {bucketError ? (
                  <div
                    className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
                    data-testid={`stage-bucket-error-${group.bucket}`}
                  >
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{bucketError}</span>
                  </div>
                ) : null}

                {/* Version Switcher + Revision Note + Media Grid */}
                <div className="space-y-2.5">
                  {/* Version Tabs + Per-Version Capacity Counter */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div
                      className="flex flex-wrap items-center gap-1.5"
                      data-testid={`stage-version-tabs-${group.bucket}`}
                    >
                      {group.versions.map(ver => {
                        const isSelected = ver.version_no === activeVersion.version_no
                        return (
                          <button
                            key={ver.version_no}
                            type="button"
                            onClick={() => {
                              setSelectedVersions(prev => ({
                                ...prev,
                                [group.bucket]: ver.version_no,
                              }))
                              setBucketErrors(prev => ({ ...prev, [group.bucket]: undefined }))
                            }}
                            data-testid={`stage-version-tab-${group.bucket}-v${ver.version_no}`}
                            aria-pressed={isSelected}
                            className={
                              isSelected
                                ? 'inline-flex items-center gap-1 rounded-md border border-[#0B0B0B] bg-[#0B0B0B] px-2 py-0.5 font-mono text-[11px] font-semibold text-white cursor-pointer dark:border-primary dark:bg-primary dark:text-primary-foreground'
                                : 'inline-flex items-center gap-1 rounded-md border border-[#E5E2DC] bg-background px-2 py-0.5 font-mono text-[11px] font-medium text-foreground hover:border-[#0B0B0B] cursor-pointer dark:border-border'
                            }
                          >
                            <span>v{ver.version_no}</span>
                            {ver.media.length > 0 ? (
                              <span
                                className={
                                  isSelected
                                    ? 'text-[10px] text-white/75 dark:text-primary-foreground/75 tabular-nums'
                                    : 'text-[10px] text-muted-foreground tabular-nums'
                                }
                              >
                                ({ver.media.length}/{capacity.maxItems})
                              </span>
                            ) : null}
                          </button>
                        )
                      })}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {stageLiveChatNoticeEnabled && onOpenStageNotice ? (
                        <button
                          type="button"
                          disabled={visibleCountInVersion === 0 || isUploading}
                          title={
                            visibleCountInVersion > 0
                              ? t(
                                  '将该版本公开素材直发至客户官网 Live Chat',
                                  'Send visible media from this version to customer Live Chat'
                                )
                              : t(
                                  '当前版本暂无公开素材，添加并公开后可发送阶段通知',
                                  'Add visible media to this version before sending'
                                )
                          }
                          onClick={() => onOpenStageNotice(group.bucket, activeVersion.version_no)}
                          data-testid={`stage-send-notice-btn-${group.bucket}`}
                          className="inline-flex items-center gap-1 rounded border border-[#0B0B0B] bg-[#0B0B0B] px-2 py-0.5 text-[11px] font-medium text-white hover:bg-[#0B0B0B]/90 disabled:border-[#E5E2DC] disabled:bg-[#F7F6F3] disabled:text-muted-foreground disabled:cursor-not-allowed cursor-pointer dark:border-primary dark:bg-primary dark:text-primary-foreground"
                        >
                          <Send className="h-3 w-3" />
                          {t('发送阶段通知', 'Send Stage Notice')}
                        </button>
                      ) : null}

                      {versionVisibility.showShowAll ? (
                        <button
                          type="button"
                          disabled={isAnyVisibilityBusy || isUploading}
                          onClick={() =>
                            void handleToggleVersionVisibility(
                              group.bucket,
                              activeVersion.version_no,
                              true
                            )
                          }
                          data-testid={`stage-version-show-all-btn-${group.bucket}`}
                          className="inline-flex items-center gap-1 rounded border border-[#E5E2DC] bg-[#FFFFFF] px-2 py-0.5 text-[11px] font-medium text-[#0B0B0B] hover:border-[#0B0B0B] disabled:opacity-50 cursor-pointer dark:border-border dark:bg-background dark:text-foreground dark:hover:border-foreground"
                        >
                          {isBulkShowing ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Eye className="h-3 w-3" />
                          )}
                          {t('全部公开', 'Show all')}
                        </button>
                      ) : null}

                      {versionVisibility.showHideAll ? (
                        <button
                          type="button"
                          disabled={isAnyVisibilityBusy || isUploading}
                          onClick={() =>
                            void handleToggleVersionVisibility(
                              group.bucket,
                              activeVersion.version_no,
                              false
                            )
                          }
                          data-testid={`stage-version-hide-all-btn-${group.bucket}`}
                          className="inline-flex items-center gap-1 rounded border border-[#E5E2DC] bg-[#FFFFFF] px-2 py-0.5 text-[11px] font-medium text-[#0B0B0B] hover:border-[#0B0B0B] disabled:opacity-50 cursor-pointer dark:border-border dark:bg-background dark:text-foreground dark:hover:border-foreground"
                        >
                          {isBulkHiding ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <EyeOff className="h-3 w-3" />
                          )}
                          {t('全部隐藏', 'Hide all')}
                        </button>
                      ) : null}

                      <span
                        data-testid={`stage-version-capacity-${group.bucket}`}
                        className={
                          capacity.isFull
                            ? 'inline-flex items-center rounded border border-[#0B0B0B] bg-[#F7F6F3] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-foreground tabular-nums dark:border-border dark:bg-muted'
                            : 'inline-flex items-center rounded border border-[#E5E2DC] bg-background px-1.5 py-0.5 font-mono text-[11px] font-medium text-muted-foreground tabular-nums dark:border-border'
                        }
                      >
                        {capacity.countLabel}
                      </span>
                    </div>
                  </div>

                  {/* Gentle Cap Notice when Active Version Is Full */}
                  {capacity.isFull ? (
                    <div
                      className="rounded-md border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-xs text-foreground dark:border-border dark:bg-muted/40"
                      data-testid={`stage-version-limit-notice-${group.bucket}`}
                    >
                      {t(
                        `当前版本已达 ${capacity.maxItems} 个素材上限，可点击「新建版本」继续添加`,
                        `This version has reached the ${capacity.maxItems}-item limit. Click "New Version" to add more.`
                      )}
                    </div>
                  ) : null}

                  {/* Selected Version Revision Note */}
                  {activeVersion.revision_note ? (
                    <div
                      className="rounded-md border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 text-xs space-y-1 dark:border-border dark:bg-muted/40"
                      data-testid={`stage-version-note-${group.bucket}`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                        <span className="inline-flex items-center gap-1 font-medium text-foreground">
                          <MessageSquareText className="h-3 w-3" />
                          {t(
                            `v${activeVersion.version_no} 修改意见`,
                            `v${activeVersion.version_no} Revision Note`
                          )}
                        </span>
                        {activeVersion.created_at ? (
                          <span className="tabular-nums">
                            {formatDateTime(activeVersion.created_at, locale)}
                          </span>
                        ) : null}
                      </div>
                      <p className="whitespace-pre-wrap break-words text-foreground">
                        {activeVersion.revision_note}
                      </p>
                    </div>
                  ) : null}

                  {/* Media Grid */}
                  {activeVersion.media.length === 0 ? (
                    <div className="flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-[#E5E2DC] bg-[#F7F6F3]/60 py-5 text-xs text-muted-foreground dark:border-border dark:bg-muted/20">
                      <ImageIcon className="h-4 w-4 text-muted-foreground/60" />
                      <span>
                        {t(
                          `v${activeVersion.version_no} 暂无素材，点击「添加素材」上传图片或视频`,
                          `No files in v${activeVersion.version_no}. Click "Add Media" to upload.`
                        )}
                      </span>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                      {activeVersion.media.map(media => {
                        const isBusy = togglingMediaId === media.id
                        return (
                          <div
                            key={media.id}
                            data-testid={`stage-media-item-${media.id}`}
                            data-visible={media.is_visible ? 'true' : 'false'}
                            className="overflow-hidden rounded-lg border border-[#E5E2DC] bg-background dark:border-border"
                          >
                            <button
                              type="button"
                              onClick={() => onOpenLightbox(media)}
                              className="group relative block aspect-[4/3] w-full overflow-hidden bg-[#F5F4F1] text-left cursor-pointer dark:bg-muted"
                            >
                              {media.media_type === 'video' ? (
                                <span
                                  className={`absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[#0B0B0B] text-white ${
                                    media.is_visible ? '' : 'opacity-45'
                                  }`}
                                >
                                  <span className="flex h-9 w-9 items-center justify-center rounded-full bg-white/15">
                                    <Play className="h-4 w-4 fill-white text-white" />
                                  </span>
                                  <span className="text-[10px] font-medium">
                                    {t('播放视频', 'Play Video')}
                                  </span>
                                </span>
                              ) : (
                                <span className="absolute inset-0 flex items-center justify-center p-1.5">
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={media.media_url}
                                    alt={`${stageLabel} v${media.version_no}`}
                                    loading="lazy"
                                    className={`h-full w-full max-h-full max-w-full object-contain transition-transform duration-200 group-hover:scale-[1.02] ${
                                      media.is_visible ? '' : 'opacity-45 grayscale'
                                    }`}
                                  />
                                </span>
                              )}

                              <span className="pointer-events-none absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded bg-[#0B0B0B] px-1.5 py-0.5 text-[10px] font-medium text-white">
                                {media.media_type === 'video' ? (
                                  <Film className="h-2.5 w-2.5" />
                                ) : null}
                                v{media.version_no}
                              </span>

                              {!media.is_visible ? (
                                <span className="pointer-events-none absolute right-1.5 top-1.5 rounded bg-[#0B0B0B] px-1.5 py-0.5 text-[10px] font-medium text-white">
                                  {t('已隐藏', 'Hidden')}
                                </span>
                              ) : null}
                            </button>

                            {/* Solid Visibility Toggle Footer */}
                            <div className="flex items-center justify-between gap-1.5 border-t border-[#E5E2DC] bg-background px-2 py-1.5 text-[11px] dark:border-border">
                              <span
                                className={
                                  media.is_visible
                                    ? 'font-medium text-foreground'
                                    : 'text-muted-foreground'
                                }
                              >
                                {media.is_visible
                                  ? t('公开', 'Visible')
                                  : t('已隐藏', 'Hidden')}
                              </span>
                              <button
                                type="button"
                                aria-label={t('删除素材', 'Delete media')}
                                disabled={isAnyVisibilityBusy || isUploading}
                                onClick={() => void handleDelete(media)}
                                data-testid={`stage-media-delete-btn-${media.id}`}
                                className="rounded border border-border bg-background p-1.5 text-foreground hover:bg-muted disabled:opacity-50"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                disabled={isAnyVisibilityBusy || isUploading}
                                onClick={() => void handleToggleVisibility(group.bucket, media)}
                                data-testid={`stage-media-visibility-btn-${media.id}`}
                                className="inline-flex items-center gap-1 rounded border border-[#E5E2DC] bg-[#F7F6F3] px-1.5 py-0.5 text-[11px] font-medium text-foreground hover:border-[#0B0B0B] disabled:opacity-50 cursor-pointer dark:border-border dark:bg-muted"
                              >
                                {isBusy ? (
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                ) : media.is_visible ? (
                                  <EyeOff className="h-3 w-3" />
                                ) : (
                                  <Eye className="h-3 w-3" />
                                )}
                                {media.is_visible
                                  ? t('隐藏', 'Hide')
                                  : t('公开', 'Show')}
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </section>

      {/* Solid New Version Modal */}
      <Dialog
        open={Boolean(newVersionTarget)}
        onOpenChange={openState => {
          if (!openState && !creatingVersion) {
            setNewVersionTarget(null)
            setRevisionNoteInput('')
            setNewVersionError(null)
          }
        }}
      >
        <DialogContent
          className="sm:max-w-md bg-background border-[#E5E2DC] dark:border-border"
          data-testid="stage-new-version-dialog"
        >
          <DialogHeader>
            <DialogTitle className="text-base font-semibold text-foreground">
              {newVersionTarget
                ? t(
                    `新建「${translateStageMediaBucket(newVersionTarget.bucket, locale)}」v${newVersionTarget.latest_version_no + 1}`,
                    `New ${translateStageMediaBucket(newVersionTarget.bucket, locale)} v${newVersionTarget.latest_version_no + 1}`
                  )
                : t('新建版本', 'New Version')}
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              {t(
                '填写本次修改意见（选填），创建后将自动切换到新版本，可继续添加图片或视频。',
                'Enter an optional revision note. You will switch to the new version immediately.'
              )}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmitNewVersion} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="stage-revision-note" className="text-xs font-medium">
                {t('修改意见（选填）', 'Revision Note (Optional)')}
              </Label>
              <Textarea
                id="stage-revision-note"
                value={revisionNoteInput}
                onChange={e => setRevisionNoteInput(e.target.value)}
                rows={4}
                maxLength={MAX_REVISION_NOTE_LENGTH}
                placeholder={t(
                  '例如：戒臂改细 0.5mm，宝石主爪调整为四爪包镶…',
                  'e.g. Slimmer band by 0.5mm, adjust center stone prongs…'
                )}
                className="bg-background text-xs"
                data-testid="stage-new-version-note-input"
              />
              <div className="text-right text-[11px] text-muted-foreground tabular-nums">
                {revisionNoteInput.length} / {MAX_REVISION_NOTE_LENGTH}
              </div>
            </div>

            {newVersionError ? (
              <div
                className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-900 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
                data-testid="stage-new-version-error"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{newVersionError}</span>
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={creatingVersion}
                onClick={() => {
                  setNewVersionTarget(null)
                  setRevisionNoteInput('')
                  setNewVersionError(null)
                }}
                data-testid="stage-new-version-cancel-btn"
              >
                {t('取消', 'Cancel')}
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={creatingVersion}
                className="bg-[#0B0B0B] text-white hover:bg-[#0B0B0B]/90 dark:bg-primary dark:text-primary-foreground"
                data-testid="stage-new-version-submit-btn"
              >
                {creatingVersion ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                {t('确认新建', 'Create Version')}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  )
}
