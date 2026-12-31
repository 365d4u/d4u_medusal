'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  CheckCircle2,
  CornerDownRight,
  ExternalLink,
  EyeOff,
  Inbox,
  Loader2,
  Lock,
  MessageSquare,
  Package,
  Pencil,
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
import { adminApi, AdminApiError } from '@/lib/api-client'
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
  isTrustedOfficialDiscussionAuthor,
  OFFICIAL_SUPPORT_NAME,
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
const PENDING_PAGE_SIZE = 100

interface ReviewViewSnapshot {
  status: 'idle' | 'loading' | 'loaded' | 'error'
  items: StoreReviewRecord[]
  count: number | null
  revision: number
  stale: boolean
  error: string | null
}

function emptySnapshot(initialStatus: ReviewViewSnapshot['status'] = 'idle'): ReviewViewSnapshot {
  return {
    status: initialStatus,
    items: [],
    count: null,
    revision: 0,
    stale: false,
    error: null,
  }
}

interface SettingsFieldConflictDiff {
  requireApprovalConflict: { server: boolean; draft: boolean } | null
  blockedWordsConflict: { server: string[]; draft: string[] } | null
}

function normalizeBlockedWordsArray(words: readonly string[]): string[] {
  return [...new Set(words.map(w => w.trim().toLowerCase()).filter(Boolean))]
}

function normalizeBlockedWordsText(rawText: string): string[] {
  return normalizeBlockedWordsArray(rawText.split(/\r?\n/))
}

function normalizedWordArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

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

function isRevisionConflictError(err: unknown): boolean {
  if (err instanceof AdminApiError) {
    if (err.status === 409) return true
    if (/changed\.?\s*(refresh|reload)/i.test(err.message)) return true
  }
  return false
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
                : 'h-3.5 w-3.5 text-zinc-200 dark:text-zinc-700'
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
          className="group relative block h-14 w-14 overflow-hidden rounded-md border border-border bg-muted hover:border-foreground transition-colors"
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

function ProductContextStrip({
  review,
  storefrontOrigin,
  t,
}: {
  review: StoreReviewRecord
  storefrontOrigin: string
  t: (zh: string, en: string) => string
}) {
  const productId = review.product_id?.trim()
  if (!productId) return null

  const title = review.product_title?.trim() || ''
  const thumbnail = review.product_thumbnail?.trim() || ''
  const handle = review.product_handle?.trim() || ''
  const productUrl = handle ? `${storefrontOrigin}/product/${encodeURIComponent(handle)}` : null
  const displayTitle = title || t(`商品 #${productId}`, `Product #${productId}`)

  const thumbnailBox = thumbnail ? (
    <img
      src={thumbnail}
      alt={displayTitle}
      loading="lazy"
      className="h-12 w-12 shrink-0 rounded-lg border border-border bg-background object-cover"
    />
  ) : (
    <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
      <Package className="h-5 w-5" />
    </div>
  )

  return (
    <div
      className="flex items-center gap-3 rounded-lg border border-border bg-muted/60 px-3 py-2.5"
      data-testid={`product-context-${review.id}`}
    >
      {productUrl ? (
        <a
          href={productUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 transition-opacity hover:opacity-85"
          title={displayTitle}
          data-testid={`product-thumb-link-${review.id}`}
        >
          {thumbnailBox}
        </a>
      ) : (
        thumbnailBox
      )}

      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          {productUrl ? (
            <a
              href={productUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="group inline-flex min-w-0 items-center gap-1.5 text-sm font-semibold text-foreground hover:underline underline-offset-4"
              data-testid={`product-title-link-${review.id}`}
            >
              <span className="truncate">{displayTitle}</span>
              <ExternalLink className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
            </a>
          ) : (
            <span className="truncate text-sm font-semibold text-foreground">{displayTitle}</span>
          )}
          <span className="shrink-0 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
            #{productId}
          </span>
        </div>
        {productUrl && (
          <div className="truncate text-[11px] text-muted-foreground">
            {t('点击商品图或标题打开官网商品页', 'Click thumbnail or title to open storefront product page')}
          </div>
        )}
      </div>
    </div>
  )
}

export default function ReviewsModerationPage() {
  const { locale, t } = useAdminI18n()
  const { session, permissions } = useStaffSession()
  const storefrontOrigin = React.useMemo(
    () =>
      (process.env.NEXT_PUBLIC_STOREFRONT_URL || 'https://www.365d4u.com').replace(/\/+$/, ''),
    []
  )

  const canStoreReviews =
    permissions.isSuperAdmin || Boolean(session?.grant?.pages?.includes('reviews'))
  const canProductReviews =
    permissions.isSuperAdmin || Boolean(session?.grant?.pages?.includes('product-reviews'))
  const canWriteStore = permissions.canWriteStoreReviews
  const canWriteProduct = permissions.canWriteProductReviews

  const [tab, setTab] = React.useState<'pending' | 'store' | 'product'>('pending')

  // P0-4: Separate immutable snapshots per view — NEVER borrow a newer revision from another view!
  const [pendingStoreSnap, setPendingStoreSnap] = React.useState<ReviewViewSnapshot>(() =>
    emptySnapshot(canStoreReviews ? 'loading' : 'loaded')
  )
  const [pendingProdSnap, setPendingProdSnap] = React.useState<ReviewViewSnapshot>(() =>
    emptySnapshot(canProductReviews ? 'loading' : 'loaded')
  )
  const [storeTabSnap, setStoreTabSnap] = React.useState<ReviewViewSnapshot>(() => emptySnapshot())
  const [prodTabSnap, setProdTabSnap] = React.useState<ReviewViewSnapshot>(() => emptySnapshot())

  // Tracks the highest revision observed across views & local queued mutations per section
  const observedRevisionRef = React.useRef<Record<ReviewSection, number>>({
    reviews: -1,
    'product-reviews': -1,
  })
  // Tracks the chain of contiguous revisions produced strictly by our own queued mutations
  const localChainRef = React.useRef<
    Record<ReviewSection, { baseRevision: number; currentRevision: number; mutatedIds: Set<string> }>
  >({
    reviews: { baseRevision: -1, currentRevision: -1, mutatedIds: new Set() },
    'product-reviews': { baseRevision: -1, currentRevision: -1, mutatedIds: new Set() },
  })
  // P1-7: Per-section sequential write queue (different sections still run in parallel!)
  const sectionWriteQueueRef = React.useRef<Record<ReviewSection, Promise<void>>>({
    reviews: Promise.resolve(),
    'product-reviews': Promise.resolve(),
  })

  // Store Reviews Tab filters
  const [storeStatus, setStoreStatus] = React.useState<string>('all')
  const [storeSearchInput, setStoreSearchInput] = React.useState('')
  const [storeQ, setStoreQ] = React.useState('')
  const [storeOffset, setStoreOffset] = React.useState(0)

  // Product Q&A Tab filters
  const [prodStatus, setProdStatus] = React.useState<string>('all')
  const [prodFilterIdInput, setProdFilterIdInput] = React.useState('')
  const [prodFilterId, setProdFilterId] = React.useState('')
  const [prodSearchInput, setProdSearchInput] = React.useState('')
  const [prodQ, setProdQ] = React.useState('')
  const [prodOffset, setProdOffset] = React.useState(0)

  // Conflict notice banner when a stale row or 409 conflict is intercepted (P0-4)
  const [conflictBanner, setConflictBanner] = React.useState<string | null>(null)

  // Per-record independent button lock (keyed by `${section}:${id}`)
  const [mutatingKeys, setMutatingKeys] = React.useState<Set<string>>(new Set())

  // Delete confirmation dialog (bound to the immutable snapshotRevision of that row!)
  const [deleteTarget, setDeleteTarget] = React.useState<{
    section: ReviewSection
    review: StoreReviewRecord
    snapshotRevision: number
  } | null>(null)

  // Inline Store Reply & Edit state (collapsed by default for clean scanning)
  const [replyOpenId, setReplyOpenId] = React.useState<string | null>(null)
  const [editingId, setEditingId] = React.useState<string | null>(null)
  const [replyDrafts, setReplyDrafts] = React.useState<Record<string, string>>({})
  const [submittingReplyIds, setSubmittingReplyIds] = React.useState<Set<string>>(new Set())

  // P2-1 & P2-4: Moderation Policy Settings with explicit loading/error state + raw multiline text!
  const [storeSettingsState, setStoreSettingsState] = React.useState<{
    status: 'loading' | 'loaded' | 'error'
    data: ReviewModerationSettings | null
    error: string | null
  }>({ status: canStoreReviews ? 'loading' : 'loaded', data: null, error: null })
  const [prodSettingsState, setProdSettingsState] = React.useState<{
    status: 'loading' | 'loaded' | 'error'
    data: ReviewModerationSettings | null
    error: string | null
  }>({ status: canProductReviews ? 'loading' : 'loaded', data: null, error: null })

  const [settingsDialogOpen, setSettingsDialogOpen] = React.useState(false)
  const [settingsSection, setSettingsSection] = React.useState<ReviewSection>('reviews')
  const canWritePolicy = settingsSection === 'reviews' ? canWriteStore : canWriteProduct
  const [settingsRevision, setSettingsRevision] = React.useState(0)
  const [settingsRequireApproval, setSettingsRequireApproval] = React.useState(true)
  const [blockedWordsText, setBlockedWordsText] = React.useState('')
  // P1-7: Track per-field dirty state & baseline for conflict-safe field-level merge!
  const [requireApprovalDirty, setRequireApprovalDirty] = React.useState(false)
  const [blockedWordsDirty, setBlockedWordsDirty] = React.useState(false)
  const [settingsBaselineRequireApproval, setSettingsBaselineRequireApproval] = React.useState(true)
  const [settingsBaselineWords, setSettingsBaselineWords] = React.useState<string[]>([])
  const [settingsFieldConflictDiff, setSettingsFieldConflictDiff] =
    React.useState<SettingsFieldConflictDiff | null>(null)
  const [settingsConflictError, setSettingsConflictError] = React.useState<string | null>(null)
  const [reloadingSettings, setReloadingSettings] = React.useState(false)
  const [savingSettings, setSavingSettings] = React.useState(false)
  // P1-7: Strictly isolate async policy requests by dialog instance, active section, and request seq!
  const policyDialogInstanceRef = React.useRef(0)
  const activePolicySectionRef = React.useRef<ReviewSection>('reviews')
  const policyReqSeqRef = React.useRef(0)
  const sectionSettingsSeqRef = React.useRef<Record<ReviewSection, number>>({
    reviews: 0,
    'product-reviews': 0,
  })

  const [loadingMorePending, setLoadingMorePending] = React.useState(false)
  const [pendingLoadMoreError, setPendingLoadMoreError] = React.useState<string | null>(null)

  const pendingSeqRef = React.useRef(0)
  const storeSeqRef = React.useRef(0)
  const prodSeqRef = React.useRef(0)

  // Whenever ANY view observes a higher revision for `section`, immediately invalidate older views of that section!
  const recordObservedRevision = React.useCallback(
    (section: ReviewSection, rev: number, sourceView: 'pending' | 'tab') => {
      const prevObserved = observedRevisionRef.current[section]
      if (rev > prevObserved) {
        observedRevisionRef.current[section] = rev
        // External revision jump detected -> reset local chain so older views cannot borrow this revision!
        localChainRef.current[section] = {
          baseRevision: rev,
          currentRevision: rev,
          mutatedIds: new Set(),
        }
      }
      if (section === 'reviews') {
        if (sourceView !== 'pending') {
          setPendingStoreSnap(prev =>
            prev.status === 'loaded' && prev.revision < rev ? { ...prev, stale: true } : prev
          )
        }
        if (sourceView !== 'tab') {
          setStoreTabSnap(prev =>
            prev.status === 'loaded' && prev.revision < rev ? { ...prev, stale: true } : prev
          )
        }
      } else {
        if (sourceView !== 'pending') {
          setPendingProdSnap(prev =>
            prev.status === 'loaded' && prev.revision < rev ? { ...prev, stale: true } : prev
          )
        }
        if (sourceView !== 'tab') {
          setProdTabSnap(prev =>
            prev.status === 'loaded' && prev.revision < rev ? { ...prev, stale: true } : prev
          )
        }
      }
    },
    []
  )

  const loadSectionSettings = React.useCallback(async (section: ReviewSection) => {
    const seq = ++sectionSettingsSeqRef.current[section]
    const setter = section === 'reviews' ? setStoreSettingsState : setProdSettingsState
    setter(prev => ({ ...prev, status: 'loading', error: null }))
    try {
      const data = await adminApi.getReviewSettings(section)
      if (seq === sectionSettingsSeqRef.current[section]) {
        setter({ status: 'loaded', data, error: null })
      }
      return data
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load moderation policy'
      if (seq === sectionSettingsSeqRef.current[section]) {
        setter({ status: 'error', data: null, error: msg })
      }
      return null
    }
  }, [])

  const loadPendingQueue = React.useCallback(async (): Promise<{ ok: boolean }> => {
    if (!permissions.canAccessReviews) return { ok: true }
    const seq = ++pendingSeqRef.current
    setPendingLoadMoreError(null)
    if (canStoreReviews) {
      setPendingStoreSnap(prev => ({ ...prev, status: 'loading', error: null }))
    }
    if (canProductReviews) {
      setPendingProdSnap(prev => ({ ...prev, status: 'loading', error: null }))
    }

    const [sRes, pRes] = await Promise.allSettled([
      canStoreReviews
        ? adminApi.listStoreReviews('reviews', { status: 'pending', limit: PENDING_PAGE_SIZE, offset: 0 })
        : Promise.resolve(null),
      canProductReviews
        ? adminApi.listStoreReviews('product-reviews', {
            status: 'pending',
            limit: PENDING_PAGE_SIZE,
            offset: 0,
          })
        : Promise.resolve(null),
    ])

    if (seq !== pendingSeqRef.current) return { ok: true }

    let allOk = true
    if (canStoreReviews) {
      if (sRes.status === 'fulfilled' && sRes.value) {
        const rev = sRes.value.revision ?? 0
        setPendingStoreSnap({
          status: 'loaded',
          items: sRes.value.reviews || [],
          count: sRes.value.count ?? (sRes.value.reviews || []).length,
          revision: rev,
          stale: false,
          error: null,
        })
        recordObservedRevision('reviews', rev, 'pending')
      } else {
        allOk = false
        setPendingStoreSnap({
          status: 'error',
          items: [],
          count: null,
          revision: 0,
          stale: false,
          error:
            sRes.status === 'rejected' && sRes.reason instanceof Error
              ? sRes.reason.message
              : 'Failed to load pending store reviews',
        })
      }
    }

    if (canProductReviews) {
      if (pRes.status === 'fulfilled' && pRes.value) {
        const rev = pRes.value.revision ?? 0
        setPendingProdSnap({
          status: 'loaded',
          items: pRes.value.reviews || [],
          count: pRes.value.count ?? (pRes.value.reviews || []).length,
          revision: rev,
          stale: false,
          error: null,
        })
        recordObservedRevision('product-reviews', rev, 'pending')
      } else {
        allOk = false
        setPendingProdSnap({
          status: 'error',
          items: [],
          count: null,
          revision: 0,
          stale: false,
          error:
            pRes.status === 'rejected' && pRes.reason instanceof Error
              ? pRes.reason.message
              : 'Failed to load pending product Q&A',
        })
      }
    }

    return { ok: allOk }
  }, [permissions.canAccessReviews, canStoreReviews, canProductReviews, recordObservedRevision])

  const loadStoreReviews = React.useCallback(async (): Promise<{ ok: boolean }> => {
    if (!canStoreReviews) return { ok: true }
    const seq = ++storeSeqRef.current
    setStoreTabSnap(prev => ({ ...prev, status: 'loading', error: null }))
    try {
      const res = await adminApi.listStoreReviews('reviews', {
        status: storeStatus !== 'all' ? storeStatus : undefined,
        q: storeQ.trim() || undefined,
        limit: PAGE_SIZE,
        offset: storeOffset,
      })
      if (seq !== storeSeqRef.current) return { ok: true }
      const rev = res.revision ?? 0
      setStoreTabSnap({
        status: 'loaded',
        items: res.reviews || [],
        count: res.count ?? (res.reviews || []).length,
        revision: rev,
        stale: false,
        error: null,
      })
      recordObservedRevision('reviews', rev, 'tab')
      return { ok: true }
    } catch (err) {
      if (seq !== storeSeqRef.current) return { ok: false }
      setStoreTabSnap({
        status: 'error',
        items: [],
        count: null,
        revision: 0,
        stale: false,
        error: err instanceof Error ? err.message : 'Failed to load store reviews',
      })
      return { ok: false }
    }
  }, [canStoreReviews, storeStatus, storeQ, storeOffset, recordObservedRevision])

  const loadProductReviews = React.useCallback(async (): Promise<{ ok: boolean }> => {
    if (!canProductReviews) return { ok: true }
    const seq = ++prodSeqRef.current
    setProdTabSnap(prev => ({ ...prev, status: 'loading', error: null }))
    try {
      const res = await adminApi.listStoreReviews('product-reviews', {
        status: prodStatus !== 'all' ? prodStatus : undefined,
        product_id: prodFilterId.trim() || undefined,
        q: prodQ.trim() || undefined,
        limit: PAGE_SIZE,
        offset: prodOffset,
      })
      if (seq !== prodSeqRef.current) return { ok: true }
      const rev = res.revision ?? 0
      setProdTabSnap({
        status: 'loaded',
        items: res.reviews || [],
        count: res.count ?? (res.reviews || []).length,
        revision: rev,
        stale: false,
        error: null,
      })
      recordObservedRevision('product-reviews', rev, 'tab')
      return { ok: true }
    } catch (err) {
      if (seq !== prodSeqRef.current) return { ok: false }
      setProdTabSnap({
        status: 'error',
        items: [],
        count: null,
        revision: 0,
        stale: false,
        error: err instanceof Error ? err.message : 'Failed to load product Q&A',
      })
      return { ok: false }
    }
  }, [canProductReviews, prodStatus, prodFilterId, prodQ, prodOffset, recordObservedRevision])

  React.useEffect(() => {
    if (!permissions.canAccessReviews) return
    if (canStoreReviews) void loadSectionSettings('reviews')
    if (canProductReviews) void loadSectionSettings('product-reviews')
    void loadPendingQueue()
  }, [permissions.canAccessReviews, canStoreReviews, canProductReviews, loadSectionSettings, loadPendingQueue])

  // P0-4: Switching tabs automatically refreshes stale views immediately (without double-fetching if already loading!)
  React.useEffect(() => {
    const needPendingRefresh =
      tab === 'pending' &&
      ((pendingStoreSnap.stale && pendingStoreSnap.status !== 'loading') ||
        (pendingProdSnap.stale && pendingProdSnap.status !== 'loading'))
    if (needPendingRefresh) {
      void loadPendingQueue()
    } else if (tab === 'store' && canStoreReviews) {
      void loadStoreReviews()
    } else if (tab === 'product' && canProductReviews) {
      void loadProductReviews()
    }
  }, [
    tab,
    canStoreReviews,
    canProductReviews,
    pendingStoreSnap.stale,
    pendingStoreSnap.status,
    pendingProdSnap.stale,
    pendingProdSnap.status,
    loadPendingQueue,
    loadStoreReviews,
    loadProductReviews,
  ])

  const pendingQueue = React.useMemo(
    () => buildPendingModerationQueue(pendingStoreSnap.items, pendingProdSnap.items),
    [pendingStoreSnap.items, pendingProdSnap.items]
  )

  const productThreads = React.useMemo(
    () => buildProductCommentThreads(prodTabSnap.items),
    [prodTabSnap.items]
  )

  if (!permissions.canAccessReviews) {
    return (
      <div className="mx-auto max-w-2xl py-8">
        <Alert variant="warning" data-testid="reviews-no-permission">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>{t('无权访问评价与问答审核模块', 'Reviews Moderation Access Required')}</AlertTitle>
          <AlertDescription>
            {t(
              '当前员工账号未分配评价或商品问答页面权限，请联系超级管理员开通。',
              'Your staff account does not have Reviews or Product Q&A page access.'
            )}
          </AlertDescription>
        </Alert>
      </div>
    )
  }

  const refreshSectionViews = async (section: ReviewSection): Promise<boolean> => {
    const tasks: Array<Promise<{ ok: boolean }>> = [loadPendingQueue()]
    if (section === 'reviews' && (tab === 'store' || storeTabSnap.status === 'loaded')) {
      tasks.push(loadStoreReviews())
    }
    if (section === 'product-reviews' && (tab === 'product' || prodTabSnap.status === 'loaded')) {
      tasks.push(loadProductReviews())
    }
    const results = await Promise.all(tasks)
    return results.every(r => r.ok)
  }

  // P1-7: Enqueue writes strictly per-section so same-section actions serialize cleanly while
  // different sections (`reviews` vs `product-reviews`) remain parallel!
  const enqueueSectionWrite = <T,>(section: ReviewSection, task: () => Promise<T>): Promise<T> => {
    const prev = sectionWriteQueueRef.current[section]
    const next = prev.catch(() => undefined).then(task)
    sectionWriteQueueRef.current[section] = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }

  const renderProductCommentEditor = (item: StoreReviewRecord, locked: boolean) => {
    const editKey = `product-reviews:${item.id}`
    if (!canWriteProduct || editingId !== editKey) return null
    return (
      <form
        key={`${item.id}-${prodTabSnap.revision}`}
        className="mt-3 space-y-2.5 rounded-lg border border-border bg-muted/60 p-3.5"
        data-testid={`edit-comment-form-${item.id}`}
        onSubmit={event => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          void handleModerate('product-reviews', item, item.status, prodTabSnap.revision, prodTabSnap.stale, {
            title: String(data.get('title') ?? '').trim(),
            content: String(data.get('content') ?? '').trim(),
          }).then(() => {
            setEditingId(prev => (prev === editKey ? null : prev))
          })
        }}
      >
        <div className="text-xs font-medium text-foreground">{t('编辑内容', 'Edit comment')}</div>
        <Input
          name="title"
          defaultValue={item.title}
          maxLength={200}
          placeholder={t('标题（选填）', 'Title (optional)')}
          className="bg-background"
          aria-label={t('标题', 'Title')}
        />
        <Textarea
          name="content"
          defaultValue={item.content}
          required
          rows={3}
          maxLength={5000}
          className="bg-background"
          aria-label={t('正文', 'Comment')}
        />
        <div className="flex items-center justify-end gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => setEditingId(null)}>
            {t('取消', 'Cancel')}
          </Button>
          <Button
            type="submit"
            size="sm"
            disabled={locked}
            className="bg-primary text-primary-foreground hover:bg-primary/90"
          >
            {t('保存修改', 'Save Changes')}
          </Button>
        </div>
      </form>
    )
  }

  // P0-4 + P1-7: Bound strictly to the row's immutable `snapshotRevision` and live stale state!
  const handleModerate = async (
    section: ReviewSection,
    review: StoreReviewRecord,
    nextStatus: ReviewStatus,
    snapshotRevision: number,
    isSnapshotStale = false,
    edit?: { title: string; content: string; store_reply?: string }
  ) => {
    const canWrite = section === 'reviews' ? canWriteStore : canWriteProduct
    if (!canWrite) return

    // P0-4 HARD INTERCEPT: Never fire any request for a stale snapshot row!
    if (isSnapshotStale) {
      const msg = t(
        `记录「${review.reviewer_name}」所在列表版本已失效，已阻止提交旧快照内容，请等待最新数据加载完成后再操作。`,
        `Snapshot for "${review.reviewer_name}" is stale; submission blocked until latest data finishes loading.`
      )
      setConflictBanner(msg)
      toast.warning(msg)
      return
    }

    const lockKey = `${section}:${review.id}`
    if (mutatingKeys.has(lockKey)) return
    setMutatingKeys(prev => new Set(prev).add(lockKey))
    setConflictBanner(null)

    try {
      await enqueueSectionWrite(section, async () => {
        const observed = observedRevisionRef.current[section]
        const chain = localChainRef.current[section]

        // Determine the safe revision to send:
        // 1. If snapshotRevision === observed, snapshot is 100% current -> use snapshotRevision.
        // 2. If snapshotRevision < observed, ONLY allow advancing if this exact delta was produced
        //    strictly by our own queued mutations on OTHER record IDs (never an external edit!).
        let revisionToSend: number | null = null
        if (snapshotRevision === observed || observed < 0) {
          revisionToSend = snapshotRevision
        } else if (
          chain.baseRevision === snapshotRevision &&
          chain.currentRevision === observed &&
          !chain.mutatedIds.has(review.id)
        ) {
          revisionToSend = chain.currentRevision
        }

        if (revisionToSend === null) {
          // P0-4 HARD INTERCEPT: External revision bump detected — NEVER replay stale row body!
          const msg = t(
            `记录「${review.reviewer_name}」所在列表已被更新至新版本，已阻止提交旧快照内容。已为您自动刷新最新数据，请核对后再操作。`,
            `List for "${review.reviewer_name}" was updated externally; stale snapshot submission blocked. Refreshed latest data — please verify before retrying.`
          )
          setConflictBanner(msg)
          toast.warning(msg)
          await refreshSectionViews(section)
          return
        }

        const payload = buildModerationReviewPayload(
          review,
          nextStatus,
          section === 'product-reviews'
        )
        const res = await adminApi.saveStoreReview(section, {
          review: edit ? { ...payload, ...edit } : payload,
          revision: revisionToSend,
        })

        // Advance local contiguous chain so a queued second click on a DIFFERENT item from the same
        // fresh snapshot succeeds cleanly without colliding on the old revision!
        const nextRev = res.revision
        observedRevisionRef.current[section] = nextRev
        if (nextRev === revisionToSend + 1) {
          if (chain.baseRevision === snapshotRevision) {
            chain.currentRevision = nextRev
            chain.mutatedIds.add(review.id)
          } else {
            localChainRef.current[section] = {
              baseRevision: snapshotRevision,
              currentRevision: nextRev,
              mutatedIds: new Set([review.id]),
            }
          }
        } else {
          localChainRef.current[section] = {
            baseRevision: nextRev,
            currentRevision: nextRev,
            mutatedIds: new Set(),
          }
        }

        const actionLabel = edit ? t('评价与回复已保存', 'Review and reply saved') :
          nextStatus === 'approved'
            ? t('已审核通过', 'Approved')
            : nextStatus === 'spam'
              ? t('已驳回并隐藏', 'Hidden')
              : t('已删除移入回收站', 'Moved to trash')

        const refreshed = await refreshSectionViews(section)
        if (refreshed) {
          toast.success(actionLabel)
        } else {
          toast.warning(
            t(
              `${actionLabel}，但列表刷新失败，请点击手动刷新。`,
              `${actionLabel}, but list refresh failed. Please refresh manually.`
            )
          )
        }
      })
    } catch (err) {
      if (isRevisionConflictError(err)) {
        const msg = t(
          '服务端记录版本已发生变更（409 冲突），已停止写入并自动重新拉取最新内容，请核对后再确认操作。',
          'Server revision changed (conflict). Write halted and latest content reloaded — please verify before retrying.'
        )
        setConflictBanner(msg)
        toast.warning(msg)
        await refreshSectionViews(section)
      } else {
        toast.error(
          err instanceof Error
            ? err.message
            : t('提交审核操作失败，请重试', 'Moderation request failed')
        )
      }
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
    await handleModerate(target.section, target.review, 'trash', target.snapshotRevision)
  }

  const handleStoreReply = async (parentComment: StoreReviewRecord, snapshotRevision: number) => {
    if (!canWriteProduct) return
    const content = (replyDrafts[parentComment.id] || '').trim()
    if (!content) {
      toast.error(t('请输入回复内容', 'Please enter a reply message'))
      return
    }
    if (submittingReplyIds.has(parentComment.id)) return
    setSubmittingReplyIds(prev => new Set(prev).add(parentComment.id))
    setConflictBanner(null)

    try {
      await enqueueSectionWrite('product-reviews', async () => {
        const observed = observedRevisionRef.current['product-reviews']
        const chain = localChainRef.current['product-reviews']
        let revisionToSend: number | null = null
        if (snapshotRevision === observed || observed < 0) {
          revisionToSend = snapshotRevision
        } else if (chain.baseRevision === snapshotRevision && chain.currentRevision === observed) {
          revisionToSend = chain.currentRevision
        }

        if (revisionToSend === null) {
          const msg = t(
            '商品问答列表已有新版本更新，已为您刷新最新内容，请确认后再次发送回复。',
            'Product Q&A list was updated externally; refreshed latest threads — please re-confirm.'
          )
          setConflictBanner(msg)
          toast.warning(msg)
          await refreshSectionViews('product-reviews')
          return
        }

        const res = await adminApi.saveStoreReview('product-reviews', {
          review: {
            reviewer_name: OFFICIAL_SUPPORT_NAME,
            content,
            title: '',
            rating: null,
            status: 'approved',
            product_id: parentComment.product_id || '',
            parent_id: parentComment.id,
            media: [],
          },
          revision: revisionToSend,
        })

        const nextRev = res.revision
        observedRevisionRef.current['product-reviews'] = nextRev
        localChainRef.current['product-reviews'] = {
          baseRevision: nextRev,
          currentRevision: nextRev,
          mutatedIds: new Set(),
        }

        setReplyDrafts(prev => ({ ...prev, [parentComment.id]: '' }))
        setReplyOpenId(null)

        const refreshed = await refreshSectionViews('product-reviews')
        if (refreshed) {
          toast.success(t('店铺回复已发布', 'Store reply published'))
        } else {
          toast.warning(
            t('店铺回复已发布，但列表刷新失败，请手动刷新。', 'Store reply published, but list refresh failed.')
          )
        }
      })
    } catch (err) {
      if (isRevisionConflictError(err)) {
        const msg = t(
          '问答列表版本发生冲突，已保留您的草稿并重新加载最新问答，请核对后重发。',
          'Revision conflict while replying — your draft was preserved and latest Q&A reloaded.'
        )
        setConflictBanner(msg)
        toast.warning(msg)
        await refreshSectionViews('product-reviews')
      } else {
        toast.error(err instanceof Error ? err.message : t('发布回复失败', 'Failed to publish reply'))
      }
    } finally {
      setSubmittingReplyIds(prev => {
        const next = new Set(prev)
        next.delete(parentComment.id)
        return next
      })
    }
  }

  // P0-4 + P2-1: Pending Load More strictly validates requestSeq + offset + matching revision!
  // If revision advanced mid-pagination, NEVER stamp new revision onto old page-1 rows; reload from offset=0.
  // On 503/network error, retain loaded rows and show explicit inline error + Retry.
  const handleLoadMorePending = async () => {
    if (loadingMorePending) return
    const reqSeq = pendingSeqRef.current
    const storeNeedMore =
      canStoreReviews &&
      pendingStoreSnap.status === 'loaded' &&
      pendingStoreSnap.count !== null &&
      pendingStoreSnap.items.length < pendingStoreSnap.count
    const prodNeedMore =
      canProductReviews &&
      pendingProdSnap.status === 'loaded' &&
      pendingProdSnap.count !== null &&
      pendingProdSnap.items.length < pendingProdSnap.count
    if (!storeNeedMore && !prodNeedMore) return

    const storeOffset = pendingStoreSnap.items.length
    const storeExpectedRev = pendingStoreSnap.revision
    const prodOffset = pendingProdSnap.items.length
    const prodExpectedRev = pendingProdSnap.revision

    setLoadingMorePending(true)
    setPendingLoadMoreError(null)

    try {
      let revisionChanged = false
      const errors: string[] = []

      const [storeRes, prodRes] = await Promise.allSettled([
        storeNeedMore
          ? adminApi.listStoreReviews('reviews', {
              status: 'pending',
              limit: PENDING_PAGE_SIZE,
              offset: storeOffset,
            })
          : Promise.resolve(null),
        prodNeedMore
          ? adminApi.listStoreReviews('product-reviews', {
              status: 'pending',
              limit: PENDING_PAGE_SIZE,
              offset: prodOffset,
            })
          : Promise.resolve(null),
      ])

      if (reqSeq !== pendingSeqRef.current) return

      // P0-4: Check revision mismatch on BOTH sections FIRST before appending either section!
      let storeRevChanged = false
      let prodRevChanged = false
      let storeNewRev = storeExpectedRev
      let prodNewRev = prodExpectedRev

      if (
        storeNeedMore &&
        storeRes.status === 'fulfilled' &&
        storeRes.value &&
        (storeRes.value.revision ?? 0) !== storeExpectedRev
      ) {
        revisionChanged = true
        storeRevChanged = true
        storeNewRev = storeRes.value.revision ?? storeExpectedRev + 1
      }
      if (
        prodNeedMore &&
        prodRes.status === 'fulfilled' &&
        prodRes.value &&
        (prodRes.value.revision ?? 0) !== prodExpectedRev
      ) {
        revisionChanged = true
        prodRevChanged = true
        prodNewRev = prodRes.value.revision ?? prodExpectedRev + 1
      }

      if (revisionChanged) {
        // P0-4: IMMEDIATELY invalidate stale rows & bump observedRevision BEFORE reloading offset=0!
        // This disables all stale row buttons and hard-blocks submission even if reload is slow/paused.
        if (storeRevChanged) {
          observedRevisionRef.current.reviews = Math.max(observedRevisionRef.current.reviews, storeNewRev)
          localChainRef.current.reviews = {
            baseRevision: storeNewRev,
            currentRevision: storeNewRev,
            mutatedIds: new Set(),
          }
          setPendingStoreSnap(prev => ({ ...prev, stale: true }))
          setStoreTabSnap(prev => (prev.status === 'loaded' ? { ...prev, stale: true } : prev))
          setDeleteTarget(prev => (prev?.section === 'reviews' ? null : prev))
        }
        if (prodRevChanged) {
          observedRevisionRef.current['product-reviews'] = Math.max(
            observedRevisionRef.current['product-reviews'],
            prodNewRev
          )
          localChainRef.current['product-reviews'] = {
            baseRevision: prodNewRev,
            currentRevision: prodNewRev,
            mutatedIds: new Set(),
          }
          setPendingProdSnap(prev => ({ ...prev, stale: true }))
          setProdTabSnap(prev => (prev.status === 'loaded' ? { ...prev, stale: true } : prev))
          setDeleteTarget(prev => (prev?.section === 'product-reviews' ? null : prev))
        }

        const msg = t(
          '待审队列在翻页期间发生版本更新，已锁定旧页快照并从第一页重新拉取最新数据，请重新核对后再操作。',
          'Pending queue revision changed while loading the next page. Locked stale pages and reloading from page 1 — please re-verify before moderating.'
        )
        setConflictBanner(msg)
        toast.warning(msg)
        setLoadingMorePending(false)
        await loadPendingQueue()
        return
      }

      if (storeNeedMore) {
        if (storeRes.status === 'fulfilled' && storeRes.value) {
          // P0-4: Validate response offset matches requested offset!
          if (typeof storeRes.value.offset === 'number' && storeRes.value.offset !== storeOffset) {
            errors.push(
              t(
                `店铺待审续页偏移不匹配（期望 ${storeOffset}，实际 ${storeRes.value.offset}），已拦截追加。`,
                `Store pending page offset mismatch (expected ${storeOffset}, got ${storeRes.value.offset}); append blocked.`
              )
            )
          } else {
            const extra = storeRes.value.reviews || []
            const nextCount = storeRes.value.count
            setPendingStoreSnap(prev => {
              if (prev.stale || prev.items.length !== storeOffset || prev.revision !== storeExpectedRev) {
                return prev
              }
              const seen = new Set(prev.items.map(r => r.id))
              return {
                ...prev,
                items: [...prev.items, ...extra.filter(r => !seen.has(r.id))],
                count: nextCount ?? prev.count,
              }
            })
          }
        } else if (storeRes.status === 'rejected') {
          errors.push(
            storeRes.reason instanceof Error
              ? storeRes.reason.message
              : 'Failed to load more pending store reviews'
          )
        }
      }

      if (prodNeedMore) {
        if (prodRes.status === 'fulfilled' && prodRes.value) {
          // P0-4: Validate response offset matches requested offset!
          if (typeof prodRes.value.offset === 'number' && prodRes.value.offset !== prodOffset) {
            errors.push(
              t(
                `商品问答待审续页偏移不匹配（期望 ${prodOffset}，实际 ${prodRes.value.offset}），已拦截追加。`,
                `Q&A pending page offset mismatch (expected ${prodOffset}, got ${prodRes.value.offset}); append blocked.`
              )
            )
          } else {
            const extra = prodRes.value.reviews || []
            const nextCount = prodRes.value.count
            setPendingProdSnap(prev => {
              if (prev.stale || prev.items.length !== prodOffset || prev.revision !== prodExpectedRev) {
                return prev
              }
              const seen = new Set(prev.items.map(r => r.id))
              return {
                ...prev,
                items: [...prev.items, ...extra.filter(r => !seen.has(r.id))],
                count: nextCount ?? prev.count,
              }
            })
          }
        } else if (prodRes.status === 'rejected') {
          errors.push(
            prodRes.reason instanceof Error
              ? prodRes.reason.message
              : 'Failed to load more pending product Q&A'
          )
        }
      }

      if (errors.length > 0) {
        setPendingLoadMoreError(errors.join(' · '))
      }
    } catch (err) {
      if (reqSeq === pendingSeqRef.current) {
        setPendingLoadMoreError(
          err instanceof Error ? err.message : t('加载下一页待审失败', 'Failed to load more pending items')
        )
      }
    } finally {
      setLoadingMorePending(false)
    }
  }

  // P2-4 & P1-7: Settings dialog with strict dialog-instance/section/seq guards + array-level diff!
  const closeSettingsDialog = () => {
    policyDialogInstanceRef.current += 1
    policyReqSeqRef.current += 1
    setReloadingSettings(false)
    setSavingSettings(false)
    setSettingsDialogOpen(false)
  }

  const openSettingsDialog = (section: ReviewSection) => {
    policyDialogInstanceRef.current += 1
    policyReqSeqRef.current += 1
    activePolicySectionRef.current = section

    const current = section === 'reviews' ? storeSettingsState.data : prodSettingsState.data
    const words = Array.isArray(current?.blocked_words)
      ? normalizeBlockedWordsArray(current.blocked_words)
      : []
    setSettingsSection(section)
    setSettingsRevision(current?.revision ?? 0)
    setSettingsRequireApproval(current ? current.require_approval : true)
    setSettingsBaselineRequireApproval(current ? current.require_approval : true)
    setBlockedWordsText(words.join('\n'))
    setSettingsBaselineWords(words)
    setRequireApprovalDirty(false)
    setBlockedWordsDirty(false)
    setSettingsFieldConflictDiff(null)
    setSettingsConflictError(null)
    setReloadingSettings(false)
    setSavingSettings(false)
    setSettingsDialogOpen(true)
  }

  const handleReloadLatestSettings = async (keepDraft: boolean) => {
    const dialogInstance = policyDialogInstanceRef.current
    const targetSection = settingsSection
    const reqSeq = ++policyReqSeqRef.current

    setReloadingSettings(true)
    try {
      const latest = await loadSectionSettings(targetSection)
      // P1-7: Strictly reject late/stale response if dialog was closed, switched section, or superseded!
      if (
        !latest ||
        dialogInstance !== policyDialogInstanceRef.current ||
        targetSection !== activePolicySectionRef.current ||
        reqSeq !== policyReqSeqRef.current
      ) {
        return
      }

      const latestWords = Array.isArray(latest.blocked_words)
        ? normalizeBlockedWordsArray(latest.blocked_words)
        : []
      setSettingsRevision(latest.revision)
      setSettingsConflictError(null)

      if (!keepDraft) {
        setSettingsRequireApproval(latest.require_approval)
        setSettingsBaselineRequireApproval(latest.require_approval)
        setBlockedWordsText(latestWords.join('\n'))
        setSettingsBaselineWords(latestWords)
        setRequireApprovalDirty(false)
        setBlockedWordsDirty(false)
        setSettingsFieldConflictDiff(null)
        toast.info(t('已加载服务端最新审核策略。', 'Loaded latest server moderation policy.'))
        return
      }

      // P1-7: Field-level merge — untouched fields adopt latest server value; same-field conflicts compare arrays element-by-element!
      let requireApprovalConflict: { server: boolean; draft: boolean } | null = null
      if (!requireApprovalDirty) {
        setSettingsRequireApproval(latest.require_approval)
      } else if (
        latest.require_approval !== settingsBaselineRequireApproval &&
        latest.require_approval !== settingsRequireApproval
      ) {
        requireApprovalConflict = {
          server: latest.require_approval,
          draft: settingsRequireApproval,
        }
      }

      let blockedWordsConflict: { server: string[]; draft: string[] } | null = null
      const baselineList = normalizeBlockedWordsArray(settingsBaselineWords)
      if (!blockedWordsDirty) {
        setBlockedWordsText(latestWords.join('\n'))
      } else if (!normalizedWordArraysEqual(latestWords, baselineList)) {
        const draftList = normalizeBlockedWordsText(blockedWordsText)
        if (!normalizedWordArraysEqual(draftList, latestWords)) {
          blockedWordsConflict = {
            server: latestWords,
            draft: draftList,
          }
        }
      }

      setSettingsBaselineRequireApproval(latest.require_approval)
      setSettingsBaselineWords(latestWords)
      if (requireApprovalConflict || blockedWordsConflict) {
        setSettingsFieldConflictDiff({
          requireApprovalConflict,
          blockedWordsConflict,
        })
        toast.warning(
          t('已同步最新版本号，但存在同字段冲突，请核对差异后再保存。', 'Synced revision with same-field conflict — review diff before saving.')
        )
      } else {
        setSettingsFieldConflictDiff(null)
        toast.info(
          t(
            '已同步最新策略并合并未修改字段，您编辑的草稿已保留，可直接保存。',
            'Synced latest policy: untouched fields updated from server and your edited draft preserved.'
          )
        )
      }
    } finally {
      if (
        dialogInstance === policyDialogInstanceRef.current &&
        targetSection === activePolicySectionRef.current &&
        reqSeq === policyReqSeqRef.current
      ) {
        setReloadingSettings(false)
      }
    }
  }

  const handleSaveSettings = async () => {
    const targetSection = settingsSection
    const canWrite = targetSection === 'reviews' ? canWriteStore : canWriteProduct
    if (!canWrite || savingSettings) return

    const dialogInstance = policyDialogInstanceRef.current
    const reqSeq = ++policyReqSeqRef.current
    setSavingSettings(true)
    setSettingsConflictError(null)
    try {
      // P2-4: Normalize raw multiline text ONLY on save!
      const normalizedWords = normalizeBlockedWordsText(blockedWordsText)
      const saved = await adminApi.saveReviewSettings(targetSection, {
        revision: settingsRevision,
        require_approval: settingsRequireApproval,
        blocked_words: normalizedWords,
      })
      if (targetSection === 'reviews') {
        setStoreSettingsState({ status: 'loaded', data: saved, error: null })
      } else {
        setProdSettingsState({ status: 'loaded', data: saved, error: null })
      }
      if (
        dialogInstance !== policyDialogInstanceRef.current ||
        targetSection !== activePolicySectionRef.current ||
        reqSeq !== policyReqSeqRef.current
      ) {
        return
      }
      closeSettingsDialog()
      toast.success(t('审核策略设置已保存', 'Moderation policy saved'))
    } catch (err) {
      if (
        dialogInstance !== policyDialogInstanceRef.current ||
        targetSection !== activePolicySectionRef.current ||
        reqSeq !== policyReqSeqRef.current
      ) {
        return
      }
      if (isRevisionConflictError(err)) {
        // P1-7: Preserve user's edited blockedWordsText draft and offer explicit reload!
        setSettingsConflictError(
          t(
            '服务端审核策略已被他人更新（版本冲突）。您的屏蔽词编辑草稿已完整保留，请点击下方按钮同步最新策略后再保存。',
            'Moderation policy changed on server (revision conflict). Your draft is preserved — reload latest policy before saving.'
          )
        )
      } else {
        toast.error(err instanceof Error ? err.message : t('保存审核设置失败', 'Failed to save policy'))
      }
    } finally {
      if (
        dialogInstance === policyDialogInstanceRef.current &&
        targetSection === activePolicySectionRef.current &&
        reqSeq === policyReqSeqRef.current
      ) {
        setSavingSettings(false)
      }
    }
  }

  const pendingHasError =
    (canStoreReviews && pendingStoreSnap.status === 'error') ||
    (canProductReviews && pendingProdSnap.status === 'error')
  const pendingLoading =
    (canStoreReviews && pendingStoreSnap.status === 'loading') ||
    (canProductReviews && pendingProdSnap.status === 'loading')
  const pendingTotalCount =
    (canStoreReviews ? pendingStoreSnap.count ?? 0 : 0) +
    (canProductReviews ? pendingProdSnap.count ?? 0 : 0)
  const pendingHasMore =
    (canStoreReviews &&
      pendingStoreSnap.count !== null &&
      pendingStoreSnap.items.length < pendingStoreSnap.count) ||
    (canProductReviews &&
      pendingProdSnap.count !== null &&
      pendingProdSnap.items.length < pendingProdSnap.count)


  return (
    <div className="space-y-5">
      {/* Page Header + Moderation Policy Status Bar (P2-1: explicit error chip with Retry) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            {t('评价与问答审核', 'Reviews & Q&A Moderation')}
          </h1>
          {!pendingHasError && pendingTotalCount > 0 && (
            <Badge variant="warning" className="tabular-nums" data-testid="pending-queue-badge">
              {t(`${pendingTotalCount} 条待审`, `${pendingTotalCount} Pending`)}
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2" data-testid="moderation-policy-bar">
          {canStoreReviews &&
            (storeSettingsState.status === 'error' ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void loadSectionSettings('reviews')}
                data-testid="store-policy-error-btn"
                className="border-red-200 text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40"
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                {t('店铺策略加载失败 · 重试', 'Store Policy Failed · Retry')}
              </Button>
            ) : storeSettingsState.status === 'loaded' && storeSettingsState.data ? (
              <button
                type="button"
                onClick={() => openSettingsDialog('reviews')}
                data-testid="store-policy-btn"
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent transition-colors cursor-pointer"
              >
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                <span>{t('店铺评价', 'Store')}:</span>
                <Badge
                  variant={storeSettingsState.data.require_approval ? 'info' : 'warning'}
                  className="text-[10px] px-1.5 py-0"
                >
                  {storeSettingsState.data.require_approval
                    ? t('先审后发', 'Approval Required')
                    : t('直接公开', 'Auto-Publish')}
                </Badge>
                <Settings2 className="h-3 w-3 text-muted-foreground ml-0.5" />
              </button>
            ) : (
              <Skeleton className="h-8 w-36" />
            ))}

          {canProductReviews &&
            (prodSettingsState.status === 'error' ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void loadSectionSettings('product-reviews')}
                data-testid="product-policy-error-btn"
                className="border-red-200 text-red-700 hover:bg-red-50 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40"
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                {t('问答策略加载失败 · 重试', 'Q&A Policy Failed · Retry')}
              </Button>
            ) : prodSettingsState.status === 'loaded' && prodSettingsState.data ? (
              <button
                type="button"
                onClick={() => openSettingsDialog('product-reviews')}
                data-testid="product-policy-btn"
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent transition-colors cursor-pointer"
              >
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                <span>{t('商品问答', 'Q&A')}:</span>
                <Badge
                  variant={prodSettingsState.data.require_approval ? 'info' : 'warning'}
                  className="text-[10px] px-1.5 py-0"
                >
                  {prodSettingsState.data.require_approval
                    ? t('先审后发', 'Approval Required')
                    : t('直接公开', 'Auto-Publish')}
                </Badge>
                <Settings2 className="h-3 w-3 text-muted-foreground ml-0.5" />
              </button>
            ) : (
              <Skeleton className="h-8 w-36" />
            ))}
        </div>
      </div>

      {/* P0-4: Explicit conflict banner when stale snapshot or 409 detected */}
      {conflictBanner && (
        <Alert variant="warning" data-testid="review-conflict-alert">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{t('检测到内容版本变更，已阻止旧快照覆盖', 'Revision Conflict — Stale Write Blocked')}</AlertTitle>
          <AlertDescription className="mt-1 flex items-center justify-between gap-2">
            <span>{conflictBanner}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => setConflictBanner(null)}>
              {t('知道了', 'Dismiss')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* Main Tabs */}
      <Tabs value={tab} onValueChange={v => setTab(v as 'pending' | 'store' | 'product')}>
        <TabsList>
          <TabsTrigger value="pending" data-testid="tab-pending-queue">
            <Inbox className="mr-1.5 h-3.5 w-3.5" />
            {t('待审队列（优先）', 'Pending Queue')}
            {!pendingHasError && (
              <Badge
                variant={pendingTotalCount > 0 ? 'warning' : 'muted'}
                className="ml-2 px-1.5 py-0 text-[10px] tabular-nums"
              >
                {pendingTotalCount}
              </Badge>
            )}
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
          <div className="flex items-center justify-end">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pendingLoading}
              onClick={() => void loadPendingQueue()}
              data-testid="pending-refresh-btn"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${pendingLoading ? 'animate-spin' : ''}`} />
              {t('刷新队列', 'Refresh Queue')}
            </Button>
          </div>

          {pendingHasError && (
            <Alert variant="destructive" data-testid="pending-load-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('部分待审队列加载失败', 'Pending Queue Load Failed')}</AlertTitle>
              <AlertDescription className="mt-2 flex items-center justify-between gap-2">
                <span>
                  {[pendingStoreSnap.error, pendingProdSnap.error].filter(Boolean).join(' · ')}
                </span>
                <Button size="sm" variant="outline" onClick={() => void loadPendingQueue()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试', 'Retry')}
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {pendingLoading && pendingQueue.length === 0 ? (
            <div className="space-y-3">
              <Skeleton className="h-28 w-full" />
              <Skeleton className="h-28 w-full" />
            </div>
          ) : !pendingHasError && pendingQueue.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center gap-2 py-14 text-center">
                <CheckCircle2 className="h-8 w-8 text-emerald-600 dark:text-emerald-400" />
                <p className="text-sm font-medium text-foreground">
                  {t('当前待审队列已全部清空', 'All caught up — no pending reviews or Q&A')}
                </p>
              </CardContent>
            </Card>
          ) : pendingQueue.length > 0 ? (
            <div className="space-y-3" data-testid="pending-queue-list">
              {pendingQueue.map(item => {
                const { review, source, key } = item
                const locked = mutatingKeys.has(key)
                const isProduct = source === 'product-reviews'
                const canWriteItem = isProduct ? canWriteProduct : canWriteStore
                const snapshotRev = isProduct ? pendingProdSnap.revision : pendingStoreSnap.revision
                const isStale = isProduct ? pendingProdSnap.stale : pendingStoreSnap.stale

                return (
                  <Card
                    key={key}
                    data-testid={`pending-item-${review.id}`}
                    className="border-border bg-card shadow-none"
                  >
                    <CardContent className="p-4 space-y-3">
                      {isProduct && review.product_id && (
                        <ProductContextStrip
                          review={review}
                          storefrontOrigin={storefrontOrigin}
                          t={t}
                        />
                      )}
                      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={isProduct ? 'info' : 'default'}>
                              {isProduct ? t('商品问答', 'Product Q&A') : t('店铺评价', 'Store Review')}
                            </Badge>
                            <Badge variant="warning">
                              {translateReviewStatus(review.status, locale)}
                            </Badge>
                            {isStale && (
                              <Badge variant="destructive" className="text-[10px]">
                                {t('内容已更新 · 刷新中', 'Stale · Refreshing')}
                              </Badge>
                            )}
                            {review.rating ? <StarRating rating={review.rating} /> : null}
                            <span className="text-xs font-semibold text-foreground">
                              {review.reviewer_name}
                            </span>
                            {review.email && (
                              <span className="font-mono text-[11px] text-muted-foreground">
                                ({review.email})
                              </span>
                            )}
                            <span className="text-[11px] tabular-nums text-muted-foreground ml-auto">
                              {formatDateTime(review.review_date, locale)}
                            </span>
                          </div>

                          {review.title && (
                            <div className="text-sm font-semibold text-foreground">{review.title}</div>
                          )}
                          <p className="text-sm text-foreground/85 whitespace-pre-wrap break-words leading-relaxed">
                            {review.content}
                          </p>
                          <MediaAttachments media={review.media} />
                        </div>

                        {canWriteItem && (
                          <div className="flex shrink-0 flex-wrap items-center gap-2 md:flex-col md:items-stretch">
                            <Button
                              type="button"
                              size="sm"
                              disabled={locked || isStale}
                              onClick={() => void handleModerate(source, review, 'approved', snapshotRev, isStale)}
                              data-testid={`pending-approve-${review.id}`}
                              className="bg-primary text-primary-foreground hover:bg-primary/90"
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
                              disabled={locked || isStale}
                              onClick={() => void handleModerate(source, review, 'spam', snapshotRev, isStale)}
                              data-testid={`pending-hide-${review.id}`}
                            >
                              <EyeOff className="h-3.5 w-3.5" />
                              {t('驳回/隐藏', 'Reject / Hide')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={locked || isStale}
                              onClick={() => {
                                if (isStale) return
                                setDeleteTarget({
                                  section: source,
                                  review,
                                  snapshotRevision: snapshotRev,
                                })
                              }}
                              data-testid={`pending-delete-${review.id}`}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              {t('删除', 'Delete')}
                            </Button>
                          </div>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                )
              })}

              {pendingLoadMoreError && (
                <Alert variant="destructive" data-testid="pending-load-more-error">
                  <AlertTriangle className="h-4 w-4" />
                  <AlertDescription className="flex items-center justify-between gap-2 text-xs">
                    <span>{pendingLoadMoreError}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleLoadMorePending()}
                      data-testid="pending-load-more-retry-btn"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      {t('重试', 'Retry')}
                    </Button>
                  </AlertDescription>
                </Alert>
              )}

              {pendingHasMore && (
                <div className="flex items-center justify-between rounded-lg border border-border bg-muted/50 px-4 py-2.5 text-xs text-muted-foreground">
                  <span className="tabular-nums">
                    {t(
                      `当前展示 ${pendingQueue.length} / 共 ${pendingTotalCount} 条待审`,
                      `Showing ${pendingQueue.length} of ${pendingTotalCount} pending`
                    )}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={loadingMorePending}
                    onClick={() => void handleLoadMorePending()}
                    data-testid="pending-load-more-btn"
                  >
                    {loadingMorePending && <Loader2 className="h-3 w-3 animate-spin" />}
                    {t('加载更多待审', 'Load More Pending')}
                  </Button>
                </div>
              )}
            </div>
          ) : null}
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
                  disabled={storeTabSnap.status === 'loading'}
                  onClick={() => void loadStoreReviews()}
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${storeTabSnap.status === 'loading' ? 'animate-spin' : ''}`}
                  />
                  {t('刷新', 'Refresh')}
                </Button>
              </form>
            </CardContent>
          </Card>

          {storeTabSnap.status === 'error' ? (
            <Alert variant="destructive" data-testid="store-reviews-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="flex items-center justify-between gap-2">
                <span>{storeTabSnap.error}</span>
                <Button size="sm" variant="outline" onClick={() => void loadStoreReviews()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试', 'Retry')}
                </Button>
              </AlertDescription>
            </Alert>
          ) : storeTabSnap.status === 'loading' && storeTabSnap.items.length === 0 ? (
            <div className="space-y-3">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-24 w-full" />
            </div>
          ) : storeTabSnap.items.length === 0 ? (
            <Card>
              <CardContent className="p-12 text-center text-sm text-muted-foreground">
                {t('暂无匹配的店铺星级评价', 'No matching store reviews')}
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3" data-testid="store-reviews-list">
              {storeTabSnap.items.map(r => {
                const lockKey = `reviews:${r.id}`
                const locked = mutatingKeys.has(lockKey)
                const isEditingStore = editingId === lockKey
                return (
                  <Card
                    key={r.id}
                    data-testid={`store-review-${r.id}`}
                    className="border-border bg-card shadow-none"
                  >
                    <CardContent className="p-4 space-y-3">
                      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                        <div className="min-w-0 flex-1 space-y-2">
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
                          <p className="text-sm text-foreground/85 whitespace-pre-wrap break-words leading-relaxed">
                            {r.content}
                          </p>
                          <MediaAttachments media={r.media} />
                          {r.store_reply && (
                            <div className="rounded-lg border border-border bg-muted/60 px-3.5 py-2.5 text-sm">
                              <div className="mb-1 flex items-center gap-1.5">
                                <span className="inline-flex items-center rounded bg-primary px-1.5 py-0.5 text-[10px] font-medium text-primary-foreground">
                                  {OFFICIAL_SUPPORT_NAME}
                                </span>
                                <span className="text-[11px] text-muted-foreground">
                                  {t('官方回复', 'Official Reply')}
                                </span>
                              </div>
                              <p className="whitespace-pre-wrap break-words text-foreground/85 leading-relaxed">
                                {r.store_reply}
                              </p>
                            </div>
                          )}
                        </div>

                        {canWriteStore && (
                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant={isEditingStore ? 'secondary' : 'outline'}
                              disabled={locked || storeTabSnap.stale}
                              onClick={() => setEditingId(isEditingStore ? null : lockKey)}
                              data-testid={`store-edit-${r.id}`}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              {t('编辑 / 回复', 'Edit / Reply')}
                            </Button>
                            {r.status !== 'approved' && (
                              <Button
                                type="button"
                                size="sm"
                                disabled={locked || storeTabSnap.stale}
                                onClick={() =>
                                  void handleModerate(
                                    'reviews',
                                    r,
                                    'approved',
                                    storeTabSnap.revision,
                                    storeTabSnap.stale
                                  )
                                }
                                data-testid={`store-approve-${r.id}`}
                                className="bg-primary text-primary-foreground hover:bg-primary/90"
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
                                disabled={locked || storeTabSnap.stale}
                                onClick={() =>
                                  void handleModerate(
                                    'reviews',
                                    r,
                                    'spam',
                                    storeTabSnap.revision,
                                    storeTabSnap.stale
                                  )
                                }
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
                                disabled={locked || storeTabSnap.stale}
                                onClick={() => {
                                  if (storeTabSnap.stale) return
                                  setDeleteTarget({
                                    section: 'reviews',
                                    review: r,
                                    snapshotRevision: storeTabSnap.revision,
                                  })
                                }}
                                data-testid={`store-delete-${r.id}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                {t('删除', 'Delete')}
                              </Button>
                            )}
                          </div>
                        )}
                      </div>

                      {canWriteStore && isEditingStore && (
                        <form
                          key={`${r.id}-${storeTabSnap.revision}`}
                          className="space-y-2.5 rounded-lg border border-border bg-muted/60 p-3.5"
                          onSubmit={event => {
                            event.preventDefault()
                            const data = new FormData(event.currentTarget)
                            void handleModerate('reviews', r, r.status, storeTabSnap.revision, storeTabSnap.stale, {
                              title: String(data.get('title') ?? '').trim(),
                              content: String(data.get('content') ?? '').trim(),
                              store_reply: String(data.get('store_reply') ?? '').trim(),
                            }).then(() => {
                              setEditingId(prev => (prev === lockKey ? null : prev))
                            })
                          }}
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center rounded bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground">
                              {OFFICIAL_SUPPORT_NAME}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {t('编辑评价内容或公开回复', 'Edit review or publish official reply')}
                            </span>
                          </div>
                          <Input
                            name="title"
                            defaultValue={r.title}
                            maxLength={200}
                            placeholder={t('评价标题（选填）', 'Review title (optional)')}
                            className="bg-background"
                            aria-label={t('标题', 'Title')}
                          />
                          <Textarea
                            name="content"
                            defaultValue={r.content}
                            required
                            rows={3}
                            maxLength={5000}
                            className="bg-background"
                            aria-label={t('评价正文', 'Review')}
                          />
                          <Textarea
                            name="store_reply"
                            defaultValue={r.store_reply}
                            rows={2}
                            maxLength={5000}
                            className="bg-background"
                            aria-label={t('官方回复', 'Official reply')}
                            placeholder={t(
                              `以 ${OFFICIAL_SUPPORT_NAME} 名义公开回复...`,
                              `Reply publicly as ${OFFICIAL_SUPPORT_NAME}...`
                            )}
                          />
                          <div className="flex items-center justify-end gap-2">
                            <Button type="button" size="sm" variant="outline" onClick={() => setEditingId(null)}>
                              {t('取消', 'Cancel')}
                            </Button>
                            <Button
                              type="submit"
                              size="sm"
                              disabled={locked || storeTabSnap.stale}
                              className="bg-primary text-primary-foreground hover:bg-primary/90"
                            >
                              {t('保存评价与回复', 'Save review and reply')}
                            </Button>
                          </div>
                        </form>
                      )}
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          )}

          {/* Store Pagination */}
          {storeTabSnap.status === 'loaded' && (
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span className="tabular-nums">
                {t(`共 ${storeTabSnap.count ?? 0} 条店铺评价`, `${storeTabSnap.count ?? 0} store reviews`)}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={storeOffset === 0}
                  onClick={() => setStoreOffset(Math.max(0, storeOffset - PAGE_SIZE))}
                >
                  {t('上一页', 'Previous')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={storeOffset + PAGE_SIZE >= (storeTabSnap.count ?? 0)}
                  onClick={() => setStoreOffset(storeOffset + PAGE_SIZE)}
                >
                  {t('下一页', 'Next')}
                </Button>
              </div>
            </div>
          )}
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
                  disabled={prodTabSnap.status === 'loading'}
                  onClick={() => void loadProductReviews()}
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${prodTabSnap.status === 'loading' ? 'animate-spin' : ''}`}
                  />
                  {t('刷新', 'Refresh')}
                </Button>
              </form>
            </CardContent>
          </Card>

          {prodTabSnap.status === 'error' ? (
            <Alert variant="destructive" data-testid="product-qa-error">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="flex items-center justify-between gap-2">
                <span>{prodTabSnap.error}</span>
                <Button size="sm" variant="outline" onClick={() => void loadProductReviews()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  {t('重试', 'Retry')}
                </Button>
              </AlertDescription>
            </Alert>
          ) : prodTabSnap.status === 'loading' && productThreads.length === 0 ? (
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
              {productThreads.map(({ root, replies, missingParentId }) => {
                const rootLockKey = `product-reviews:${root.id}`
                const rootLocked = mutatingKeys.has(rootLockKey) || prodTabSnap.stale
                const isReplying = replyOpenId === root.id
                const submittingReply = submittingReplyIds.has(root.id)
                const rootTrustedOfficial = isTrustedOfficialDiscussionAuthor(root)

                return (
                  <Card
                    key={root.id}
                    data-testid={`product-thread-${root.id}`}
                    className="border-border bg-card shadow-none"
                  >
                    <CardContent className="p-4 space-y-3.5">
                      {/* Product context card at top so staff immediately recognize the exact item */}
                      {root.product_id && (
                        <ProductContextStrip
                          review={root}
                          storefrontOrigin={storefrontOrigin}
                          t={t}
                        />
                      )}

                      {/* P2-2: Explicit parent reference banner when cross-page reply's parent is not on this page */}
                      {missingParentId && (
                        <div
                          className="flex items-center gap-1.5 rounded-md border border-dashed border-border bg-muted/60 px-2.5 py-1.5 text-[11px] text-muted-foreground"
                          data-testid={`cross-page-parent-ref-${root.id}`}
                        >
                          <CornerDownRight className="h-3 w-3 shrink-0" />
                          <span>
                            {t(
                              `回复评论 #${missingParentId}（父评论不在当前页）`,
                              `Reply to comment #${missingParentId} (parent on another page)`
                            )}
                          </span>
                        </div>
                      )}

                      {/* Root Comment / Question */}
                      <div className="flex flex-col gap-3 md:flex-row md:items-start md:justify-between">
                        <div className="min-w-0 flex-1 space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant={statusBadgeVariant(root.status)}>
                              {translateReviewStatus(root.status, locale)}
                            </Badge>
                            {rootTrustedOfficial && (
                              <Badge
                                variant="default"
                                className="text-[10px] px-1.5 py-0"
                                data-testid={`official-badge-${root.id}`}
                              >
                                {t('官方认证', 'Official')}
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
                          <p className="text-sm text-foreground/90 whitespace-pre-wrap break-words leading-relaxed">
                            {root.content}
                          </p>
                          <MediaAttachments media={root.media} />
                          {renderProductCommentEditor(root, rootLocked)}
                        </div>

                        {canWriteProduct && (
                          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              onClick={() => setReplyOpenId(isReplying ? null : root.id)}
                              data-testid={`open-reply-btn-${root.id}`}
                              className={
                                isReplying
                                  ? 'bg-secondary text-secondary-foreground hover:bg-secondary/80'
                                  : 'bg-primary text-primary-foreground hover:bg-primary/90'
                              }
                            >
                              <MessageSquare className="h-3.5 w-3.5" />
                              {t('店铺回复', 'Store Reply')}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant={editingId === rootLockKey ? 'secondary' : 'outline'}
                              disabled={rootLocked}
                              onClick={() =>
                                setEditingId(editingId === rootLockKey ? null : rootLockKey)
                              }
                              data-testid={`qa-edit-${root.id}`}
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              {t('编辑', 'Edit')}
                            </Button>
                            {root.status !== 'approved' && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={rootLocked}
                                onClick={() =>
                                  void handleModerate(
                                    'product-reviews',
                                    root,
                                    'approved',
                                    prodTabSnap.revision,
                                    prodTabSnap.stale
                                  )
                                }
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
                                onClick={() =>
                                  void handleModerate(
                                    'product-reviews',
                                    root,
                                    'spam',
                                    prodTabSnap.revision,
                                    prodTabSnap.stale
                                  )
                                }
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
                                  setDeleteTarget({
                                    section: 'product-reviews',
                                    review: root,
                                    snapshotRevision: prodTabSnap.revision,
                                  })
                                }
                                data-testid={`qa-delete-${root.id}`}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                                {t('删除', 'Delete')}
                              </Button>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Nested Replies (P1-8 strict official badge + P2-2 reply Hide action) */}
                      {replies.length > 0 && (
                        <div className="ml-4 border-l-2 border-border pl-4 space-y-2.5">
                          {replies.map(reply => {
                            const repLockKey = `product-reviews:${reply.id}`
                            const repLocked = mutatingKeys.has(repLockKey) || prodTabSnap.stale
                            const trustedOfficial = isTrustedOfficialDiscussionAuthor(reply)
                            return (
                              <div
                                key={reply.id}
                                data-testid={`product-reply-${reply.id}`}
                                className={
                                  trustedOfficial
                                    ? 'rounded-lg border border-border bg-muted/60 p-3 space-y-1.5'
                                    : 'rounded-lg border border-border bg-background p-3 space-y-1.5'
                                }
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <CornerDownRight className="h-3.5 w-3.5 text-muted-foreground" />
                                    <span className="text-xs font-semibold text-foreground">
                                      {reply.reviewer_name}
                                    </span>
                                    {trustedOfficial && (
                                      <Badge
                                        variant="default"
                                        className="text-[10px] px-1.5 py-0"
                                        data-testid={`official-badge-${reply.id}`}
                                      >
                                        {t('官方认证', 'Official')}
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

                                  {canWriteProduct && (
                                    <div className="flex items-center gap-1">
                                      <Button
                                        type="button"
                                        size="sm"
                                        variant={editingId === repLockKey ? 'secondary' : 'ghost'}
                                        className="h-7 px-2 text-xs"
                                        disabled={repLocked}
                                        onClick={() =>
                                          setEditingId(editingId === repLockKey ? null : repLockKey)
                                        }
                                        data-testid={`qa-reply-edit-${reply.id}`}
                                      >
                                        {t('编辑', 'Edit')}
                                      </Button>
                                      {reply.status !== 'approved' && (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                          className="h-7 px-2 text-xs"
                                          disabled={repLocked}
                                          onClick={() =>
                                            void handleModerate(
                                              'product-reviews',
                                              reply,
                                              'approved',
                                              prodTabSnap.revision,
                                              prodTabSnap.stale
                                            )
                                          }
                                        >
                                          {t('通过', 'Approve')}
                                        </Button>
                                      )}
                                      {reply.status !== 'spam' && (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="outline"
                                          className="h-7 px-2 text-xs"
                                          disabled={repLocked}
                                          data-testid={`qa-reply-hide-${reply.id}`}
                                          onClick={() =>
                                            void handleModerate(
                                              'product-reviews',
                                              reply,
                                              'spam',
                                              prodTabSnap.revision,
                                              prodTabSnap.stale
                                            )
                                          }
                                        >
                                          {t('隐藏', 'Hide')}
                                        </Button>
                                      )}
                                      {reply.status !== 'trash' && (
                                        <Button
                                          type="button"
                                          size="sm"
                                          variant="ghost"
                                          className="h-7 px-2 text-xs text-red-600 hover:text-red-700 dark:text-red-400 dark:hover:text-red-300"
                                          disabled={repLocked}
                                          onClick={() =>
                                            setDeleteTarget({
                                              section: 'product-reviews',
                                              review: reply,
                                              snapshotRevision: prodTabSnap.revision,
                                            })
                                          }
                                        >
                                          {t('删除', 'Delete')}
                                        </Button>
                                      )}
                                    </div>
                                  )}
                                </div>
                                <p className="text-xs text-foreground/85 whitespace-pre-wrap break-words leading-relaxed pl-5">
                                  {reply.content}
                                </p>
                                {renderProductCommentEditor(reply, repLocked)}
                              </div>
                            )
                          })}
                        </div>
                      )}

                      {/* Store Quick Reply Form */}
                      {isReplying && canWriteProduct && (
                        <div
                          className="rounded-lg border border-border bg-muted/60 p-4 space-y-3"
                          data-testid={`concierge-reply-form-${root.id}`}
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center rounded bg-primary px-2 py-0.5 text-[11px] font-medium text-primary-foreground">
                              {OFFICIAL_SUPPORT_NAME}
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {t('立即公开回复', 'Publishes reply immediately')}
                            </span>
                          </div>
                          <Textarea
                            rows={3}
                            value={replyDrafts[root.id] ?? ''}
                            onChange={e =>
                              setReplyDrafts(prev => ({ ...prev, [root.id]: e.target.value }))
                            }
                            className="bg-background"
                            placeholder={t(
                              `以 ${OFFICIAL_SUPPORT_NAME} 名义输入回复（如材质、刻字定制、工期说明）...`,
                              `Reply as ${OFFICIAL_SUPPORT_NAME} (e.g. metal options, custom lettering, lead time)...`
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
                              onClick={() => void handleStoreReply(root, prodTabSnap.revision)}
                              data-testid={`concierge-reply-submit-${root.id}`}
                              className="bg-primary text-primary-foreground hover:bg-primary/90"
                            >
                              {submittingReply ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Send className="h-3.5 w-3.5" />
                              )}
                              {t('发送回复', 'Send Reply')}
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
          {prodTabSnap.status === 'loaded' && (
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span className="tabular-nums">
                {t(`共 ${prodTabSnap.count ?? 0} 条商品问答/评论`, `${prodTabSnap.count ?? 0} product comments`)}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={prodOffset === 0}
                  onClick={() => setProdOffset(Math.max(0, prodOffset - PAGE_SIZE))}
                >
                  {t('上一页', 'Previous')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={prodOffset + PAGE_SIZE >= (prodTabSnap.count ?? 0)}
                  onClick={() => setProdOffset(prodOffset + PAGE_SIZE)}
                >
                  {t('下一页', 'Next')}
                </Button>
              </div>
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* Delete Confirmation Dialog */}
      <Dialog open={Boolean(deleteTarget)} onOpenChange={open => !open && setDeleteTarget(null)}>
        <DialogContent data-testid="review-delete-confirm-dialog">
          <DialogHeader>
            <DialogTitle>{t('确认删除该条记录？', 'Confirm Deletion?')}</DialogTitle>
            <DialogDescription>
              {t(
                '移入回收站并从前台隐藏。',
                'Moves this entry to trash and hides it from the storefront.'
              )}
            </DialogDescription>
          </DialogHeader>
          {deleteTarget && (
            <div className="rounded-md border border-border bg-muted/50 p-3 text-xs space-y-1">
              <div className="font-semibold text-foreground">{deleteTarget.review.reviewer_name}</div>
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

      {/* Moderation Policy Settings Dialog (P1-7 409 conflict draft preservation + P2-4 raw multiline text) */}
      <Dialog
        open={settingsDialogOpen}
        onOpenChange={open => {
          if (!open) closeSettingsDialog()
          else setSettingsDialogOpen(true)
        }}
      >
        <DialogContent data-testid="review-settings-dialog">
          <DialogHeader>
            <DialogTitle>
              {settingsSection === 'reviews'
                ? t('店铺星级评价审核策略', 'Store Reviews Moderation Policy')
                : t('商品问答与评论审核策略', 'Product Q&A Moderation Policy')}
            </DialogTitle>
          </DialogHeader>

          {settingsConflictError && (
            <Alert variant="warning" data-testid="review-settings-conflict-alert">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="space-y-2">
                <p>{settingsConflictError}</p>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={reloadingSettings}
                    onClick={() => void handleReloadLatestSettings(true)}
                    data-testid="reload-review-settings-keep-draft-btn"
                  >
                    <RefreshCw className={`h-3 w-3 ${reloadingSettings ? 'animate-spin' : ''}`} />
                    {t('同步最新版本（保留草稿）', 'Sync Version (Keep Draft)')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={reloadingSettings}
                    onClick={() => void handleReloadLatestSettings(false)}
                    data-testid="reload-review-settings-btn"
                  >
                    {t('重新加载最新策略', 'Reload Latest Policy')}
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          )}

          {settingsFieldConflictDiff && (
            <Alert variant="warning" data-testid="review-settings-field-diff-alert">
              <AlertTriangle className="h-4 w-4" />
              <AlertDescription className="space-y-2 text-xs">
                {settingsFieldConflictDiff.requireApprovalConflict && (
                  <div className="space-y-0.5">
                    <div className="font-medium">
                      {t('「先审后发」开关存在双端修改：', '"Require Approval" changed on both sides:')}
                    </div>
                    <div>
                      {t(
                        `服务端最新：${settingsFieldConflictDiff.requireApprovalConflict.server ? '开启' : '关闭'} · 本地草稿：${settingsFieldConflictDiff.requireApprovalConflict.draft ? '开启' : '关闭'}`,
                        `Server latest: ${settingsFieldConflictDiff.requireApprovalConflict.server ? 'ON' : 'OFF'} · Local draft: ${settingsFieldConflictDiff.requireApprovalConflict.draft ? 'ON' : 'OFF'}`
                      )}
                    </div>
                  </div>
                )}
                {settingsFieldConflictDiff.blockedWordsConflict && (
                  <div className="space-y-1.5">
                    <div className="font-medium">
                      {t(
                        '「屏蔽词列表」存在双端修改（按行对比，请核对后保存或重新加载）：',
                        '"Blocked Words" changed on both sides (line-by-line comparison):'
                      )}
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <div className="rounded border border-amber-300 dark:border-amber-800 bg-card p-2">
                        <div className="mb-1 text-[11px] font-medium text-muted-foreground">
                          {t(
                            `服务端最新（${settingsFieldConflictDiff.blockedWordsConflict.server.length} 项）`,
                            `Server latest (${settingsFieldConflictDiff.blockedWordsConflict.server.length})`
                          )}
                        </div>
                        <pre className="font-mono text-[11px] whitespace-pre-wrap break-all leading-relaxed">
                          {settingsFieldConflictDiff.blockedWordsConflict.server.length > 0
                            ? settingsFieldConflictDiff.blockedWordsConflict.server.join('\n')
                            : t('（空）', '(empty)')}
                        </pre>
                      </div>
                      <div className="rounded border border-amber-300 dark:border-amber-800 bg-card p-2">
                        <div className="mb-1 text-[11px] font-medium text-muted-foreground">
                          {t(
                            `本地草稿（${settingsFieldConflictDiff.blockedWordsConflict.draft.length} 项）`,
                            `Local draft (${settingsFieldConflictDiff.blockedWordsConflict.draft.length})`
                          )}
                        </div>
                        <pre className="font-mono text-[11px] whitespace-pre-wrap break-all leading-relaxed">
                          {settingsFieldConflictDiff.blockedWordsConflict.draft.length > 0
                            ? settingsFieldConflictDiff.blockedWordsConflict.draft.join('\n')
                            : t('（空）', '(empty)')}
                        </pre>
                      </div>
                    </div>
                  </div>
                )}
              </AlertDescription>
            </Alert>
          )}

          {!canWritePolicy && (
            <Alert variant="warning">
              <Lock className="h-4 w-4" />
              <AlertDescription>
                {t('修改需相应的评价管理权限。', 'Review management access required.')}
              </AlertDescription>
            </Alert>
          )}

          <div className="space-y-4">
            <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-muted/50 px-3.5 py-3">
              <Label htmlFor="settings-require-approval" className="cursor-pointer">
                {t('开启先审后发', 'Require Approval Before Publishing')}
              </Label>
              <Switch
                id="settings-require-approval"
                data-testid="settings-require-approval-switch"
                disabled={!canWritePolicy || savingSettings}
                checked={settingsRequireApproval}
                onCheckedChange={val => {
                  setSettingsRequireApproval(val)
                  setRequireApprovalDirty(true)
                }}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="settings-blocked-words">
                {t('屏蔽词列表（每行一个）', 'Blocked Words (one per line)')}
              </Label>
              <Textarea
                id="settings-blocked-words"
                data-testid="settings-blocked-words-input"
                rows={5}
                className="font-mono text-xs"
                disabled={!canWritePolicy || savingSettings}
                value={blockedWordsText}
                onChange={e => {
                  setBlockedWordsText(e.target.value)
                  setBlockedWordsDirty(true)
                }}
              />
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeSettingsDialog}>
              {t('关闭', 'Close')}
            </Button>
            {canWritePolicy && (
              <Button
                type="button"
                disabled={savingSettings}
                onClick={() => void handleSaveSettings()}
                data-testid="save-review-settings-btn"
              >
                {savingSettings && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('保存策略', 'Save Policy')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
