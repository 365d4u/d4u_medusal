'use client'

import * as React from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  ImageOff,
  Lock,
  PackageCheck,
  RefreshCw,
} from 'lucide-react'
import { useAdminI18n } from '@/lib/i18n'
import { formatDateTime } from '@/lib/format'
import { formatLocaleNumber, formatPhase3Error, phase3Api } from '@/lib/phase3-api'
import {
  CATALOG_FEED_PLATFORMS,
  CATALOG_FEED_PLATFORM_META,
  buildCustomIncludedFeedUrl,
  formatCatalogFeedCacheTtl,
  formatCatalogFeedCustomLabels,
  formatCatalogFeedHealthPercent,
  getCatalogFeedCapabilities,
  getExclusionReasonTone,
  getTopExclusionReasons,
  isSafeCatalogFeedHref,
  normalizeCatalogFeedQuery,
  platformSupportsCustomFeeds,
  translateCatalogFeedAvailability,
  translateCatalogFeedExclusionReason,
  translateCatalogFeedRevalidationStatus,
  type CatalogFeedAuditReport,
  type CatalogFeedPlatform,
  type CatalogFeedPlatformStatus,
  type CatalogFeedSampleResponse,
} from '@/lib/catalog-feeds'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

interface TrackingCatalogFeedsPanelProps {
  canManageTracking: boolean
  refreshTick: number
  onAuthError?: (err: unknown) => void
}

type LoadState = 'loading' | 'loaded' | 'error'

const SAMPLE_LIMIT_OPTIONS = [5, 10, 25] as const

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fall back to execCommand below
  }
  try {
    if (typeof document === 'undefined') return false
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.select()
    const copied = document.execCommand('copy')
    document.body.removeChild(textarea)
    return copied
  } catch {
    return false
  }
}

export function TrackingCatalogFeedsPanel({
  canManageTracking,
  refreshTick,
  onAuthError,
}: TrackingCatalogFeedsPanelProps) {
  const { locale, t } = useAdminI18n()
  const isEn = locale === 'en'
  const caps = getCatalogFeedCapabilities(canManageTracking)

  // Status cards state
  const [platforms, setPlatforms] = React.useState<CatalogFeedPlatformStatus[]>([])
  const [statusLoad, setStatusLoad] = React.useState<LoadState>('loading')
  const [statusErrorObj, setStatusErrorObj] = React.useState<unknown>(null)
  const [refreshingFeeds, setRefreshingFeeds] = React.useState(false)

  // Audit & sample controls
  const [selectedPlatform, setSelectedPlatform] = React.useState<CatalogFeedPlatform>('google')
  const [includeCustom, setIncludeCustom] = React.useState(false)
  const [sampleLimit, setSampleLimit] = React.useState<number>(10)
  const [reasonFilter, setReasonFilter] = React.useState<string>('all')

  // Audit & sample data
  const [auditReport, setAuditReport] = React.useState<CatalogFeedAuditReport | null>(null)
  const [sampleData, setSampleData] = React.useState<CatalogFeedSampleResponse | null>(null)
  const [detailLoad, setDetailLoad] = React.useState<LoadState>('loading')
  const [detailErrorObj, setDetailErrorObj] = React.useState<unknown>(null)

  // Copy feedback key (e.g. "google:default" or "meta:custom")
  const [copiedKey, setCopiedKey] = React.useState<string | null>(null)
  const copyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)

  const statusSeqRef = React.useRef(0)
  const detailSeqRef = React.useRef(0)
  const mountedRef = React.useRef(true)

  React.useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  const effectiveQuery = React.useMemo(
    () => normalizeCatalogFeedQuery(selectedPlatform, includeCustom),
    [selectedPlatform, includeCustom]
  )

  const loadStatus = React.useCallback(async () => {
    const seq = ++statusSeqRef.current
    setStatusLoad('loading')
    setStatusErrorObj(null)
    try {
      const res = await phase3Api.getCatalogFeedStatus()
      if (seq !== statusSeqRef.current || !mountedRef.current) return
      setPlatforms(Array.isArray(res.platforms) ? res.platforms : [])
      setStatusLoad('loaded')
    } catch (err) {
      if (seq !== statusSeqRef.current || !mountedRef.current) return
      onAuthError?.(err)
      setStatusErrorObj(err)
      setStatusLoad('error')
    }
  }, [onAuthError])

  const loadDetails = React.useCallback(async () => {
    const seq = ++detailSeqRef.current
    setDetailLoad('loading')
    setDetailErrorObj(null)
    try {
      const [auditRes, sampleRes] = await Promise.all([
        phase3Api.getCatalogFeedAudit({
          platform: effectiveQuery.platform,
          include_custom: effectiveQuery.includeCustom,
          limit: 100,
        }),
        phase3Api.getCatalogFeedSample({
          platform: effectiveQuery.platform,
          include_custom: effectiveQuery.includeCustom,
          limit: sampleLimit,
        }),
      ])
      if (seq !== detailSeqRef.current || !mountedRef.current) return
      setAuditReport(auditRes)
      setSampleData(sampleRes)
      setDetailLoad('loaded')
    } catch (err) {
      if (seq !== detailSeqRef.current || !mountedRef.current) return
      onAuthError?.(err)
      setDetailErrorObj(err)
      setDetailLoad('error')
    }
  }, [effectiveQuery.platform, effectiveQuery.includeCustom, sampleLimit, onAuthError])

  React.useEffect(() => {
    void loadStatus()
  }, [loadStatus, refreshTick])

  React.useEffect(() => {
    void loadDetails()
  }, [loadDetails, refreshTick])

  // Reset reason filter when switching platform or custom toggle
  React.useEffect(() => {
    setReasonFilter('all')
  }, [effectiveQuery.platform, effectiveQuery.includeCustom])

  const handleSelectPlatform = (platform: CatalogFeedPlatform) => {
    setSelectedPlatform(platform)
    if (!platformSupportsCustomFeeds(platform)) {
      setIncludeCustom(false)
    }
  }

  const handleCopyUrl = async (key: string, url: string) => {
    const ok = await copyTextToClipboard(url)
    if (!ok) {
      toast.error(t('复制失败，请手动选中链接复制', 'Could not copy link. Please copy it manually.'))
      return
    }
    setCopiedKey(key)
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => {
      if (mountedRef.current) setCopiedKey(null)
    }, 2000)
    toast.success(t('订阅链接已复制', 'Feed URL copied'))
  }

  const handleRefreshFeeds = async () => {
    if (!caps.canRefresh || refreshingFeeds) return
    setRefreshingFeeds(true)
    try {
      const res = await phase3Api.refreshCatalogFeeds()
      if (!mountedRef.current) return
      if (Array.isArray(res.platforms)) {
        setPlatforms(res.platforms)
        setStatusLoad('loaded')
      }
      toast.success(translateCatalogFeedRevalidationStatus(res.revalidation.status, locale))
      await loadDetails()
    } catch (err) {
      if (!mountedRef.current) return
      onAuthError?.(err)
      toast.error(formatPhase3Error(err, locale))
    } finally {
      if (mountedRef.current) setRefreshingFeeds(false)
    }
  }

  const platformStatusMap = React.useMemo(() => {
    const map = new Map<CatalogFeedPlatform, CatalogFeedPlatformStatus>()
    for (const item of platforms) {
      map.set(item.platform, item)
    }
    return map
  }, [platforms])

  const availableAuditReasons = React.useMemo(() => {
    if (!auditReport?.excluded?.length) return []
    const counts = new Map<string, number>()
    for (const item of auditReport.excluded) {
      counts.set(item.reason, (counts.get(item.reason) ?? 0) + 1)
    }
    return Array.from(counts.entries())
      .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
      .map(([reason, count]) => ({ reason, count }))
  }, [auditReport])

  const filteredExcluded = React.useMemo(() => {
    const rows = auditReport?.excluded ?? []
    if (reasonFilter === 'all') return rows
    return rows.filter(item => item.reason === reasonFilter)
  }, [auditReport, reasonFilter])

  const supportsCustom = platformSupportsCustomFeeds(selectedPlatform)

  return (
    <div className="space-y-6" data-testid="catalog-feeds-panel">
      {/* Header Bar */}
      <Card className="border-border bg-card shadow-none">
        <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-foreground">
                {t('三平台商品目录订阅', 'Catalog Feed Subscriptions')}
              </h2>
              {!caps.canRefresh && (
                <Badge variant="muted" data-testid="catalog-feeds-readonly-badge">
                  <Lock className="h-3 w-3" />
                  {t('只读查看', 'Read-only')}
                </Badge>
              )}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t(
                '复制各平台公开商品目录链接填入广告后台，并通过下方体检清单及时补齐缺失主图或价格的商品。',
                'Copy each platform feed URL into your ad catalog manager and use the audit checklist below to fix missing images or prices.'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              type="button"
              size="sm"
              disabled={!caps.canRefresh || refreshingFeeds}
              onClick={() => void handleRefreshFeeds()}
              className="bg-primary text-primary-foreground hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground"
              title={
                caps.canRefresh
                  ? t('重新生成全部平台商品目录并同步官网订阅链接', 'Regenerate all platform feeds and sync storefront URLs')
                  : t('仅具备追踪管理权限的成员可刷新商品目录', 'Only staff with tracking management permission can refresh feeds')
              }
              data-testid="catalog-feeds-refresh-btn"
            >
              {caps.canRefresh ? (
                <RefreshCw className={refreshingFeeds ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
              ) : (
                <Lock className="h-3.5 w-3.5" />
              )}
              {refreshingFeeds
                ? t('刷新目录中...', 'Refreshing Feeds...')
                : t('立即刷新目录', 'Refresh Feeds')}
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Error State for Platform Cards */}
      {statusLoad === 'error' && platforms.length === 0 && (
        <Alert variant="destructive" data-testid="catalog-feeds-status-error">
          <AlertTriangle className="h-4 w-4" />
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <AlertTitle>
                {t('商品目录状态加载失败', 'Unable to load catalog feed status')}
              </AlertTitle>
              <AlertDescription>{formatPhase3Error(statusErrorObj, locale)}</AlertDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadStatus()}
              className="shrink-0 bg-background"
              data-testid="catalog-feeds-status-retry-btn"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('重试', 'Retry')}
            </Button>
          </div>
        </Alert>
      )}

      {/* 3 Platform Subscription Cards */}
      {statusLoad === 'loading' && platforms.length === 0 ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3" data-testid="catalog-feeds-loading">
          {CATALOG_FEED_PLATFORMS.map(platform => (
            <Card key={platform} className="border-border bg-card shadow-none">
              <CardContent className="space-y-3 p-4">
                <Skeleton className="h-5 w-36" />
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-8 w-full" />
              </CardContent>
            </Card>
          ))}
        </div>
      ) : (
        <div
          className="grid grid-cols-1 gap-4 lg:grid-cols-3"
          data-testid="catalog-feeds-cards-grid"
        >
          {CATALOG_FEED_PLATFORMS.map(platform => {
            const meta = CATALOG_FEED_PLATFORM_META[platform]
            const info = platformStatusMap.get(platform)
            const isSelected = selectedPlatform === platform
            const defaultUrl = info?.feed_url ?? ''
            const customUrl = info ? buildCustomIncludedFeedUrl(info.feed_url, platform) : null
            const topReasons = getTopExclusionReasons(info?.exclusion_breakdown, 4)
            const defaultCopyKey = `${platform}:default`
            const customCopyKey = `${platform}:custom`

            return (
              <Card
                key={platform}
                className={
                  isSelected
                    ? 'flex flex-col justify-between border-primary bg-card shadow-none'
                    : 'flex flex-col justify-between border-border bg-card shadow-none'
                }
                data-testid={`catalog-feed-card-${platform}`}
              >
                <CardHeader className="space-y-2 pb-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <CardTitle className="text-sm font-semibold text-foreground">
                        {isEn ? meta.nameEn : meta.nameZh}
                      </CardTitle>
                      <CardDescription className="mt-0.5 text-xs text-muted-foreground">
                        {isEn ? meta.subtitleEn : meta.subtitleZh}
                      </CardDescription>
                    </div>
                    {info && (
                      <Badge
                        variant={info.cached ? 'success' : 'info'}
                        className="shrink-0 text-[11px]"
                        data-testid={`catalog-feed-cache-${platform}`}
                      >
                        {info.cached ? t('已缓存', 'Cached') : t('最新生成', 'Fresh')}
                      </Badge>
                    )}
                  </div>
                </CardHeader>

                <CardContent className="flex flex-1 flex-col justify-between gap-4 pt-0">
                  <div className="space-y-3.5">
                    {/* Metrics */}
                    <div className="grid grid-cols-3 gap-2">
                      <div className="rounded-lg border border-border bg-muted px-2.5 py-2">
                        <div className="text-[11px] text-muted-foreground">{t('收录条目', 'Items')}</div>
                        <div
                          className="mt-0.5 text-lg font-semibold text-foreground tabular-nums"
                          data-testid={`catalog-feed-items-${platform}`}
                        >
                          {info ? formatLocaleNumber(info.item_count, locale) : '—'}
                        </div>
                      </div>
                      <div className="rounded-lg border border-border bg-muted px-2.5 py-2">
                        <div className="text-[11px] text-muted-foreground">{t('收录商品', 'Products')}</div>
                        <div
                          className="mt-0.5 text-lg font-semibold text-foreground tabular-nums"
                          data-testid={`catalog-feed-products-${platform}`}
                        >
                          {info ? formatLocaleNumber(info.product_count, locale) : '—'}
                        </div>
                      </div>
                      <div className="rounded-lg border border-border bg-muted px-2.5 py-2">
                        <div className="text-[11px] text-muted-foreground">{t('已排除', 'Excluded')}</div>
                        <div
                          className="mt-0.5 text-lg font-semibold text-foreground tabular-nums"
                          data-testid={`catalog-feed-excluded-${platform}`}
                        >
                          {info ? formatLocaleNumber(info.excluded_count, locale) : '—'}
                        </div>
                      </div>
                    </div>

                    {/* Canonical Feed URL + One-Click Copy */}
                    <div className="space-y-2">
                      <div className="space-y-1">
                        <div className="text-[11px] font-medium text-muted-foreground">
                          {t('标准现货目录链接', 'Standard Feed URL')}
                        </div>
                        <div className="flex items-center gap-1.5 rounded-lg border border-border bg-muted px-2.5 py-1.5">
                          <code
                            className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground"
                            title={defaultUrl}
                            data-testid={`catalog-feed-url-${platform}`}
                          >
                            {defaultUrl || '—'}
                          </code>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={!defaultUrl}
                            onClick={() => void handleCopyUrl(defaultCopyKey, defaultUrl)}
                            className="h-7 shrink-0 border-border bg-background px-2 text-xs text-foreground"
                            data-testid={`catalog-feed-copy-${platform}`}
                          >
                            {copiedKey === defaultCopyKey ? (
                              <>
                                <Check className="h-3 w-3 text-emerald-700 dark:text-emerald-400" />
                                {t('已复制', 'Copied')}
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" />
                                {t('复制', 'Copy')}
                              </>
                            )}
                          </Button>
                        </div>
                      </div>

                      {/* Optional Custom-Included URL for Meta & Pinterest */}
                      {customUrl && (
                        <div className="space-y-1">
                          <div className="text-[11px] font-medium text-muted-foreground">
                            {t('含预估价定制款链接', 'With Estimated Custom URL')}
                          </div>
                          <div className="flex items-center gap-1.5 rounded-lg border border-border bg-muted px-2.5 py-1.5">
                            <code
                              className="min-w-0 flex-1 truncate font-mono text-[11px] text-foreground"
                              title={customUrl}
                              data-testid={`catalog-feed-custom-url-${platform}`}
                            >
                              {customUrl}
                            </code>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => void handleCopyUrl(customCopyKey, customUrl)}
                              className="h-7 shrink-0 border-border bg-background px-2 text-xs text-foreground"
                              data-testid={`catalog-feed-copy-custom-${platform}`}
                            >
                              {copiedKey === customCopyKey ? (
                                <>
                                  <Check className="h-3 w-3 text-emerald-700 dark:text-emerald-400" />
                                  {t('已复制', 'Copied')}
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3 w-3" />
                                  {t('复制含定制', 'Copy + Custom')}
                                </>
                              )}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Top Exclusion Breakdown Badges */}
                    {topReasons.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="text-[11px] font-medium text-muted-foreground">
                          {t('主要排除原因', 'Top Exclusion Reasons')}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {topReasons.map(({ reason, count }) => (
                            <Badge
                              key={reason}
                              variant={getExclusionReasonTone(reason)}
                              className="text-[11px] tabular-nums"
                            >
                              {translateCatalogFeedExclusionReason(reason, locale)} ·{' '}
                              {formatLocaleNumber(count, locale)}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Card Footer: Last Generated + Inspect Button */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-[11px] text-muted-foreground">
                    <div className="space-y-0.5">
                      <div>
                        {t('更新于：', 'Generated: ')}
                        <span className="font-medium text-foreground">
                          {info?.generated_at ? formatDateTime(info.generated_at, locale) : '—'}
                        </span>
                      </div>
                      {info && (
                        <div>{formatCatalogFeedCacheTtl(info.cache_ttl_seconds, locale)}</div>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant={isSelected ? 'default' : 'outline'}
                      size="sm"
                      onClick={() => handleSelectPlatform(platform)}
                      className={
                        isSelected
                          ? 'h-7 bg-primary px-2.5 text-xs text-primary-foreground hover:bg-primary/90'
                          : 'h-7 border-border bg-background px-2.5 text-xs text-foreground'
                      }
                      data-testid={`catalog-feed-inspect-${platform}`}
                    >
                      {isSelected ? t('当前查看', 'Inspecting') : t('查看体检', 'Inspect')}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      {/* Audit & Sample Preview Controls */}
      <Card className="border-border bg-card shadow-none" data-testid="catalog-audit-controls">
        <CardContent className="space-y-4 p-4">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                {t('体检平台：', 'Platform:')}
              </span>
              <div
                role="group"
                aria-label={t('选择商品目录平台', 'Select catalog feed platform')}
                className="inline-flex flex-wrap items-center rounded-lg border border-border bg-muted p-0.5"
              >
                {CATALOG_FEED_PLATFORMS.map(platform => {
                  const meta = CATALOG_FEED_PLATFORM_META[platform]
                  const active = selectedPlatform === platform
                  return (
                    <button
                      key={platform}
                      type="button"
                      aria-pressed={active}
                      onClick={() => handleSelectPlatform(platform)}
                      data-testid={`catalog-audit-platform-${platform}`}
                      className={
                        active
                          ? 'rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground cursor-pointer'
                          : 'rounded-md px-3 py-1 text-xs font-medium text-muted-foreground hover:text-foreground cursor-pointer'
                      }
                    >
                      {isEn ? meta.nameEn : meta.nameZh}
                    </button>
                  )
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <Switch
                  id="catalog-include-custom-switch"
                  checked={effectiveQuery.includeCustom}
                  disabled={!supportsCustom}
                  onCheckedChange={checked => setIncludeCustom(Boolean(checked))}
                  data-testid="catalog-audit-include-custom"
                />
                <Label
                  htmlFor="catalog-include-custom-switch"
                  className={
                    supportsCustom
                      ? 'text-xs font-medium text-foreground cursor-pointer'
                      : 'text-xs font-medium text-muted-foreground/60'
                  }
                >
                  {t('包含预估价定制商品', 'Include Estimated Custom Products')}
                </Label>
              </div>
              {!supportsCustom && (
                <span
                  className="text-[11px] text-muted-foreground"
                  data-testid="catalog-google-custom-hint"
                >
                  {t('Google 仅收录现货标品', 'Google supports ready-to-ship only')}
                </span>
              )}
            </div>
          </div>

          {/* Health Metrics Strip */}
          {auditReport?.health && (
            <div
              className="grid grid-cols-2 gap-2.5 sm:grid-cols-4"
              data-testid="catalog-audit-health-strip"
            >
              <div className="rounded-lg border border-border bg-muted px-3 py-2">
                <div className="text-[11px] text-muted-foreground">{t('主图完整率', 'Image Coverage')}</div>
                <div className="mt-0.5 text-base font-semibold text-foreground tabular-nums">
                  {formatCatalogFeedHealthPercent(auditReport.health.image_rate)}
                </div>
              </div>
              <div className="rounded-lg border border-border bg-muted px-3 py-2">
                <div className="text-[11px] text-muted-foreground">{t('多图商品占比', 'Multi-Image Rate')}</div>
                <div className="mt-0.5 text-base font-semibold text-foreground tabular-nums">
                  {formatCatalogFeedHealthPercent(auditReport.health.multi_image_rate)}
                </div>
              </div>
              <div className="rounded-lg border border-border bg-muted px-3 py-2">
                <div className="text-[11px] text-muted-foreground">
                  {t('类目归类完整率', 'Category Coverage')}
                </div>
                <div className="mt-0.5 text-base font-semibold text-foreground tabular-nums">
                  {formatCatalogFeedHealthPercent(auditReport.health.category_coverage)}
                </div>
              </div>
              <div className="rounded-lg border border-border bg-muted px-3 py-2">
                <div className="text-[11px] text-muted-foreground">{t('特价促销条目', 'On-Sale Offers')}</div>
                <div className="mt-0.5 text-base font-semibold text-foreground tabular-nums">
                  {formatLocaleNumber(auditReport.health.sale_count, locale)}
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Error State for Audit / Sample */}
      {detailLoad === 'error' && (
        <Alert variant="destructive" data-testid="catalog-feeds-detail-error">
          <AlertTriangle className="h-4 w-4" />
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <AlertTitle>
                {t('目录体检与抽样数据加载失败', 'Unable to load audit and sample data')}
              </AlertTitle>
              <AlertDescription>{formatPhase3Error(detailErrorObj, locale)}</AlertDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadDetails()}
              className="shrink-0 bg-background"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('重试', 'Retry')}
            </Button>
          </div>
        </Alert>
      )}

      {/* Excluded Products Audit Table */}
      <Card className="border-border bg-card shadow-none" data-testid="catalog-excluded-card">
        <CardHeader className="border-b border-border pb-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="text-base font-semibold text-foreground">
                  {t('已排除商品清单', 'Excluded Products Audit')}
                </CardTitle>
                {auditReport && (
                  <Badge variant="muted" className="tabular-nums">
                    {formatLocaleNumber(auditReport.excluded_count, locale)}
                  </Badge>
                )}
              </div>
              <CardDescription className="text-xs text-muted-foreground">
                {t(
                  '以下商品暂未收录进当前目录，运营可按原因补齐主图、美元售价或上架状态。',
                  'These products are excluded from the selected feed. Fix missing images, USD prices, or publish status to include them.'
                )}
              </CardDescription>
            </div>

            {availableAuditReasons.length > 0 && (
              <div className="w-full sm:w-56">
                <Select value={reasonFilter} onValueChange={setReasonFilter}>
                  <SelectTrigger
                    className="h-8 border-border bg-background text-xs"
                    data-testid="catalog-excluded-reason-filter"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">
                      {t('全部排除原因', 'All Exclusion Reasons')}
                    </SelectItem>
                    {availableAuditReasons.map(({ reason, count }) => (
                      <SelectItem key={reason} value={reason}>
                        {translateCatalogFeedExclusionReason(reason, locale)} ({count})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {detailLoad === 'loading' && !auditReport ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : filteredExcluded.length === 0 ? (
            <div
              className="flex flex-col items-center justify-center gap-2 py-10 text-center"
              data-testid="catalog-excluded-empty"
            >
              <CheckCircle2 className="h-6 w-6 text-emerald-700 dark:text-emerald-400" />
              <p className="text-sm font-medium text-foreground">
                {t('当前筛选条件下暂无已排除商品', 'No excluded products for this view')}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(
                  '符合条件的商品均已顺利收录进当前平台商品目录。',
                  'Eligible products are cleanly included in this platform catalog.'
                )}
              </p>
            </div>
          ) : (
            <div className="w-full overflow-x-auto">
              <Table data-testid="catalog-excluded-table">
                <TableHeader>
                  <TableRow className="border-border bg-muted hover:bg-muted">
                    <TableHead className="min-w-[180px] text-xs font-semibold text-foreground">
                      {t('商品标题', 'Product Title')}
                    </TableHead>
                    <TableHead className="min-w-[150px] text-xs font-semibold text-foreground">
                      {t('商品标识 (Handle)', 'Handle')}
                    </TableHead>
                    <TableHead className="min-w-[150px] text-xs font-semibold text-foreground">
                      {t('排除原因', 'Reason')}
                    </TableHead>
                    <TableHead className="min-w-[220px] text-xs font-semibold text-foreground">
                      {t('原因说明', 'Detail')}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredExcluded.map(item => (
                    <TableRow
                      key={`${item.product_id}-${item.reason}`}
                      className="border-border"
                      data-testid={`catalog-excluded-row-${item.product_id}`}
                    >
                      <TableCell className="text-xs font-medium text-foreground">
                        {item.title || '—'}
                      </TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {item.handle || '—'}
                      </TableCell>
                      <TableCell>
                        <Badge variant={getExclusionReasonTone(item.reason)} className="text-[11px]">
                          {translateCatalogFeedExclusionReason(item.reason, locale)}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">{item.detail || '—'}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Sample Output Items Preview Table */}
      <Card className="border-border bg-card shadow-none" data-testid="catalog-sample-card">
        <CardHeader className="border-b border-border pb-3">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="text-base font-semibold text-foreground">
                  {t('抽样条目预览', 'Sample Feed Items')}
                </CardTitle>
                {sampleData && (
                  <Badge variant="outline" className="border-border text-foreground tabular-nums">
                    {t(
                      `展示 ${formatLocaleNumber(sampleData.items.length, locale)} / 共 ${formatLocaleNumber(sampleData.item_count, locale)} 条`,
                      `Showing ${formatLocaleNumber(sampleData.items.length, locale)} of ${formatLocaleNumber(sampleData.item_count, locale)}`
                    )}
                  </Badge>
                )}
              </div>
              <CardDescription className="text-xs text-muted-foreground">
                {t(
                  '预览最终推送给广告平台的商品条目，核对主图、商品与规格编号、售价特价、库存与投放分组标签。',
                  'Preview final catalog entries sent to ad platforms, including thumbnails, IDs, pricing, stock status, and campaign labels.'
                )}
              </CardDescription>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <Label htmlFor="catalog-sample-limit" className="text-xs text-muted-foreground">
                {t('抽样数量', 'Rows')}
              </Label>
              <Select
                value={String(sampleLimit)}
                onValueChange={val => setSampleLimit(Number(val))}
              >
                <SelectTrigger
                  id="catalog-sample-limit"
                  className="h-8 w-24 border-border bg-background text-xs"
                  data-testid="catalog-sample-limit-select"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SAMPLE_LIMIT_OPTIONS.map(n => (
                    <SelectItem key={n} value={String(n)}>
                      {t(`前 ${n} 条`, `Top ${n}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {detailLoad === 'loading' && !sampleData ? (
            <div className="space-y-2 p-4">
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : !sampleData || sampleData.items.length === 0 ? (
            <div
              className="flex flex-col items-center justify-center gap-2 py-10 text-center"
              data-testid="catalog-sample-empty"
            >
              <PackageCheck className="h-6 w-6 text-muted-foreground" />
              <p className="text-sm font-medium text-foreground">
                {t('当前目录暂无可预览条目', 'No sample items available')}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(
                  '请先检查上方已排除商品清单，确认已上架商品具备有效主图与美元售价。',
                  'Check the excluded products audit above to verify published products have valid images and USD pricing.'
                )}
              </p>
            </div>
          ) : (
            <div className="w-full overflow-x-auto">
              <Table data-testid="catalog-sample-table">
                <TableHeader>
                  <TableRow className="border-border bg-muted hover:bg-muted">
                    <TableHead className="w-[64px] text-xs font-semibold text-foreground">
                      {t('主图', 'Image')}
                    </TableHead>
                    <TableHead className="min-w-[180px] text-xs font-semibold text-foreground">
                      {t('id / item_group_id', 'id / item_group_id')}
                    </TableHead>
                    <TableHead className="min-w-[200px] text-xs font-semibold text-foreground">
                      {t('商品标题', 'Title')}
                    </TableHead>
                    <TableHead className="min-w-[120px] text-xs font-semibold text-foreground">
                      {t('价格 / 特价', 'Price / Sale')}
                    </TableHead>
                    <TableHead className="min-w-[100px] text-xs font-semibold text-foreground">
                      {t('库存状态', 'Availability')}
                    </TableHead>
                    <TableHead className="min-w-[240px] text-xs font-semibold text-foreground">
                      {t('投放分组标签 (custom_label_0..4)', 'Campaign Labels (custom_label_0..4)')}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sampleData.items.map(item => {
                    const labels = formatCatalogFeedCustomLabels(item, locale)
                    const safeHref = isSafeCatalogFeedHref(item.link) ? item.link : null
                    return (
                      <TableRow
                        key={item.id}
                        className="border-border"
                        data-testid={`catalog-sample-row-${item.id}`}
                      >
                        <TableCell>
                          {item.image_link ? (
                            <img
                              src={item.image_link}
                              alt={item.title}
                              width={44}
                              height={44}
                              loading="lazy"
                              className="h-11 w-11 rounded-md border border-border bg-muted object-cover"
                            />
                          ) : (
                            <div className="flex h-11 w-11 items-center justify-center rounded-md border border-border bg-muted text-muted-foreground">
                              <ImageOff className="h-4 w-4" />
                            </div>
                          )}
                        </TableCell>

                        <TableCell className="align-top">
                          <div className="space-y-1 font-mono text-[11px]">
                            <div className="font-medium text-foreground break-all">{item.id}</div>
                            <div className="text-muted-foreground break-all">{item.item_group_id}</div>
                          </div>
                        </TableCell>

                        <TableCell className="align-top">
                          <div className="space-y-1">
                            {safeHref ? (
                              <a
                                href={safeHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-xs font-medium text-foreground hover:underline"
                              >
                                <span>{item.title}</span>
                                <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground" />
                              </a>
                            ) : (
                              <div className="text-xs font-medium text-foreground">{item.title}</div>
                            )}
                            {(item.color || item.size || item.material) && (
                              <div className="text-[11px] text-muted-foreground">
                                {[item.color, item.size, item.material].filter(Boolean).join(' · ')}
                              </div>
                            )}
                          </div>
                        </TableCell>

                        <TableCell className="align-top tabular-nums">
                          {item.sale_price ? (
                            <div className="space-y-0.5">
                              <div className="text-xs font-semibold text-foreground">
                                {item.sale_price}
                              </div>
                              <div className="text-[11px] text-muted-foreground line-through">
                                {item.price}
                              </div>
                            </div>
                          ) : (
                            <div className="text-xs font-medium text-foreground">{item.price}</div>
                          )}
                        </TableCell>

                        <TableCell className="align-top">
                          <Badge
                            variant={item.availability === 'in_stock' ? 'success' : 'warning'}
                            className="text-[11px]"
                          >
                            {translateCatalogFeedAvailability(item.availability, locale)}
                          </Badge>
                        </TableCell>

                        <TableCell className="align-top">
                          <div className="flex flex-wrap gap-1">
                            {labels.map(tag => (
                              <Badge
                                key={tag.slot}
                                variant={tag.raw === 'on_sale' || tag.raw === 'featured' ? 'info' : 'muted'}
                                title={`${tag.slot}: ${tag.raw}`}
                                className="px-2 py-0 text-[10px]"
                              >
                                {tag.label}
                              </Badge>
                            ))}
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
