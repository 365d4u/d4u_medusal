'use client'

import * as React from 'react'
import {
  AlertTriangle,
  Eye,
  RefreshCw,
  Search,
  ShieldAlert,
  Users,
} from 'lucide-react'
import { adminApi } from '@/lib/api-client'
import type { AdminCustomerSummary } from '@/lib/admin-types'
import { formatDateTime, translateCustomerAccountType } from '@/lib/format'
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
import { Customer360Sheet } from '@/components/customers/customer-360-sheet'

const PAGE_SIZE = 20

export default function CustomersPage() {
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()

  const [searchInput, setSearchInput] = React.useState('')
  const [submittedQ, setSubmittedQ] = React.useState('')
  const [offset, setOffset] = React.useState(0)

  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [customers, setCustomers] = React.useState<AdminCustomerSummary[]>([])
  const [totalCount, setTotalCount] = React.useState(0)

  const [activeCustomer, setActiveCustomer] = React.useState<AdminCustomerSummary | null>(null)
  const [sheetOpen, setSheetOpen] = React.useState(false)

  const listSeqRef = React.useRef(0)
  const abortRef = React.useRef<AbortController | null>(null)

  const loadCustomers = React.useCallback(async () => {
    if (!permissions.canAccessCustomers) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++listSeqRef.current

    setLoading(true)
    setLoadError(null)
    try {
      const res = await adminApi.listCustomers(
        {
          q: submittedQ.trim() || undefined,
          limit: PAGE_SIZE,
          offset,
        },
        controller.signal
      )
      if (controller.signal.aborted || seq !== listSeqRef.current) return
      const fetched = res.customers || []
      setCustomers(fetched)
      setTotalCount(res.count ?? fetched.length)
    } catch (err) {
      if (controller.signal.aborted || seq !== listSeqRef.current) return
      setCustomers([])
      setTotalCount(0)
      setLoadError(err instanceof Error ? err.message : 'Failed to load customers')
    } finally {
      if (seq === listSeqRef.current) setLoading(false)
    }
  }, [permissions.canAccessCustomers, submittedQ, offset])

  React.useEffect(() => {
    void loadCustomers()
    return () => {
      abortRef.current?.abort()
    }
  }, [loadCustomers])

  if (!permissions.canAccessCustomers) {
    return (
      <div className="mx-auto max-w-2xl py-8">
        <Alert variant="warning" data-testid="customers-no-permission">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>{t('无权访问客户档案模块', 'Customers Access Required')}</AlertTitle>
          <AlertDescription>
            {t(
              '当前员工账号未分配「customers」页面权限，请联系超级管理员开通。',
              'Your staff account does not have the "customers" page grant.'
            )}
          </AlertDescription>
        </Alert>
      </div>
    )
  }

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault()
    setOffset(0)
    setSubmittedQ(searchInput)
  }

  const openCustomer360 = (customer: AdminCustomerSummary) => {
    setActiveCustomer(customer)
    setSheetOpen(true)
  }

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              {t('客户 360° 档案', 'Customer 360° Directory')}
            </h1>
            {!loadError && (
              <Badge variant="muted" className="tabular-nums">
                {totalCount}
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t(
              '统一检索注册会员与访客，一键穿透查看客户资料、地址簿、定制订单、标品订单与收款卡片。',
              'Search registered members and guests, edit profiles, and inspect custom orders, standard orders, and payment cards.'
            )}
          </p>
        </div>
      </div>

      {/* Search Toolbar */}
      <Card>
        <CardContent className="p-4">
          <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[240px] flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={e => setSearchInput(e.target.value)}
                placeholder={t('按客户姓名或邮箱搜索...', 'Search by customer name or email...')}
                className="pl-8"
                data-testid="customers-search-input"
              />
            </div>
            <Button type="submit" size="sm" variant="secondary" data-testid="customers-search-btn">
              {t('检索', 'Search')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => void loadCustomers()}
              data-testid="customers-refresh-btn"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              {t('刷新', 'Refresh')}
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Error Alert (never mask 503 as empty!) */}
      {loadError && (
        <Alert variant="destructive" data-testid="customers-load-error">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>{t('加载客户列表失败', 'Failed to load customers')}</AlertTitle>
          <AlertDescription className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <span>{loadError}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void loadCustomers()}
              data-testid="customers-retry-btn"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              {t('重试', 'Retry')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {/* Table */}
      <Card className="overflow-hidden">
        {loading && customers.length === 0 ? (
          <div className="space-y-3 p-6">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : !loadError && customers.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 p-12 text-center text-sm text-muted-foreground">
            <Users className="h-6 w-6 text-muted-foreground/60" />
            <span>{t('未找到匹配的客户记录', 'No customers found')}</span>
          </div>
        ) : !loadError ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('客户姓名', 'Name')}</TableHead>
                <TableHead>{t('邮箱', 'Email')}</TableHead>
                <TableHead>{t('联系电话', 'Phone')}</TableHead>
                <TableHead>{t('账号类型', 'Account Type')}</TableHead>
                <TableHead>{t('创建时间', 'Created At')}</TableHead>
                <TableHead className="text-right">{t('操作', 'Actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {customers.map(c => {
                const fullName = [c.first_name, c.last_name].filter(Boolean).join(' ').trim()
                return (
                  <TableRow
                    key={c.id}
                    className="cursor-pointer"
                    data-testid={`customer-row-${c.id}`}
                    onClick={() => openCustomer360(c)}
                  >
                    <TableCell className="font-medium text-foreground">
                      {fullName || t('未填写姓名', 'Unnamed')}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-foreground">{c.email}</TableCell>
                    <TableCell className="tabular-nums text-xs text-muted-foreground">
                      {c.phone || '—'}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge variant={c.has_account ? 'success' : 'muted'}>
                        {translateCustomerAccountType(c.has_account, locale)}
                      </Badge>
                    </TableCell>
                    <TableCell className="tabular-nums text-xs text-muted-foreground whitespace-nowrap">
                      {formatDateTime(c.created_at, locale)}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={e => {
                          e.stopPropagation()
                          openCustomer360(c)
                        }}
                        data-testid={`open-customer-360-${c.id}`}
                      >
                        <Eye className="h-3.5 w-3.5" />
                        {t('360° 档案', '360° Profile')}
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        ) : null}

        {/* Pagination Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-zinc-50/60 px-4 py-3 text-xs text-muted-foreground">
          <span className="tabular-nums">
            {t(
              `共 ${totalCount} 位客户 · 第 ${currentPage} / ${totalPages} 页`,
              `${totalCount} customers · Page ${currentPage} of ${totalPages}`
            )}
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={offset === 0 || loading}
              onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
              data-testid="customers-prev-page"
            >
              {t('上一页', 'Previous')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={offset + PAGE_SIZE >= totalCount || loading}
              onClick={() => setOffset(offset + PAGE_SIZE)}
              data-testid="customers-next-page"
            >
              {t('下一页', 'Next')}
            </Button>
          </div>
        </div>
      </Card>

      {/* Customer 360° Profile Sheet (keyed by activeCustomer.id to prevent cross-customer leaks!) */}
      <Customer360Sheet
        key={activeCustomer?.id || 'none'}
        customerId={activeCustomer?.id ?? null}
        initialSummary={activeCustomer}
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        onCustomerUpdated={updated => {
          setCustomers(prev => prev.map(item => (item.id === updated.id ? { ...item, ...updated } : item)))
          setActiveCustomer(prev => (prev && prev.id === updated.id ? { ...prev, ...updated } : prev))
        }}
      />
    </div>
  )
}
