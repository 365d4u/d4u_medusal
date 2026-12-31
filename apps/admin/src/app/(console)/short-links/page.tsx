'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Link2,
  MousePointerClick,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
} from 'lucide-react'
import type {
  AdminShortLink,
  AdminShortLinkCreateResponse,
  ShortLinkNamespace,
  ShortLinkStatus,
} from '@d4u/contracts'
import { adminApi, AdminApiError } from '@/lib/api-client'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import {
  buildGeneralShortLinkPayload,
  formatShortLinkErrorMessage,
  SHORT_LINK_CATEGORY_FILTERS,
  SHORT_LINK_MAX_TTL_DAYS,
  SHORT_LINK_MIN_TTL_DAYS,
  SHORT_LINK_PUBLIC_HOST,
  SHORT_LINK_STATUS_FILTERS,
  SHORT_LINK_TTL_PRESETS,
  translateShortLinkCategory,
  translateShortLinkStatus,
  shortLinkDisplayText,
  truncateTargetUrl,
  type ShortLinkTtlPreset,
} from '@/lib/short-links-helpers'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { Skeleton } from '@/components/ui/skeleton'

const PAGE_SIZE = 20

function formatShanghaiDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return iso
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Shanghai',
  }).format(new Date(ts))
}

function isSafeHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export default function ShortLinksPage() {
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()

  // Filters & Pagination
  const [searchInput, setSearchInput] = React.useState('')
  const [appliedQuery, setAppliedQuery] = React.useState('')
  const [categoryFilter, setCategoryFilter] = React.useState<'all' | ShortLinkNamespace>('all')
  const [statusFilter, setStatusFilter] = React.useState<'all' | ShortLinkStatus>('all')
  const [offset, setOffset] = React.useState(0)

  // List state
  const [links, setLinks] = React.useState<AdminShortLink[]>([])
  const [totalCount, setTotalCount] = React.useState(0)
  const [loading, setLoading] = React.useState(true)
  const [error, setError] = React.useState<string | null>(null)
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null)
  const [revokingId, setRevokingId] = React.useState<string | null>(null)

  // Create Drawer state
  const [createOpen, setCreateOpen] = React.useState(false)
  const [targetUrl, setTargetUrl] = React.useState('')
  const [title, setTitle] = React.useState('')
  const [customCode, setCustomCode] = React.useState('')
  const [ttlPreset, setTtlPreset] = React.useState<ShortLinkTtlPreset>('permanent')
  const [customTtlDays, setCustomTtlDays] = React.useState('90')
  const [creating, setCreating] = React.useState(false)
  const [createError, setCreateError] = React.useState<string | null>(null)
  const [createdResult, setCreatedResult] = React.useState<AdminShortLinkCreateResponse | null>(null)

  const loadLinks = React.useCallback(
    async (
      params: {
        q: string
        category: 'all' | ShortLinkNamespace
        status: 'all' | ShortLinkStatus
        nextOffset: number
      },
      signal?: AbortSignal
    ) => {
      if (!permissions.canAccessShortLinks) return
      setLoading(true)
      setError(null)
      try {
        const res = await adminApi.listShortLinks(
          {
            q: params.q || undefined,
            namespace: !permissions.canManageShortLinks ? 'p' : params.category === 'all' ? undefined : params.category,
            status: params.status === 'all' ? undefined : params.status,
            limit: PAGE_SIZE,
            offset: params.nextOffset,
          },
          signal
        )
        if (!signal?.aborted) {
          setLinks(res.links || [])
          setTotalCount(typeof res.count === 'number' ? res.count : 0)
        }
      } catch (err) {
        if (!signal?.aborted) {
          const code = err instanceof AdminApiError ? err.code : undefined
          setError(
            formatShortLinkErrorMessage(
              code,
              err instanceof Error ? err.message : t('加载短链列表失败', 'Failed to load short links.'),
              locale
            )
          )
        }
      } finally {
        if (!signal?.aborted) setLoading(false)
      }
    },
    [permissions.canAccessShortLinks, permissions.canManageShortLinks, locale, t]
  )

  React.useEffect(() => {
    if (!permissions.canAccessShortLinks) return
    const controller = new AbortController()
    void loadLinks(
      {
        q: appliedQuery,
        category: categoryFilter,
        status: statusFilter,
        nextOffset: offset,
      },
      controller.signal
    )
    return () => controller.abort()
  }, [appliedQuery, categoryFilter, statusFilter, offset, loadLinks, permissions.canAccessShortLinks])

  const copyText = React.useCallback(
    async (text: string, key: string, successMsg: string) => {
      try {
        await navigator.clipboard.writeText(text)
        setCopiedKey(key)
        toast.success(successMsg)
        window.setTimeout(() => {
          setCopiedKey((prev) => (prev === key ? null : prev))
        }, 2000)
      } catch {
        toast.error(t('复制失败，请手动选中复制', 'Failed to copy. Please copy manually.'))
      }
    },
    [t]
  )

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    setOffset(0)
    setAppliedQuery(searchInput.trim())
  }

  const resetCreateForm = () => {
    setTargetUrl('')
    setTitle('')
    setCustomCode('')
    setTtlPreset('permanent')
    setCustomTtlDays('90')
    setCreateError(null)
    setCreatedResult(null)
  }

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (creating || !permissions.canManageShortLinks) return
    setCreateError(null)

    const built = buildGeneralShortLinkPayload({
      targetUrl,
      title,
      customCode,
      ttlPreset,
      customTtlDays,
    })

    if (!built.ok) {
      setCreateError(t(built.errorZh, built.errorEn))
      return
    }

    setCreating(true)
    try {
      const res = await adminApi.createShortLink(built.payload)
      setCreatedResult(res)
      toast.success(t('短链已创建', 'Short link created.'))
      setOffset(0)
      void loadLinks({
        q: appliedQuery,
        category: categoryFilter,
        status: statusFilter,
        nextOffset: 0,
      })
    } catch (err) {
      const code = err instanceof AdminApiError ? err.code : undefined
      setCreateError(
        formatShortLinkErrorMessage(
          code,
          err instanceof Error ? err.message : t('创建短链失败', 'Failed to create short link.'),
          locale
        )
      )
    } finally {
      setCreating(false)
    }
  }

  const handleRevoke = async (link: AdminShortLink) => {
    if (revokingId || !permissions.canManageShortLinks) return
    setRevokingId(link.id)
    try {
      await adminApi.revokeShortLink(link.namespace, link.code)
      toast.success(t('短链已停用', 'Short link revoked.'))
      void loadLinks({
        q: appliedQuery,
        category: categoryFilter,
        status: statusFilter,
        nextOffset: offset,
      })
    } catch (err) {
      const code = err instanceof AdminApiError ? err.code : undefined
      toast.error(
        formatShortLinkErrorMessage(
          code,
          err instanceof Error ? err.message : t('停用短链失败，请重试', 'Failed to revoke short link.'),
          locale
        )
      )
    } finally {
      setRevokingId(null)
    }
  }

  if (!permissions.canAccessShortLinks) {
    return (
      <div className="mx-auto max-w-xl py-10" data-testid="short-links-forbidden">
        <Card className="border-border bg-card">
          <CardContent className="p-6 space-y-2">
            <div className="flex items-center gap-2 text-base font-semibold text-foreground">
              <ShieldAlert className="h-5 w-5 text-amber-600 dark:text-amber-400" />
              {t('无权访问短链管理', 'Access Restricted')}
            </div>
            <p className="text-sm text-muted-foreground">
              {t(
                '请联系超级管理员开通短链管理或订单推进权限。',
                'Your account requires Short Links or Order Progress access.'
              )}
            </p>
          </CardContent>
        </Card>
      </div>
    )
  }

  const currentPage = Math.floor(offset / PAGE_SIZE) + 1
  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))

  return (
    <div className="mx-auto max-w-6xl space-y-5" data-testid="short-links-page">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#0B0B0B] dark:text-foreground">
            {t('短链管理', 'Short Links')}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {!permissions.canManageShortLinks ? t('查看订单推进短链及访问情况。', 'View order progress links and clicks.') : t(
              '统一查看与管理收款链接、订单推进短链及通用推广短链，实时掌握点击访问情况。',
              'Manage payment, order progress, and promotional short links with real-time click metrics.'
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-9 border-border bg-background"
            disabled={loading}
            onClick={() =>
              void loadLinks({
                q: appliedQuery,
                category: categoryFilter,
                status: statusFilter,
                nextOffset: offset,
              })
            }
            data-testid="short-links-refresh-btn"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            {t('刷新', 'Refresh')}
          </Button>
          {permissions.canManageShortLinks ? (
            <Button
              type="button"
              size="sm"
              className="h-9 bg-primary text-primary-foreground hover:bg-primary/90 px-4"
              onClick={() => {
                resetCreateForm()
                setCreateOpen(true)
              }}
              data-testid="short-links-new-btn"
            >
              <Plus className="h-4 w-4" />
              {t('新建短链', 'New Short Link')}
            </Button>
          ) : null}
        </div>
      </div>

      {/* Filter Bar */}
      <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-border dark:bg-card">
        <CardContent className="p-4 space-y-3.5">
          <form
            onSubmit={handleSearchSubmit}
            className="flex flex-col gap-2.5 sm:flex-row sm:items-center"
          >
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={t(
                  '按短码 / 备注名称 / 目标链接 / 关联单号搜索...',
                  'Search by code, title, target URL, or reference...'
                )}
                className="h-9 border-[#E5E2DC] bg-[#FFFFFF] pl-9 text-sm dark:border-border dark:bg-background"
                data-testid="short-links-search-input"
              />
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="submit"
                size="sm"
                className="h-9 bg-primary text-primary-foreground hover:bg-primary/90"
                data-testid="short-links-search-btn"
              >
                <Search className="h-3.5 w-3.5" />
                {t('搜索', 'Search')}
              </Button>
              {appliedQuery ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-9"
                  onClick={() => {
                    setSearchInput('')
                    setAppliedQuery('')
                    setOffset(0)
                  }}
                >
                  {t('重置', 'Reset')}
                </Button>
              ) : null}
            </div>
          </form>

          <div className="flex flex-col gap-3 border-t border-[#E5E2DC] pt-3 sm:flex-row sm:items-center sm:justify-between dark:border-border">
            {/* Category Filter */}
            {permissions.canManageShortLinks && <div className="flex flex-wrap items-center gap-1.5" data-testid="short-links-category-filters">
              {SHORT_LINK_CATEGORY_FILTERS.map((item) => {
                const active = categoryFilter === item.value
                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => {
                      setCategoryFilter(item.value)
                      setOffset(0)
                    }}
                    data-testid={`short-links-category-${item.value}`}
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-background text-muted-foreground hover:border-foreground/40 hover:text-foreground'
                    }`}
                  >
                    {t(item.labelZh, item.labelEn)}
                  </button>
                )
              })}
            </div>}

            {/* Status Filter */}
            <div className="flex flex-wrap items-center gap-1.5" data-testid="short-links-status-filters">
              {SHORT_LINK_STATUS_FILTERS.map((item) => {
                const active = statusFilter === item.value
                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => {
                      setStatusFilter(item.value)
                      setOffset(0)
                    }}
                    data-testid={`short-links-status-${item.value}`}
                    className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors cursor-pointer ${
                      active
                        ? 'border-primary bg-muted text-foreground font-semibold'
                        : 'border-transparent bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground'
                    }`}
                  >
                    {t(item.labelZh, item.labelEn)}
                  </button>
                )
              })}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Error State */}
      {error ? (
        <Alert variant="destructive" data-testid="short-links-error">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{t('加载失败', 'Load Failed')}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      {/* Links List */}
      <Card className="border-[#E5E2DC] bg-[#FFFFFF] dark:border-border dark:bg-card overflow-hidden">
        <div className="flex items-center justify-between border-b border-[#E5E2DC] bg-[#F7F6F3] px-4 py-2.5 text-xs text-muted-foreground dark:border-border dark:bg-muted/30">
          <span className="tabular-nums">
            {t(`共 ${totalCount} 条短链`, `${totalCount} short links`)}
          </span>
          {!permissions.canManageShortLinks ? (
            <span>{t('当前为只读查看权限', 'Read-only access')}</span>
          ) : null}
        </div>

        {loading && links.length === 0 ? (
          <div className="space-y-3 p-4" data-testid="short-links-loading">
            <Skeleton className="h-20 w-full rounded-xl" />
            <Skeleton className="h-20 w-full rounded-xl" />
            <Skeleton className="h-20 w-full rounded-xl" />
          </div>
        ) : links.length === 0 ? (
          <div
            data-testid="short-links-empty"
            className="px-6 py-14 text-center space-y-2"
          >
            <Link2 className="mx-auto h-7 w-7 text-muted-foreground/60" />
            <p className="text-sm font-medium text-[#0B0B0B] dark:text-foreground">
              {t('暂无符合条件的短链', 'No matching short links')}
            </p>
            <p className="text-xs text-muted-foreground">
              {t(
                '可调整筛选条件，或点击右上角「新建短链」创建新的推广或跳转短链。',
                'Adjust filters or click "New Short Link" to create one.'
              )}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#E5E2DC] dark:divide-border">
            {links.map((link) => {
              const title = shortLinkDisplayText(link.title)
              const entityRef = shortLinkDisplayText(link.entity_ref)
              const catInfo = translateShortLinkCategory(link.namespace)
              const statusInfo = translateShortLinkStatus(link.status)
              const isRevoking = revokingId === link.id
              const canRevoke =
                permissions.canManageShortLinks && link.status === 'active'
              const safeTarget = isSafeHttpsUrl(link.target_url)

              return (
                <div
                  key={link.id}
                  data-testid={`short-link-row-${link.code}`}
                  className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between hover:bg-muted/40 transition-colors"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    {/* Line 1: Short URL + Copy + Category + Status */}
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        data-testid={`short-link-url-${link.code}`}
                        className="font-mono text-sm font-semibold text-[#0B0B0B] dark:text-foreground break-all"
                      >
                        {link.short_url}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void copyText(
                            link.short_url,
                            `copy-${link.id}`,
                            t('短链已复制', 'Short link copied')
                          )
                        }
                        data-testid={`short-link-copy-${link.code}`}
                        className="inline-flex items-center gap-1 rounded-md border border-[#E5E2DC] bg-[#FFFFFF] px-2 py-0.5 text-[11px] font-medium text-[#0B0B0B] hover:border-[#0B0B0B] transition-colors cursor-pointer dark:border-border dark:bg-background dark:text-foreground"
                      >
                        {copiedKey === `copy-${link.id}` ? (
                          <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                        {copiedKey === `copy-${link.id}` ? t('已复制', 'Copied') : t('复制', 'Copy')}
                      </button>
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${catInfo.className}`}
                      >
                        {t(catInfo.zh, catInfo.en)}
                      </span>
                      <Badge variant={statusInfo.variant} className="text-[11px]">
                        {t(statusInfo.zh, statusInfo.en)}
                      </Badge>
                    </div>

                    {/* Line 2: Title + Entity Ref + Target URL */}
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs">
                      {title ? (
                        <span className="font-medium text-[#0B0B0B] dark:text-foreground">
                          {title}
                        </span>
                      ) : null}
                      {entityRef ? (
                        <span className="rounded bg-[#F7F6F3] px-1.5 py-0.5 font-mono text-[11px] text-[#595959] dark:bg-muted">
                          {entityRef}
                        </span>
                      ) : null}
                      <span
                        className="text-muted-foreground font-mono text-[11px] truncate max-w-md"
                        title={link.target_url}
                      >
                        → {truncateTargetUrl(link.target_url)}
                      </span>
                      {safeTarget ? (
                        <a
                          href={link.target_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center text-muted-foreground hover:text-foreground"
                          aria-label={t('打开目标链接', 'Open target link')}
                        >
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      ) : null}
                    </div>

                    {/* Line 3: Clicks + Timestamps */}
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground tabular-nums">
                      <span
                        className="inline-flex items-center gap-1 text-[#0B0B0B] dark:text-foreground font-medium"
                        data-testid={`short-link-clicks-${link.code}`}
                      >
                        <MousePointerClick className="h-3.5 w-3.5 text-muted-foreground" />
                        {t(`真人点击 ${link.click_count}`, `${link.click_count} clicks`)}
                        {link.bot_click_count > 0 ? (
                          <span
                            className="font-normal text-muted-foreground"
                            title={t('含聊天工具预览等自动抓取访问', 'Includes link preview prefetch hits')}
                          >
                            {t(`（含预抓取 ${link.bot_click_count}）`, `(+${link.bot_click_count} preview)`)}
                          </span>
                        ) : null}
                      </span>
                      <span>
                        {t('创建', 'Created')}: {formatShanghaiDateTime(link.created_at)}
                      </span>
                      <span>
                        {t('有效期至', 'Expires')}: {formatShanghaiDateTime(link.expires_at)}
                      </span>
                      {link.revoked_at ? (
                        <span className="text-red-600 dark:text-red-400">
                          {t('停用时间', 'Revoked')}: {formatShanghaiDateTime(link.revoked_at)}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {/* Right Actions */}
                  <div className="flex items-center gap-2 shrink-0">
                    {canRevoke ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={revokingId !== null}
                        className="h-8 border-red-200 text-red-700 hover:bg-red-50 hover:text-red-800 dark:border-red-800/70 dark:text-red-300 dark:hover:bg-red-950/60 dark:hover:text-red-200"
                        onClick={() => void handleRevoke(link)}
                        data-testid={`short-link-revoke-${link.code}`}
                      >
                        {isRevoking ? (
                          <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Ban className="h-3.5 w-3.5" />
                        )}
                        {isRevoking ? t('停用中...', 'Revoking...') : t('停用', 'Revoke')}
                      </Button>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        )}

        {/* Pagination */}
        {totalCount > PAGE_SIZE ? (
          <div className="flex items-center justify-between border-t border-[#E5E2DC] px-4 py-3 text-xs text-muted-foreground dark:border-border">
            <span className="tabular-nums">
              {t(`第 ${currentPage} / ${totalPages} 页`, `Page ${currentPage} of ${totalPages}`)}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 border-border"
                disabled={offset === 0 || loading}
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              >
                {t('上一页', 'Previous')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 border-border"
                disabled={offset + PAGE_SIZE >= totalCount || loading}
                onClick={() => setOffset(offset + PAGE_SIZE)}
              >
                {t('下一页', 'Next')}
              </Button>
            </div>
          </div>
        ) : null}
      </Card>

      {/* New Short Link Drawer */}
      <Sheet
        open={createOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && creating) return
          setCreateOpen(nextOpen)
        }}
      >
        <SheetContent
          side="right"
          className="w-full sm:max-w-md p-0 flex flex-col bg-[#FFFFFF] border-l border-[#E5E2DC] dark:bg-card dark:border-border"
          data-testid="create-short-link-sheet"
        >
          <SheetHeader className="px-6 py-4 border-b border-[#E5E2DC] dark:border-border">
            <SheetTitle className="text-base font-semibold text-[#0B0B0B] dark:text-foreground">
              {t('新建短链', 'New Short Link')}
            </SheetTitle>
            <SheetDescription className="text-xs text-muted-foreground">
              {t(
                '将站内页面或活动链接转为简洁易分享的短链，支持自定义英文短码。',
                'Create a clean short link with optional custom code and expiry.'
              )}
            </SheetDescription>
          </SheetHeader>

          <ScrollArea className="flex-1">
            <div className="p-6">
              {createdResult ? (
                <div
                  className="space-y-4 rounded-xl border border-emerald-300 bg-emerald-50 p-4 dark:border-emerald-800/70 dark:bg-emerald-950/50"
                  data-testid="created-short-link-result"
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-emerald-900 dark:text-emerald-200">
                    <CheckCircle2 className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
                    {t('短链已创建成功', 'Short Link Ready')}
                  </div>

                  <div className="rounded-lg border border-border bg-card p-3 space-y-1">
                    <div className="text-[11px] text-muted-foreground">
                      {t('短链地址', 'Short URL')}
                    </div>
                    <div
                      data-testid="created-short-link-url"
                      className="font-mono text-sm font-semibold text-foreground break-all select-all"
                    >
                      {createdResult.short_url}
                    </div>
                    <div className="pt-1 text-[11px] text-muted-foreground tabular-nums">
                      {t('有效期至', 'Expires')}: {formatShanghaiDateTime(createdResult.expires_at)}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      className="bg-primary text-primary-foreground hover:bg-primary/90"
                      onClick={() =>
                        void copyText(
                          createdResult.short_url,
                          'created-short-url',
                          t('短链已复制', 'Short link copied')
                        )
                      }
                      data-testid="created-short-link-copy-btn"
                    >
                      {copiedKey === 'created-short-url' ? (
                        <Check className="h-3.5 w-3.5" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {t('一键复制短链', 'Copy Short Link')}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="border-border bg-background"
                      onClick={resetCreateForm}
                      data-testid="created-short-link-another-btn"
                    >
                      {t('继续新建', 'Create Another')}
                    </Button>
                  </div>
                </div>
              ) : (
                <form id="create-short-link-form" onSubmit={handleCreateSubmit} className="space-y-4">
                  {/* 1. Target URL */}
                  <div className="space-y-1.5">
                    <Label htmlFor="short-link-target-url" className="text-xs font-medium">
                      {t('目标链接', 'Target URL')} <span className="text-red-600 dark:text-red-400">*</span>
                    </Label>
                    <Input
                      id="short-link-target-url"
                      type="url"
                      required
                      value={targetUrl}
                      onChange={(e) => {
                        setTargetUrl(e.target.value)
                        setCreateError(null)
                      }}
                      placeholder="https://www.365d4u.com/..."
                      className="border-[#E5E2DC] bg-[#FFFFFF] font-mono text-xs dark:border-border dark:bg-background"
                      data-testid="short-link-target-input"
                    />
                  </div>

                  {/* 2. Title */}
                  <div className="space-y-1.5">
                    <Label htmlFor="short-link-title" className="text-xs font-medium">
                      {t('备注名称（选填）', 'Title / Note (Optional)')}
                    </Label>
                    <Input
                      id="short-link-title"
                      type="text"
                      maxLength={512}
                      value={title}
                      onChange={(e) => {
                        setTitle(e.target.value)
                        setCreateError(null)
                      }}
                      placeholder={t('例如：春季新品推广页', 'e.g. Spring Collection Promo')}
                      className="border-[#E5E2DC] bg-[#FFFFFF] text-sm dark:border-border dark:bg-background"
                      data-testid="short-link-title-input"
                    />
                  </div>

                  {/* 3. Custom Code */}
                  <div className="space-y-1.5">
                    <Label htmlFor="short-link-code" className="text-xs font-medium">
                      {t('自定义英文短码（选填）', 'Custom Short Code (Optional)')}
                    </Label>
                    <Input
                      id="short-link-code"
                      type="text"
                      maxLength={32}
                      value={customCode}
                      onChange={(e) => {
                        setCustomCode(e.target.value)
                        setCreateError(null)
                      }}
                      placeholder={t('留空自动生成 8 位随机短码', 'Leave blank for auto 8-char code')}
                      className="border-[#E5E2DC] bg-[#FFFFFF] font-mono text-xs dark:border-border dark:bg-background"
                      data-testid="short-link-code-input"
                    />
                    <p className="text-[11px] text-muted-foreground font-mono">
                      {SHORT_LINK_PUBLIC_HOST}/g/{customCode.trim() || 'Ab12Cd34'}
                    </p>
                  </div>

                  {/* 4. Expiry Quick Presets */}
                  <div className="space-y-2">
                    <Label className="text-xs font-medium">{t('有效期', 'Expiry')}</Label>
                    <div className="grid grid-cols-4 gap-2" data-testid="short-link-ttl-presets">
                      {SHORT_LINK_TTL_PRESETS.map((preset) => {
                        const active = ttlPreset === preset.key
                        return (
                          <button
                            key={preset.key}
                            type="button"
                            onClick={() => {
                              setTtlPreset(preset.key)
                              setCreateError(null)
                            }}
                            data-testid={`short-link-ttl-${preset.key}`}
                            className={`rounded-lg border py-2 text-xs font-medium transition-colors cursor-pointer ${
                              active
                                ? 'border-primary bg-primary text-primary-foreground'
                                : 'border-border bg-background text-foreground hover:bg-muted'
                            }`}
                          >
                            {t(preset.labelZh, preset.labelEn)}
                          </button>
                        )
                      })}
                    </div>

                    {ttlPreset === 'permanent' ? (
                      <p className="text-[11px] text-muted-foreground">
                        {t('按系统最长有效期（365 天）生效', 'Active for the maximum 365 days.')}
                      </p>
                    ) : null}

                    {ttlPreset === 'custom' ? (
                      <div className="flex items-center gap-2 pt-1">
                        <Input
                          type="number"
                          min={SHORT_LINK_MIN_TTL_DAYS}
                          max={SHORT_LINK_MAX_TTL_DAYS}
                          value={customTtlDays}
                          onChange={(e) => {
                            setCustomTtlDays(e.target.value)
                            setCreateError(null)
                          }}
                          className="h-9 w-28 border-[#E5E2DC] bg-[#FFFFFF] tabular-nums dark:border-border dark:bg-background"
                          data-testid="short-link-custom-ttl-input"
                        />
                        <span className="text-xs text-muted-foreground">
                          {t('天（1–365）', 'days (1–365)')}
                        </span>
                      </div>
                    ) : null}
                  </div>

                  {createError ? (
                    <Alert variant="destructive" data-testid="short-link-create-error">
                      <AlertTriangle className="h-4 w-4" />
                      <AlertDescription className="text-xs">{createError}</AlertDescription>
                    </Alert>
                  ) : null}
                </form>
              )}
            </div>
          </ScrollArea>

          <SheetFooter className="border-t border-[#E5E2DC] px-6 py-3.5 dark:border-border">
            {createdResult ? (
              <Button
                type="button"
                variant="outline"
                className="w-full border-border"
                onClick={() => setCreateOpen(false)}
              >
                {t('完成', 'Done')}
              </Button>
            ) : (
              <div className="flex w-full items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="border-border"
                  disabled={creating}
                  onClick={() => setCreateOpen(false)}
                >
                  {t('取消', 'Cancel')}
                </Button>
                <Button
                  type="submit"
                  form="create-short-link-form"
                  disabled={creating}
                  className="bg-primary text-primary-foreground hover:bg-primary/90"
                  data-testid="short-link-submit-btn"
                >
                  {creating ? (
                    <>
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      {t('生成中...', 'Creating...')}
                    </>
                  ) : (
                    t('生成短链', 'Create Short Link')
                  )}
                </Button>
              </div>
            )}
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </div>
  )
}
