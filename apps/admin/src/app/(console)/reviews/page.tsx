'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  CheckCircle2,
  CornerDownRight,
  EyeOff,
  Inbox,
  Loader2,
  MessageSquare,
  Play,
  RefreshCw,
  Search,
  Send,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Star,
  Trash2,
} from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type {
  ReviewModerationSettings,
  ReviewSection,
  ReviewStatus,
  StoreReviewMedia,
  StoreReviewRecord,
} from '@/lib/admin-types'
import { formatDateTime, translateReviewStatus } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import {
  buildModerationReviewPayload,
  buildPendingModerationQueue,
  buildProductCommentThreads,
  isOfficialConciergeReply,
  OFFICIAL_CONCIERGE_NAME,
} from '@/lib/phase2-domains'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'

const PAGE_SIZE = 25

function statusBadgeVariant(
  status: ReviewStatus | string
): 'success' | 'warning' | 'destructive' | 'muted' {
  switch (status) {
    case 'approved':
      return 'success'
    case 'pending':
      return 'warning'
    case 'spam':
      return 'destructive'
    case 'trash':
    default:
      return 'muted'
  }
}

function StarRating({ rating }: { rating: number }) {
  const clamped = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)))
  return (
    <div className="inline-flex items-center gap-1" aria-label={`${clamped} / 5`}>
      <div className="flex items-center gap-0.5">
        {[1, 2, 3, 4, 5].map(step => (
          <Star
            key={step}
            className={
              step <= clamped
                ? 'h-3.5 w-3.5 fill-amber-500 text-amber-500'
                : 'h-3.5 w-3.5 text-zinc-200'
            }
          />
        ))}
      </div>
      <span className="text-xs font-semibold tabular-nums text-foreground">{clamped}.0</span>
    </div>
  )
}

function MediaAttachments({ media }: { media?: StoreReviewMedia[] }) {
  if (!Array.isArray(media) || media.length === 0) return null
  return (
    <div className="flex flex-wrap gap-2 pt-1.5">
      {media.map((m, idx) => (
        <a
          key={`${m.url}-${idx}`}
          href={m.url}
          target="_blank"
          rel="noreferrer"
          className="group relative block h-14 w-14 overflow-hidden rounded-md border border-border bg-zinc-100 hover:border-zinc-900 transition-colors"
        >
          {m.type === 'video' ? (
            <>
              <video src={m.url} preload="metadata" className="h-full w-full object-cover" />
              <span className="pointer-events-none absolute inset-0 flex items-center justify-center bg-zinc-950/40">
                <Play className="h-4 w-4 fill-white text-white" />
              </span>
            </>
          ) : (
            <img
              src={m.url}
              alt=""
              loading="lazy"
              className="h-full w-full object-cover transition-transform group-hover:scale-105"
            />
          )}
        </a>
      ))}
    </div>
  )
}

export default function ReviewsModerationPage() {
  const { locale, t } = useAdminI18n()
  const { session, permissions } = useStaffSession()

  const canStoreReviews =
    permissions.isSuperAdmin || Boolean(session?.grant?.pages?.includes('reviews'))
  const canProductReviews =
    permissions.isSuperAdmin || Boolean(session?.grant?.pages?.includes('product-reviews'))

  const [tab, setTab] = React.useState<'pending' | 'store' | 'product'>('pending')

  // Pending Queue state (both sections fetched with status=pending)
  const [loadingPending, setLoadingPending] = React.useState(true)
  const [pendingError, setPendingError] = React.useState<string | null>(null)
  const [pendingStoreReviews, setPendingStoreReviews] = React.useState<StoreReviewRecord[]>([])
  const [pendingProductReviews, setPendingProductReviews] = React.useState<StoreReviewRecord[]>([])

  // Store Reviews Tab state
  const [storeStatus, setStoreStatus] = React.useState<string>('all')
  const [storeSearchInput, setStoreSearchInput] = React.useState('')
  const [storeQ, setStoreQ] = React.useState('')
  const [storeOffset, setStoreOffset] = React.useState(0)
  const [loadingStore, setLoadingStore] = React.useState(false)
  const [storeError, setStoreError] = React.useState<string | null>(null)
  const [storeReviews, setStoreReviews] = React.useState<StoreReviewRecord[]>([])
  const [storeCount, setStoreCount] = React.useState(0)

  // Product Q&A Tab state
  const [prodStatus, setProdStatus] = React.useState<string>('all')
  const [prodFilterIdInput, setProdFilterIdInput] = React.useState('')
  const [prodFilterId, setProdFilterId] = React.useState('')
  const [prodSearchInput, setProdSearchInput] = React.useState('')
  const [prodQ, setProdQ] = React.useState('')
  const [prodOffset, setProdOffset] = React.useState(0)
  const [loadingProd, setLoadingProd] = React.useState(false)
  const [prodError, setProdError] = React.useState<string | null>(null)
  const [productReviews, setProductReviews] = React.useState<StoreReviewRecord[]>([])
  const [prodCount, setProdCount] = React.useState(0)

  // Optimistic revisions tracked per section (ref always stays fresh for rapid mutations)
  const revisionRef = React.useRef<Record<ReviewSection, number>>({
    reviews: 0,
    'product-reviews': 0,
  })

  // Per-record independent mutation lock (keyed by `${section}:${id}`)
  const [mutatingKeys, setMutatingKeys] = React.useState<Set<string>>(new Set())

  // Delete confirmation dialog
  const [deleteTarget, setDeleteTarget] = React.useState<{
    section: ReviewSection
    review: StoreReviewRecord
  } | null>(null)

  // Inline official Concierge reply state
  const [replyOpenId, setReplyOpenId] = React.useState<string | null>(null)
  const [replyDrafts, setReplyDrafts] = React.useState<Record<string, string>>({})
  const [submittingReplyIds, setSubmittingReplyIds] = React.useState<Set<string>>(new Set())

  // Moderation Policy Settings (require_approval & blocked_words)
  const [storeSettings, setStoreSettings] = React.useState<ReviewModerationSettings | null>(null)
  const [productSettings, setProductSettings] = React.useState<ReviewModerationSettings | null>(null)
  const [settingsDialogOpen, setSettingsDialogOpen] = React.useState(false)
  const [settingsSection, setSettingsSection] = React.useState<ReviewSection>('reviews')
  const [settingsDraft, setSettingsDraft] = React.useState<ReviewModerationSettings | null>(null)
  const [savingSettings, setSavingSettings] = React.useState(false)

  const pendingSeqRef = React.useRef(0)
  const storeSeqRef = React.useRef(0)
  const prodSeqRef = React.useRef(0)

  const loadSettings = React.useCallback(async () => {
    const [sRes, pRes] = await Promise.allSettled([
      canStoreReviews ? adminApi.getReviewSettings('reviews') : Promise.resolve(null),
      canProductReviews ? adminApi.getReviewSettings('product-reviews') : Promise.resolve(null),
    ])
    if (sRes.status === 'fulfilled' && sRes.value) setStoreSettings(sRes.value)
    if (pRes.status === 'fulfilled' && pRes.value) setProductSettings(pRes.value)
  }, [canStoreReviews, canProductReviews])

  const loadPendingQueue = React.useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    if (!permissions.canAccessReviews) return { ok: true }
    const seq = ++pendingSeqRef.current
    setLoadingPending(true)
    setPendingError(null)

    const [sRes, pRes] = await Promise.allSettled([
      canStoreReviews
        ? adminApi.listStoreReviews('reviews', { status: 'pending', limit: 100, offset: 0 })
        : Promise.resolve(null),
      canProductReviews
        ? adminApi.listStoreReviews('product-reviews', { status: 'pending', limit: 100, offset: 0 })
        : Promise.resolve(null),
    ])

    if (seq !== pendingSeqRef.current) return { ok: true }

    const errors: string[] = []
    if (sRes.status === 'fulfilled' && sRes.value) {
      setPendingStoreReviews(sRes.value.reviews || [])
      revisionRef.current.reviews = sRes.value.revision ?? 0
    } else if (sRes.status === 'rejected') {
      errors.push(sRes.reason instanceof Error ? sRes.reason.message : 'Store reviews failed')
    }

    if (pRes.status === 'fulfilled' && pRes.value) {
      setPendingProductReviews(pRes.value.reviews || [])
      revisionRef.current['product-reviews'] = pRes.value.revision ?? 0
    } else if (pRes.status === 'rejected') {
      errors.push(pRes.reason instanceof Error ? pRes.reason.message : 'Product comments failed')
    }

    setLoadingPending(false)
    if (errors.length > 0) {
      setPendingError(errors.join(' · '))
      return { ok: false, error: errors.join(' · ') }
    }
    return { ok: true }
  }, [permissions.canAccessReviews, canStoreReviews, canProductReviews])

  const loadStoreReviews = React.useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    if (!canStoreReviews) return { ok: true }
    const seq = ++storeSeqRef.current
    setLoadingStore(true)
    setStoreError(null)
    try {
      const res = await adminApi.listStoreReviews('reviews', {
        status: storeStatus !== 'all' ? storeStatus : undefined,
        q: storeQ.trim() || undefined,
        limit: PAGE_SIZE,
        offset: storeOffset,
      })
      if (seq !== storeSeqRef.current) return { ok: true }
      setStoreReviews(res.reviews || [])
      setStoreCount(res.count ?? (res.reviews || []).length)
      revisionRef.current.reviews = res.revision ?? 0
      return { ok: true }
    } catch (err) {
      if (seq !== storeSeqRef.current) return { ok: false, error: 'stale' }
      const msg = err instanceof Error ? err.message : 'Failed to load store reviews'
      setStoreError(msg)
      return { ok: false, error: msg }
    } finally {
      if (seq === storeSeqRef.current) setLoadingStore(false)
    }
  }, [canStoreReviews, storeStatus, storeQ, storeOffset])

  const loadProductReviews = React.useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    if (!canProductReviews) return { ok: true }
    const seq = ++prodSeqRef.current
    setLoadingProd(true)
    setProdError(null)
    try {
      const res = await adminApi.listStoreReviews('product-reviews', {
        status: prodStatus !== 'all' ? prodStatus : undefined,
        product_id: prodFilterId.trim() || undefined,
        q: prodQ.trim() || undefined,
        limit: PAGE_SIZE,
        offset: prodOffset,
      })
      if (seq !== prodSeqRef.current) return { ok: true }
      setProductReviews(res.reviews || [])
      setProdCount(res.count ?? (res.reviews || []).length)
      revisionRef.current['product-reviews'] = res.revision ?? 0
      return { ok: true }
    } catch (err) {
      if (seq !== prodSeqRef.current) return { ok: false, error: 'stale' }
      const msg = err instanceof Error ? err.message : 'Failed to load product comments'
      setProdError(msg)
      return { ok: false, error: msg }
    } finally {
      if (seq === prodSeqRef.current) setLoadingProd(false)
    }
  }, [canProductReviews, prodStatus, prodFilterId, prodQ, prodOffset])

  React.useEffect(() => {
    if (!permissions.canAccessReviews) return
    void loadSettings()
    void loadPendingQueue()
  }, [permissions.canAccessReviews, loadSettings, loadPendingQueue])

  React.useEffect(() => {
    if (tab === 'store' && canStoreReviews) {
      void loadStoreReviews()
    }
  }, [tab, canStoreReviews, loadStoreReviews])

  React.useEffect(() => {
    if (tab === 'product' && canProductReviews) {
      void loadProductReviews()
    }
  }, [tab, canProductReviews, loadProductReviews])

  const pendingQueue = React.useMemo(
    () => buildPendingModerationQueue(pendingStoreReviews, pendingProductReviews),
    [pendingStoreReviews, pendingProductReviews]
  )

  const productThreads = React.useMemo(
    () => buildProductCommentThreads(productReviews),
    [productReviews]
  )

  if (!permissions.canAccessReviews) {
    return (
      <div className="mx-auto max-w-2xl py-8">
        <Alert variant="warning" data-testid="reviews-no-permission">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>{t('无权访问评价与问答审核模块', 'Reviews Moderation Access Required')}</AlertTitle>
          <AlertDescription>
            {t(
              '当前员工账号未分配「reviews」或「product-reviews」页面权限，请联系超级管理员开通。',
              'Your staff account does not have "reviews" or "product-reviews" page grants.'
            )}
          </AlertDescription>
        </Alert>
      </div>
    )
  }

  const refreshActiveAfterMutation = async (section: ReviewSection): Promise<boolean> => {
    const tasks: Array<Promise<{ ok: boolean }>> = [loadPendingQueue()]
    if (tab === 'store' || section === 'reviews') tasks.push(loadStoreReviews())
    if (tab === 'product' || section === 'product-reviews') tasks.push(loadProductReviews())
    const results = await Promise.all(tasks)
    return results.every(r => r.ok)
  }

  const handleModerate = async (
    section: ReviewSection,
    review: StoreReviewRecord,
    nextStatus: ReviewStatus
  ) => {
    const lockKey = `${section}:${review.id}`
    if (mutatingKeys.has(lockKey)) return
    setMutatingKeys(prev => new Set(prev).add(lockKey))

    try {
      const payload = buildModerationReviewPayload(
        review,
        nextStatus,
        section === 'product-reviews'
      )
      const res = await adminApi.saveStoreReview(section, {
        review: payload,
        revision: revisionRef.current[section],
      })
      revisionRef.current[section] = res.revision

      const actionLabel =
        nextStatus === 'approved'
          ? t('已审核通过', 'Approved')
          : nextStatus === 'spam'
            ? t('已驳回并隐藏', 'Hidden')
            : t('已删除移入回收站', 'Moved to trash')

      const refreshed = await refreshActiveAfterMutation(section)
      if (refreshed) {
        toast.success(actionLabel)
      } else {
        toast.warning(
          t(
            `${actionLabel}，但列表刷新失败，请点击右上角手动刷新。`,
            `${actionLabel}, but list refresh failed. Please refresh manually.`
          )
        )
      }
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : t('提交审核操作失败，请重试', 'Moderation request failed')
      )
    } finally {
      setMutatingKeys(prev => {
        const next = new Set(prev)
        next.delete(lockKey)
        return next
      })
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    const target = deleteTarget
    setDeleteTarget(null)
    await handleModerate(target.section, target.review, 'trash')
  }

  const handleOfficialReply = async (parentComment: StoreReviewRecord) => {
    const content = (replyDrafts[parentComment.id] || '').trim()
    if (!content) {
      toast.error(t('请输入官方回复内容', 'Please enter a reply message'))
      return
    }
    if (submittingReplyIds.has(parentComment.id)) return
    setSubmittingReplyIds(prev => new Set(prev).add(parentComment.id))

    try {
      const res = await adminApi.saveStoreReview('product-reviews', {
        review: {
          reviewer_name: OFFICIAL_CONCIERGE_NAME,
          content,
          title: '',
          rating: null,
          status: 'approved',
          product_id: parentComment.product_id || '',
          parent_id: parentComment.id,
          media: [],
        },
        revision: revisionRef.current['product-reviews'],
      })
      revisionRef.current['product-reviews'] = res.revision
      setReplyDrafts(prev => ({ ...prev, [parentComment.id]: '' }))
      setReplyOpenId(null)

      const refreshed = await refreshActiveAfterMutation('product-reviews')
      if (refreshed) {
        toast.success(
          t(`已以 ${OFFICIAL_CONCIERGE_NAME} 官方身份发布回复`, `Published official reply as ${OFFICIAL_CONCIERGE_NAME}`)
        )
      } else {
        toast.warning(
          t(
            '官方回复已发布，但列表刷新失败，请手动刷新。',
            'Official reply published, but list refresh failed.'
          )
        )
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('发布官方回复失败', 'Failed to publish reply'))
    } finally {
      setSubmittingReplyIds(prev => {
        const next = new Set(prev)
        next.delete(parentComment.id)
        return next
      })
    }
  }

  const openSettingsDialog = (section: ReviewSection) => {
    const current = section === 'reviews' ? storeSettings : productSettings
    setSettingsSection(section)
    setSettingsDraft(
      current
        ? { ...current, blocked_words: [...(current.blocked_words || [])] }
        : { revision: 0, require_approval: true, blocked_words: [] }
    )
    setSettingsDialogOpen(true)
  }

  const handleSaveSettings = async () => {
    if (!settingsDraft || savingSettings) return
    setSavingSettings(true)
    try {
      const saved = await adminApi.saveReviewSettings(settingsSection, settingsDraft)
      if (settingsSection === 'reviews') setStoreSettings(saved)
      else setProductSettings(saved)
      setSettingsDialogOpen(false)
      toast.success(t('审核策略设置已保存', 'Moderation policy saved'))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('保存审核设置失败', 'Failed to save policy'))
    } finally {
      setSavingSettings(false)
    }
  }

  return (
    <div className="space-y-5">
      {/* Page Header + Moderation Policy Status Bar */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              {t('评价与问答审核', 'Reviews & Q&A Moderation')}
            </h1>
            {pendingQueue.length > 0 && (
              <Badge variant="warning" className="tabular-nums" data-testid="pending-queue-badge">
                {t(`${pendingQueue.length} 条待审`, `${pendingQueue.length} Pending`)}
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t(
              '统一审核店铺星级评价与商品问答，优先清理待审队列并以 365D4U Concierge 官方身份快速回复客户。',
              'Moderate storefront reviews and product Q&A, clear the pending queue first, and reply as 365D4U Concierge.'
            )}
          </p>
        </div>

        {/* Moderation Policy Status Chips */}
        <div className="flex flex-wrap items-center gap-2" data-testid="moderation-policy-bar">
          {canStoreReviews && storeSettings && (
            <button
              type="button"
              onClick={() => openSettingsDialog('reviews')}
              data-testid="store-policy-btn"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-white px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent transition-colors cursor-pointer"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" />
              <span>{t('店铺评价', 'Store')}:</span>
              <Badge variant={storeSettings.require_approval ? 'info' : 'warning'} className="text-[10px] px-1.5 py-0">
                {storeSettings.require_approval
                  ? t('先审后发', 'Approval Required')
                  : t('直接公开', 'Auto-Publish')}
              </Badge>
              <Settings2 className="h-3 w-3 text-muted-foreground ml-0.5" />
            </button>
          )}
          {canProductReviews && productSettings && (
            <button
              type="button"
              onClick={() => openSettingsDialog('product-reviews')}
              data-testid="product-policy-btn"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-white px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent transition-colors cursor-pointer"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" />
              <span>{t('商品问答', 'Q&A')}:</span>
              <Badge variant={productSettings.require_approval ? 'info' : 'warning'} className="text-[10px] px-1.5 py-0">
                {productSettings.require_approval
                  ? t('先审后发', 'Approval Required')
                  : t('直接公开', 'Auto-Publish')}
              </Badge>
              <Settings2 className="h-3 w-3 text-muted-foreground ml-0.5" />
            </button>
          )}
        </div>
      </div>

      {/* Main Tabs */}
      <Tabs value={tab} onValueChange={v => setTab(v as 'pending' | 'store' | 'product')}>
        <TabsList>
          <TabsTrigger value="pending" data-testid="tab-pending-queue">
            <Inbox className="mr-1.5 h-3.5 w-3.5" />
            {t('待审队列（优先）', 'Pending Queue')}
            <Badge
              variant={pendingQueue.length > 0 ? 'warning' : 'muted'}
              className="ml-2 px-1.5 py-0 text-[10px] tabular-nums"
            >
              {pendingQueue.length}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="store" disabled={!canStoreReviews} data-testid="tab-store-reviews">
            <Star className="mr-1.5 h-3.5 w-3.5" />
            {t('店铺星级评价', 'Store Reviews')}
          </TabsTrigger>
          <TabsTrigger value="product" disabled={!canProductReviews} data-testid="tab-product-qa">
            <MessageSquare className="mr-1.5 h-3.5 w-3.5" />
            {t('商品问答与评论', 'Product Q&A')}
          </TabsTrigger>
        </TabsList>

        {/* TAB 1: PENDING QUEUE (PRIORITY) */}
        <TabsContent value="pending" className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              {t(
                '合并展示全部待审状态的店铺星级评价与商品问答，按提交时间倒序排列。',
                'Combined pending store reviews and product Q&A sorted newest first.'
              )}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loadingPending}
              onClick={() => void loadPendingQueue()}
              data-testid="pending-refresh-btn"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingPending ? 'animate-spin' : ''}`} />
              {t('刷新队列', 'Refresh Queue')}
            </Button>
          </div>

          {pendingError && (
            <Alert variant="destructive" data-testid="pending-load-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('待审队列加载失败', 'Failed to load pending queue')}</AlertTitle>
              <AlertDescription className="mt-2 flex items-center justify-between gap-2">
                <span>{pendingError}</span>
                <Button size="sm" variant="outline" onClick={() => void loadPendingQueue()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试', 'Retry')}
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {loadingPending && pendingQueue.length === 0 ? (
            <div className="space-y-3">
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-28 w-full" />
            </div>
          ) : !pendingError && pendingQueue.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center gap-2 py-14 text-center">
                <CheckCircle2 className="h-8 w-8 text-emerald-600" />
                <p className="text-sm font-medium text-foreground">
                  {t('当前待审队列已全部清空', 'All caught up — no pending reviews or Q&A')}
                </p>
                <p className="text-xs text-muted-foreground">
                  {t('可切换至「店铺星级评价」或「商品问答与评论」查看历史记录。', 'Switch tabs to browse approved or hidden history.')}
                </p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3" data-testid="pending-queue-list">
              {pendingQueue.map(item => {
                const { review, source, key } = item
                const locked = mutatingKeys.has(key)
                const isProduct = source === 'product-reviews'
                return (
                  <Card key={key} data-testid={`pending-item-${review.id}`}>
                    <CardContent className="p-4">
                      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={isProduct ? 'info' : 'default'}>
                              {isProduct ? t('商品问答', 'Product Q&A') : t('店铺评价', 'Store Review')}
                            </Badge>
                            <Badge variant="warning">
                              {translateReviewStatus(review.status, locale)}
                            </Badge>
                            {review.rating ? <StarRating rating={review.rating} /> : null}
                            <span className="text-xs font-semibold text-foreground">
                              {review.reviewer_name}
                            </span>
                            {review.email && (
                              <span className="font-mono text-[11px] text-muted-foreground">
                                ({review.email})
                              </span>
                            )}
                            {isProduct && review.product_id && (
                              <Badge variant="outline" className="font-mono text-[10px]">
                                {t('商品', 'Product')}: {review.product_id}
                              </Badge>
                            )}
                            <span className="text-[11px] tabular-nums text-muted-foreground ml-auto">
                              {formatDateTime(review.review_date, locale)}
                            </span>
                          </div>

                          {review.title && (
                            <div className="text-sm font-semibold text-foreground">
                              {review.title}
                            </div>
                          )}
                          {/* Never translate customer original content */}
                          <p className="text-sm text-zinc-700 whitespace-pre-wrap break-words leading-relaxed">
                            {review.content}
                          </p>
                          <MediaAttachments media={review.media} />
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-2 md:flex-col md:items-stretch">
                          <Button
                            type="button"
                            size="sm"
                            disabled={locked}
                            onClick={() => void handleModerate(source, review, 'approved')}
                            data-testid={`pending-approve-${review.id}`}
                          >
                            {locked ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5" />
                            )}
                            {t('审核通过', 'Approve')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={locked}
                            onClick={() => void handleModerate(source, review, 'spam')}
                            data-testid={`pending-hide-${review.id}`}
                          >
                            <EyeOff className="h-3.5 w-3.5" />
                            {t('驳回/隐藏', 'Reject / Hide')}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={locked}
                            onClick={() => setDeleteTarget({ section: source, review })}
                            data-testid={`pending-delete-${review.id}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            {t('删除', 'Delete')}
                          </Button>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          )}
        </TabsContent>

        {/* TAB 2: STORE STAR REVIEWS */}
        <TabsContent value="store" className="space-y-4">
          <Card>
            <CardContent className="p-4">
              <form
                onSubmit={e => {
                  e.preventDefault()
                  setStoreOffset(0)
                  setStoreQ(storeSearchInput)
                }}
                className="flex flex-wrap items-center gap-2.5"
              >
                <Select
                  value={storeStatus}
                  onValueChange={v => {
                    setStoreStatus(v)
                    setStoreOffset(0)
                  }}
                >
                  <SelectTrigger className="w-40" data-testid="store-status-filter">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t('全部状态', 'All Statuses')}</SelectItem>
                    <SelectItem value="pending">{t('待审核', 'Pending')}</SelectItem>
                    <SelectItem value="approved">{t('已通过', 'Approved')}</SelectItem>
                    <SelectItem value="spam">{t('已隐藏', 'Hidden')}</SelectItem>
                    <SelectItem value="trash">{t('已删除', 'Trashed')}</SelectItem>
                  </SelectContent>
                </Select>

                <div className="relative min-w-[220px] flex-1 max-w-md">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={storeSearchInput}
                    onChange={e => setStoreSearchInput(e.target.value)}
                    placeholder={t('搜索评价人、标题或正文...', 'Search reviewer, title, or text...')}
                    className="pl-8"
                    data-testid="store-search-input"
                  />
                </div>
                <Button type="submit" size="sm" variant="secondary">
                  {t('筛选', 'Filter')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loadingStore}
                  onClick={() => void loadStoreReviews()}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingStore ? 'animate-spin' : ''}`} />
                  {t('刷新', 'Refresh')}
                </Button>
              </form>
            </CardContent>
          </Card>

          {storeError && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="flex items-center justify-between gap-2">
                <span>{storeError}</span>
                <Button size="sm" variant="outline" onClick={() => void loadStoreReviews()}>
                  {t('重试', 'Retry')}
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {loadingStore && storeReviews.length === 0 ? (
            <div className="space-y-3">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : storeReviews.length === 0 ? (
            <Card>
              <CardContent className="p-12 text-center text-sm text-muted-foreground">
                {t('暂无匹配的店铺星级评价', 'No matching store reviews')}
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3" data-testid="store-reviews-list">
              {storeReviews.map(r => {
                const lockKey = `reviews:${r.id}`
                const locked = mutatingKeys.has(lockKey)
                return (
                  <Card key={r.id} data-testid={`store-review-${r.id}`}>
                    <CardContent className="p-4 flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          {r.rating ? <StarRating rating={r.rating} /> : null}
                          <Badge variant={statusBadgeVariant(r.status)}>
                            {translateReviewStatus(r.status, locale)}
                          </Badge>
                          <span className="text-xs font-semibold text-foreground">
                            {r.reviewer_name}
                          </span>
                          {r.email && (
                            <span className="font-mono text-[11px] text-muted-foreground">
                              ({r.email})
                            </span>
                          )}
                          <span className="text-[11px] tabular-nums text-muted-foreground ml-auto">
                            {formatDateTime(r.review_date, locale)}
                          </span>
                        </div>
                        {r.title && (
                          <div className="text-sm font-semibold text-foreground">{r.title}</div>
                        )}
                        <p className="text-sm text-zinc-700 whitespace-pre-wrap break-words leading-relaxed">
                          {r.content}
                        </p>
                        <MediaAttachments media={r.media} />
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {r.status !== 'approved' && (
                          <Button
                            type="button"
                            size="sm"
                            disabled={locked}
                            onClick={() => void handleModerate('reviews', r, 'approved')}
                            data-testid={`store-approve-${r.id}`}
                          >
                            {locked ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <CheckCircle2 className="h-3.5 w-3.5" />
                            )}
                            {t('通过', 'Approve')}
                          </Button>
                        )}
                        {r.status !== 'spam' && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={locked}
                            onClick={() => void handleModerate('reviews', r, 'spam')}
                            data-testid={`store-hide-${r.id}`}
                          >
                            <EyeOff className="h-3.5 w-3.5" />
                            {t('隐藏', 'Hide')}
                          </Button>
                        )}
                        {r.status !== 'trash' && (
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={locked}
                            onClick={() => setDeleteTarget({ section: 'reviews', review: r })}
                            data-testid={`store-delete-${r.id}`}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            {t('删除', 'Delete')}
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          )}

          {/* Store Pagination */}
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="tabular-nums">
              {t(`共 ${storeCount} 条店铺评价`, `${storeCount} store reviews`)}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={storeOffset === 0 || loadingStore}
                onClick={() => setStoreOffset(Math.max(0, storeOffset - PAGE_SIZE))}
              >
                {t('上一页', 'Previous')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={storeOffset + PAGE_SIZE >= storeCount || loadingStore}
                onClick={() => setStoreOffset(storeOffset + PAGE_SIZE)}
              >
                {t('下一页', 'Next')}
              </Button>
            </div>
          </div>
        </TabsContent>

        {/* TAB 3: PRODUCT Q&A AND COMMENTS */}
        <TabsContent value="product" className="space-y-4">
          <Card>
            <CardContent className="p-4">
              <form
                onSubmit={e => {
                  e.preventDefault()
                  setProdOffset(0)
                  setProdFilterId(prodFilterIdInput)
                  setProdQ(prodSearchInput)
                }}
                className="flex flex-wrap items-center gap-2.5"
              >
                <Select
                  value={prodStatus}
                  onValueChange={v => {
                    setProdStatus(v)
                    setProdOffset(0)
                  }}
                >
                  <SelectTrigger className="w-40" data-testid="product-qa-status-filter">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t('全部状态', 'All Statuses')}</SelectItem>
                    <SelectItem value="pending">{t('待审核', 'Pending')}</SelectItem>
                    <SelectItem value="approved">{t('已通过', 'Approved')}</SelectItem>
                    <SelectItem value="spam">{t('已隐藏', 'Hidden')}</SelectItem>
                    <SelectItem value="trash">{t('已删除', 'Trashed')}</SelectItem>
                  </SelectContent>
                </Select>

                <Input
                  value={prodFilterIdInput}
                  onChange={e => setProdFilterIdInput(e.target.value)}
                  placeholder={t('按商品 ID 筛选...', 'Filter by product ID...')}
                  className="w-48 font-mono text-xs"
                  data-testid="product-qa-product-filter"
                />

                <div className="relative min-w-[200px] flex-1 max-w-sm">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={prodSearchInput}
                    onChange={e => setProdSearchInput(e.target.value)}
                    placeholder={t('搜索提问人或问答正文...', 'Search author or Q&A text...')}
                    className="pl-8"
                    data-testid="product-qa-search-input"
                  />
                </div>

                <Button type="submit" size="sm" variant="secondary">
                  {t('筛选', 'Filter')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={loadingProd}
                  onClick={() => void loadProductReviews()}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${loadingProd ? 'animate-spin' : ''}`} />
                  {t('刷新', 'Refresh')}
                </Button>
              </form>
            </CardContent>
          </Card>

          {prodError && (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="flex items-center justify-between gap-2">
                <span>{prodError}</span>
                <Button size="sm" variant="outline" onClick={() => void loadProductReviews()}>
                  {t('重试', 'Retry')}
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {loadingProd && productThreads.length === 0 ? (
            <div className="space-y-3">
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-28 w-full" />
            </div>
          ) : productThreads.length === 0 ? (
            <Card>
              <CardContent className="p-12 text-center text-sm text-muted-foreground">
                {t('暂无匹配的商品问答与评论', 'No matching product Q&A or comments')}
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4" data-testid="product-qa-threads">
              {productThreads.map(({ root, replies }) => {
                const rootLockKey = `product-reviews:${root.id}`
                const rootLocked = mutatingKeys.has(rootLockKey)
                const isReplying = replyOpenId === root.id
                const submittingReply = submittingReplyIds.has(root.id)

                return (
                  <Card key={root.id} data-testid={`product-thread-${root.id}`}>
                    <CardContent className="p-4 space-y-3">
                      {/* Root Comment / Question */}
                      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={statusBadgeVariant(root.status)}>
                              {translateReviewStatus(root.status, locale)}
                            </Badge>
                            {root.product_id && (
                              <Badge variant="outline" className="font-mono text-[10px]">
                                {t('商品', 'Product')}: {root.product_id}
                              </Badge>
                            )}
                            {root.rating ? <StarRating rating={root.rating} /> : null}
                            <span className="text-xs font-semibold text-foreground">
                              {root.reviewer_name}
                            </span>
                            <span className="text-[11px] tabular-nums text-muted-foreground ml-auto">
                              {formatDateTime(root.review_date, locale)}
                            </span>
                          </div>
                          {root.title && (
                            <div className="text-sm font-semibold text-foreground">{root.title}</div>
                          )}
                          <p className="text-sm text-zinc-700 whitespace-pre-wrap break-words leading-relaxed">
                            {root.content}
                          </p>
                          <MediaAttachments media={root.media} />
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => setReplyOpenId(isReplying ? null : root.id)}
                            data-testid={`open-reply-btn-${root.id}`}
                          >
                            <MessageSquare className="h-3.5 w-3.5" />
                            {t('官方回复', 'Official Reply')}
                          </Button>
                          {root.status !== 'approved' && (
                            <Button
                              type="button"
                              size="sm"
                              disabled={rootLocked}
                              onClick={() => void handleModerate('product-reviews', root, 'approved')}
                              data-testid={`qa-approve-${root.id}`}
                            >
                              {rootLocked ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <CheckCircle2 className="h-3.5 w-3.5" />
                              )}
                              {t('通过', 'Approve')}
                            </Button>
                          )}
                          {root.status !== 'spam' && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={rootLocked}
                              onClick={() => void handleModerate('product-reviews', root, 'spam')}
                              data-testid={`qa-hide-${root.id}`}
                            >
                              <EyeOff className="h-3.5 w-3.5" />
                              {t('隐藏', 'Hide')}
                            </Button>
                          )}
                          {root.status !== 'trash' && (
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={rootLocked}
                              onClick={() =>
                                setDeleteTarget({ section: 'product-reviews', review: root })
                              }
                              data-testid={`qa-delete-${root.id}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              {t('删除', 'Delete')}
                            </Button>
                          )}
                        </div>
                      </div>

                      {/* Nested Replies */}
                      {replies.length > 0 && (
                        <div className="ml-4 border-l-2 border-zinc-200 pl-4 space-y-2.5">
                          {replies.map(reply => {
                            const repLockKey = `product-reviews:${reply.id}`
                            const repLocked = mutatingKeys.has(repLockKey)
                            const official = isOfficialConciergeReply(reply)
                            return (
                              <div
                                key={reply.id}
                                data-testid={`product-reply-${reply.id}`}
                                className={
                                  official
                                    ? 'rounded-lg border border-zinc-300 bg-zinc-50 p-3 space-y-1.5'
                                    : 'rounded-lg border border-border bg-white p-3 space-y-1.5'
                                }
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <CornerDownRight className="h-3.5 w-3.5 text-muted-foreground" />
                                    <span className="text-xs font-semibold text-foreground">
                                      {reply.reviewer_name}
                                    </span>
                                    {official && (
                                      <Badge variant="default" className="text-[10px] px-1.5 py-0">
                                        {t('官方客服', 'Official')}
                                      </Badge>
                                    )}
                                    <Badge
                                      variant={statusBadgeVariant(reply.status)}
                                      className="text-[10px] px-1.5 py-0"
                                    >
                                      {translateReviewStatus(reply.status, locale)}
                                    </Badge>
                                    <span className="text-[11px] tabular-nums text-muted-foreground">
                                      {formatDateTime(reply.review_date, locale)}
                                    </span>
                                  </div>

                                  <div className="flex items-center gap-1">
                                    {reply.status !== 'approved' && (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        className="h-7 px-2 text-xs"
                                        disabled={repLocked}
                                        onClick={() =>
                                          void handleModerate('product-reviews', reply, 'approved')
                                        }
                                      >
                                        {t('通过', 'Approve')}
                                      </Button>
                                    )}
                                    {reply.status !== 'trash' && (
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        className="h-7 px-2 text-xs text-red-600 hover:text-red-700"
                                        disabled={repLocked}
                                        onClick={() =>
                                          setDeleteTarget({
                                            section: 'product-reviews',
                                            review: reply,
                                          })
                                        }
                                      >
                                        {t('删除', 'Delete')}
                                      </Button>
                                    )}
                                  </div>
                                </div>
                                <p className="text-xs text-zinc-700 whitespace-pre-wrap break-words leading-relaxed pl-5">
                                  {reply.content}
                                </p>
                              </div>
                            )
                          })}
                        </div>
                      )}

                      {/* Official 365D4U Concierge Quick Reply Form */}
                      {isReplying && (
                        <div
                          className="ml-4 rounded-lg border border-zinc-300 bg-zinc-50 p-3.5 space-y-2.5"
                          data-testid={`concierge-reply-form-${root.id}`}
                        >
                          <div className="flex items-center gap-2">
                            <Badge variant="default" className="text-[10px]">
                              {OFFICIAL_CONCIERGE_NAME}
                            </Badge>
                            <span className="text-xs text-muted-foreground">
                              {t(
                                '将以官方顾问身份回复此条提问并自动设为已通过公开展示',
                                'Replies as official concierge and publishes immediately'
                              )}
                            </span>
                          </div>
                          <Textarea
                            rows={2}
                            value={replyDrafts[root.id] ?? ''}
                            onChange={e =>
                              setReplyDrafts(prev => ({ ...prev, [root.id]: e.target.value }))
                            }
                            placeholder={t(
                              '输入官方解答（例如材质、工期、定制尺寸说明）...',
                              'Enter official reply (e.g. metal options, lead time, sizing)...'
                            )}
                            data-testid={`concierge-reply-input-${root.id}`}
                          />
                          <div className="flex items-center justify-end gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => setReplyOpenId(null)}
                            >
                              {t('取消', 'Cancel')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              disabled={submittingReply}
                              onClick={() => void handleOfficialReply(root)}
                              data-testid={`concierge-reply-submit-${root.id}`}
                            >
                              {submittingReply ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Send className="h-3.5 w-3.5" />
                              )}
                              {t('发送官方回复', 'Send Official Reply')}
                            </Button>
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          )}

          {/* Product Q&A Pagination */}
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span className="tabular-nums">
              {t(`共 ${prodCount} 条商品问答/评论`, `${prodCount} product comments`)}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={prodOffset === 0 || loadingProd}
                onClick={() => setProdOffset(Math.max(0, prodOffset - PAGE_SIZE))}
              >
                {t('上一页', 'Previous')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={prodOffset + PAGE_SIZE >= prodCount || loadingProd}
                onClick={() => setProdOffset(prodOffset + PAGE_SIZE)}
              >
                {t('下一页', 'Next')}
              </Button>
            </div>
          </div>
        </TabsContent>
      </Tabs>

      {/* Delete Confirmation Dialog */}
      <Dialog open={Boolean(deleteTarget)} onOpenChange={open => !open && setDeleteTarget(null)}>
        <DialogContent data-testid="review-delete-confirm-dialog">
          <DialogHeader>
            <DialogTitle>{t('确认删除该条记录？', 'Confirm Deletion?')}</DialogTitle>
            <DialogDescription>
              {t(
                '该条评价/问答将被标记为「已删除（trash）」并从前台彻底隐藏，操作可审计追溯。',
                'This entry will be marked as trashed and hidden from the storefront.'
              )}
            </DialogDescription>
          </DialogHeader>
          {deleteTarget && (
            <div className="rounded-md border border-border bg-zinc-50 p-3 text-xs space-y-1">
              <div className="font-semibold text-foreground">
                {deleteTarget.review.reviewer_name}
              </div>
              <div className="text-muted-foreground line-clamp-3">
                {deleteTarget.review.content}
              </div>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeleteTarget(null)}>
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void handleConfirmDelete()}
              data-testid="review-delete-confirm-btn"
            >
              {t('确认删除', 'Confirm Delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Moderation Policy Settings Dialog */}
      <Dialog open={settingsDialogOpen} onOpenChange={setSettingsDialogOpen}>
        <DialogContent data-testid="review-settings-dialog">
          <DialogHeader>
            <DialogTitle>
              {settingsSection === 'reviews'
                ? t('店铺星级评价审核策略', 'Store Reviews Moderation Policy')
                : t('商品问答与评论审核策略', 'Product Q&A Moderation Policy')}
            </DialogTitle>
            <DialogDescription>
              {t(
                '配置新提交内容是否默认进入待审队列，以及自动拦截敏感词列表。',
                'Configure whether new submissions require manual approval and manage blocked keywords.'
              )}
            </DialogDescription>
          </DialogHeader>

          {settingsDraft && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-zinc-50 px-3.5 py-3">
                <div>
                  <Label htmlFor="settings-require-approval" className="cursor-pointer">
                    {t('开启先审后发 (require_approval)', 'Require Approval Before Publishing')}
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    {t('建议开启，所有买家新评价先进入待审队列。', 'Recommended: hold new buyer submissions in Pending.')}
                  </p>
                </div>
                <Switch
                  id="settings-require-approval"
                  data-testid="settings-require-approval-switch"
                  checked={settingsDraft.require_approval}
                  onCheckedChange={val =>
                    setSettingsDraft(prev => (prev ? { ...prev, require_approval: val } : prev))
                  }
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="settings-blocked-words">
                  {t('屏蔽词列表（每行一个）', 'Blocked Words (one per line)')}
                </Label>
                <Textarea
                  id="settings-blocked-words"
                  rows={5}
                  className="font-mono text-xs"
                  value={settingsDraft.blocked_words.join('\n')}
                  onChange={e =>
                    setSettingsDraft(prev =>
                      prev
                        ? {
                            ...prev,
                            blocked_words: e.target.value
                              .split('\n')
                              .map(w => w.trim())
                              .filter(Boolean),
                          }
                        : prev
                    )
                  }
                />
              </div>
            </div>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setSettingsDialogOpen(false)}>
              {t('取消', 'Cancel')}
            </Button>
            <Button
              type="button"
              disabled={savingSettings}
              onClick={() => void handleSaveSettings()}
              data-testid="save-review-settings-btn"
            >
              {savingSettings && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {t('保存策略', 'Save Policy')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
