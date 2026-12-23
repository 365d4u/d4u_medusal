'use client'

import * as React from 'react'
import { useSearchParams } from 'next/navigation'
import {
  AlertTriangle,
  ArrowRight,
  Contact,
  Eye,
  RefreshCw,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react'
import {
  customerProfilesApi,
  formatCustomerProfileError,
  translateCustomerProfileSource,
  translateCustomerProfileStatus,
  type AdminCustomerProfileDetail,
  type AdminCustomerProfileSummary,
  type CustomerProfileStatus,
} from '@/lib/customer-profiles-api'
import { formatDateTime } from '@/lib/format'
import { useAdminI18n } from '@/lib/i18n'
import { useStaffSession } from '@/lib/session-context'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { CustomerProfileDetailSheet } from '@/components/customers/customer-profile-detail-sheet'

const PAGE_SIZE = 20
const SEARCH_DEBOUNCE_MS = 300

type StatusFilter = 'all' | CustomerProfileStatus

function statusBadgeVariant(status: CustomerProfileStatus): 'success' | 'warning' | 'muted' {
  if (status === 'active') return 'success'
  if (status === 'hold') return 'warning'
  return 'muted'
}

function CustomerProfilesPageContent() {
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()
  const searchParams = useSearchParams()

  const initialQ = (searchParams.get('q') || '').trim()
  const initialCus = (searchParams.get('cus') || '').trim().toUpperCase()

  const [searchInput, setSearchInput] = React.useState(initialQ)
  const [submittedQ, setSubmittedQ] = React.useState(initialQ)
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>('all')
  const [offset, setOffset] = React.useState(0)

  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [profiles, setProfiles] = React.useState<AdminCustomerProfileSummary[]>([])
  const [totalCount, setTotalCount] = React.useState(0)

  // Cache observed active mailbox counts when details are opened in this session
  const [activeEmailCounts, setActiveEmailCounts] = React.useState<Record<string, number>>({})

  const [selectedCustomerNo, setSelectedCustomerNo] = React.useState<string | null>(
    initialCus || null
  )
  const [sheetOpen, setSheetOpen] = React.useState(Boolean(initialCus))

  const listSeqRef = React.useRef(0)
  const abortRef = React.useRef<AbortController | null>(null)
  const debounceTimerRef = React.useRef<number | null>(null)
  const isComposingRef = React.useRef(false)

  const cancelPendingDebounce = React.useCallback(() => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
  }, [])

  const scheduleDebouncedSearch = React.useCallback(
    (nextValue: string) => {
      cancelPendingDebounce()
      debounceTimerRef.current = window.setTimeout(() => {
        debounceTimerRef.current = null
        setOffset(0)
        setSubmittedQ(nextValue)
      }, SEARCH_DEBOUNCE_MS)
    },
    [cancelPendingDebounce]
  )

  React.useEffect(() => {
    return () => {
      cancelPendingDebounce()
    }
  }, [cancelPendingDebounce])

  React.useEffect(() => {
    const qParam = (searchParams.get('q') || '').trim()
    const cusParam = (searchParams.get('cus') || '').trim().toUpperCase()
    if (qParam && qParam !== submittedQ) {
      setSearchInput(qParam)
      setSubmittedQ(qParam)
      setOffset(0)
    }
    if (cusParam) {
      setSelectedCustomerNo(cusParam)
      setSheetOpen(true)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams])

  const loadProfiles = React.useCallback(async () => {
    if (!permissions.canAccessCustomers) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++listSeqRef.current

    setLoading(true)
    setLoadError(null)
    try {
      const res = await customerProfilesApi.list(
        {
          q: submittedQ.trim() || undefined,
          status: statusFilter === 'all' ? undefined : statusFilter,
          limit: PAGE_SIZE,
          offset,
        },
        controller.signal
      )
      if (controller.signal.aborted || seq !== listSeqRef.current) return
      const rows = res.profiles || []
      setProfiles(rows)
      setTotalCount(res.count ?? rows.length)
    } catch (err) {
      if (controller.signal.aborted || seq !== listSeqRef.current) return
      setProfiles([])
      setTotalCount(0)
      setLoadError(formatCustomerProfileError(err, locale))
    } finally {
      if (seq === listSeqRef.current) setLoading(false)
    }
  }, [permissions.canAccessCustomers, submittedQ, statusFilter, offset, locale])

  React.useEffect(() => {
    void loadProfiles()
    return () => {
      abortRef.current?.abort()
    }
  }, [loadProfiles])

  const handleProfileChanged = React.useCallback(
    (detail?: AdminCustomerProfileDetail) => {
      if (detail) {
        const activeCount = detail.identities.filter(i => i.status === 'active').length
        setActiveEmailCounts(prev => ({ ...prev, [detail.customer_no]: activeCount }))
        setProfiles(prev =>
          prev.map(item =>
            item.customer_no === detail.customer_no
              ? {
                  ...item,
                  crm_id: detail.crm_id,
                  primary_email: detail.primary_email,
                  status: detail.status,
                  merged_into_customer_no: detail.merged_into_customer_no,
                  version: detail.version,
                  updated_at: detail.updated_at,
                }
              : item
          )
        )
        return
      }
      void loadProfiles()
    },
    [loadProfiles]
  )

  if (!permissions.canAccessCustomers) {
    return (
      <div className="mx-auto max-w-2xl py-8">
        <Alert variant="warning" data-testid="customer-profiles-no-permission">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>{t('无权访问客户主档模块', 'Customer Master Access Required')}</AlertTitle>
          <AlertDescription>
            {t(
              '当前员工账号未分配「客户」页面权限，请联系超级管理员开通。',
              'Your staff account does not have Customers page access.'
            )}
          </AlertDescription>
        </Alert>
      </div>
    )
  }

  const handleSearchInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextValue = e.target.value
    setSearchInput(nextValue)
    if (!isComposingRef.current) {
      scheduleDebouncedSearch(nextValue)
    }
  }

  const handleCompositionStart = () => {
    isComposingRef.current = true
    cancelPendingDebounce()
  }

  const handleCompositionEnd = (e: React.CompositionEvent<HTMLInputElement>) => {
    isComposingRef.current = false
    const finalValue = e.currentTarget.value
    setSearchInput(finalValue)
    scheduleDebouncedSearch(finalValue)
  }

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    cancelPendingDebounce()
    if (submittedQ === searchInput && offset === 0) {
      void loadProfiles()
      return
    }
    setOffset(0)
    setSubmittedQ(searchInput)
  }

  const handleClearSearch = () => {
    cancelPendingDebounce()
    setSearchInput('')
    setOffset(0)
    setSubmittedQ('')
  }

  const handleStatusChange = (nextStatus: StatusFilter) => {
    setStatusFilter(nextStatus)
    setOffset(0)
  }

  const openProfile = (customerNo: string) => {
    setSelectedCustomerNo(customerNo)
    setSheetOpen(true)
  }

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1

  const statusTabs: Array<{ value: StatusFilter; label: string }> = [
    { value: 'all', label: t('全部', 'All') },
    { value: 'active', label: t('活跃', 'Active') },
    { value: 'hold', label: t('待核', 'On Hold') },
    { value: 'merged', label: t('已合并', 'Merged') },
  ]

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              {t('客户主档 (CUS)', 'Customer Master (CUS)')}
            </h1>
            {!loadError ? (
              <Badge variant="muted" className="tabular-nums">
                {totalCount}
              </Badge>
            ) : null}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              '统一管理正式客户编号（CUS）、多邮箱身份授权与重复客户一键合并记录。',
              'Manage official CUS customer master records, multi-email bindings, and audited customer merges.'
            )}
          </p>
        </div>
      </div>

      {/* Search & Status Filter Toolbar */}
      <Card className="border-[#E5E2DC] bg-card dark:border-border">
        <CardContent className="p-4 space-y-3">
          <form onSubmit={handleSearchSubmit} className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[260px] flex-1 max-w-lg">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={handleSearchInputChange}
                onCompositionStart={handleCompositionStart}
                onCompositionEnd={handleCompositionEnd}
                placeholder={t(
                  '搜索 CUS 编号、CRM ID、邮箱、姓名或电话',
                  'Search CUS no, CRM ID, email, name, or phone'
                )}
                maxLength={254}
                className="pl-8 pr-8"
                data-testid="customer-profiles-search-input"
              />
              {searchInput ? (
                <button
                  type="button"
                  aria-label={t('清空搜索', 'Clear search')}
                  onClick={handleClearSearch}
                  data-testid="customer-profiles-search-clear"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>

            <div
              className="inline-flex items-center rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] p-0.5 dark:border-border dark:bg-muted/50"
              role="group"
              aria-label={t('状态筛选', 'Status filter')}
            >
              {statusTabs.map(tab => {
                const active = statusFilter === tab.value
                return (
                  <button
                    key={tab.value}
                    type="button"
                    onClick={() => handleStatusChange(tab.value)}
                    data-testid={`customer-profiles-status-${tab.value}`}
                    className={
                      active
                        ? 'rounded-md bg-[#0B0B0B] px-3 py-1.5 text-xs font-medium text-white transition-colors cursor-pointer dark:bg-primary dark:text-primary-foreground'
                        : 'rounded-md px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer'
                    }
                  >
                    {tab.label}
                  </button>
                )
              })}
            </div>

            <Button
              type="submit"
              size="sm"
              variant="secondary"
              data-testid="customer-profiles-search-btn"
            >
              {t('检索', 'Search')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => void loadProfiles()}
              data-testid="customer-profiles-refresh-btn"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              {t('刷新', 'Refresh')}
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Error Alert */}
      {loadError ? (
        <Alert variant="destructive" data-testid="customer-profiles-load-error">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{t('加载客户主档列表失败', 'Failed to Load Customer Profiles')}</AlertTitle>
          <AlertDescription className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span>{loadError}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void loadProfiles()}
              data-testid="customer-profiles-retry-btn"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('重试', 'Retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Table */}
      <Card className="overflow-hidden border-[#E5E2DC] dark:border-border">
        {loading && profiles.length === 0 ? (
          <div className="space-y-3 p-6">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : !loadError && profiles.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 p-12 text-center text-sm text-muted-foreground">
            <Contact className="h-6 w-6 text-muted-foreground/60" />
            <span>{t('未找到匹配的客户主档记录', 'No customer profiles found')}</span>
          </div>
        ) : !loadError ? (
          <Table>
            <TableHeader>
              <TableRow className="bg-[#F7F6F3]/80 dark:bg-muted/30">
                <TableHead>{t('客户编号 (CUS)', 'Customer No')}</TableHead>
                <TableHead>CRM ID</TableHead>
                <TableHead>{t('姓名 / 主邮箱', 'Name / Primary Email')}</TableHead>
                <TableHead>{t('活跃邮箱', 'Active Emails')}</TableHead>
                <TableHead>{t('状态', 'Status')}</TableHead>
                <TableHead>{t('创建时间', 'Created At')}</TableHead>
                <TableHead className="text-right">{t('操作', 'Actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {profiles.map(p => {
                const cachedActiveCount = activeEmailCounts[p.customer_no]
                return (
                  <TableRow
                    key={p.customer_no}
                    className="cursor-pointer"
                    data-testid={`customer-profile-row-${p.customer_no}`}
                    onClick={() => openProfile(p.customer_no)}
                  >
                    <TableCell className="whitespace-nowrap">
                      <div className="flex flex-col gap-1 items-start">
                        <span className="inline-flex items-center rounded-md bg-[#0B0B0B] px-2 py-0.5 font-mono text-xs font-semibold text-white dark:bg-primary dark:text-primary-foreground">
                          {p.customer_no}
                        </span>
                        <span className="text-[11px] text-muted-foreground">
                          {translateCustomerProfileSource(p.source, locale)}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="font-mono text-xs text-foreground whitespace-nowrap">
                      {p.crm_id || <span className="text-muted-foreground">—</span>}
                    </TableCell>
                    <TableCell>
                      <div className="font-medium text-foreground">
                        {p.display_name || t('未填写姓名', 'Unnamed')}
                      </div>
                      <div className="font-mono text-xs text-muted-foreground">
                        {p.primary_email || t('暂无主邮箱', 'No primary email')}
                      </div>
                      {p.phone ? (
                        <div className="tabular-nums text-[11px] text-muted-foreground">
                          {p.phone}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-xs">
                      {typeof cachedActiveCount === 'number' ? (
                        <Badge variant="outline" className="tabular-nums">
                          {t(`${cachedActiveCount} 个活跃邮箱`, `${cachedActiveCount} active`)}
                        </Badge>
                      ) : p.primary_email ? (
                        <Badge variant="muted">
                          {t('已设主邮箱', 'Primary Active')}
                        </Badge>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant={statusBadgeVariant(p.status)}>
                          {translateCustomerProfileStatus(p.status, locale)}
                        </Badge>
                        {p.status === 'merged' && p.merged_into_customer_no ? (
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation()
                              openProfile(p.merged_into_customer_no!)
                            }}
                            data-testid={`merged-target-jump-${p.customer_no}`}
                            className="inline-flex items-center gap-1 rounded-full border border-border bg-[#F7F6F3] px-2 py-0.5 font-mono text-[11px] font-medium text-foreground hover:bg-accent cursor-pointer dark:bg-muted"
                          >
                            <ArrowRight className="h-3 w-3 text-muted-foreground" />
                            {p.merged_into_customer_no}
                          </button>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="tabular-nums text-xs text-muted-foreground whitespace-nowrap">
                      {formatDateTime(p.created_at, locale)}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={e => {
                          e.stopPropagation()
                          openProfile(p.customer_no)
                        }}
                        data-testid={`open-customer-profile-${p.customer_no}`}
                      >
                        <Eye className="h-3.5 w-3.5" />
                        {t('查看主档', 'Manage')}
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        ) : null}

        {/* Pagination Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-[#F7F6F3]/70 px-4 py-3 text-xs text-muted-foreground dark:bg-muted/40">
          <span className="tabular-nums">
            {t(
              `共 ${totalCount} 条客户主档 · 第 ${currentPage} / ${totalPages} 页`,
              `${totalCount} profiles · Page ${currentPage} of ${totalPages}`
            )}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={offset === 0 || loading}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              data-testid="customer-profiles-prev-page"
            >
              {t('上一页', 'Previous')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={offset + PAGE_SIZE >= totalCount || loading}
              onClick={() => setOffset(offset + PAGE_SIZE)}
              data-testid="customer-profiles-next-page"
            >
              {t('下一页', 'Next')}
            </Button>
          </div>
        </div>
      </Card>

      {/* Right-side Detail Sheet (keyed by selectedCustomerNo to prevent cross-customer leaks) */}
      <CustomerProfileDetailSheet
        key={selectedCustomerNo || 'none'}
        customerNo={selectedCustomerNo}
        open={sheetOpen}
        onOpenChange={nextOpen => {
          setSheetOpen(nextOpen)
          if (!nextOpen) {
            setSelectedCustomerNo(null)
          }
        }}
        onSelectCustomerNo={nextNo => {
          setSelectedCustomerNo(nextNo)
          setSheetOpen(true)
        }}
        onProfileChanged={handleProfileChanged}
      />
    </div>
  )
}

export default function CustomerProfilesPage() {
  return (
    <React.Suspense
      fallback={
        <div className="space-y-4">
          <Skeleton className="h-8 w-52" />
          <Skeleton className="h-16 w-full rounded-xl" />
          <Skeleton className="h-72 w-full rounded-xl" />
        </div>
      }
    >
      <CustomerProfilesPageContent />
    </React.Suspense>
  )
}
