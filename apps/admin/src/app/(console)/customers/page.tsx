'use client'

import * as React from 'react'
import {
  AlertTriangle,
  Eye,
  MonitorSmartphone,
  RefreshCw,
  Search,
  ShieldAlert,
  Users,
  X,
} from 'lucide-react'
import { adminApi, AdminApiError } from '@/lib/api-client'
import type {
  AdminCustomerSummary,
  CustomerSearchItem,
  OrderKind,
} from '@/lib/admin-types'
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
import { StorefrontOrdersDialog } from '@/components/customers/storefront-orders-dialog'

const PAGE_SIZE = 20
const SEARCH_DEBOUNCE_MS = 300

function toCustomer360InitialSummary(item: CustomerSearchItem): AdminCustomerSummary {
  return {
    id: item.id,
    email: item.email ?? '',
    first_name: item.first_name,
    last_name: item.last_name,
    phone: item.phone,
    company_name: item.company_name,
    has_account: item.has_account,
    created_at: item.created_at,
    updated_at: item.updated_at,
  }
}

export default function CustomersPage() {
  const { locale, t } = useAdminI18n()
  const { permissions } = useStaffSession()

  const [searchInput, setSearchInput] = React.useState('')
  const [submittedQ, setSubmittedQ] = React.useState('')
  const [offset, setOffset] = React.useState(0)

  const [loading, setLoading] = React.useState(true)
  const [loadError, setLoadError] = React.useState<string | null>(null)
  const [orderSearchDenied, setOrderSearchDenied] = React.useState(false)
  const [customers, setCustomers] = React.useState<CustomerSearchItem[]>([])
  const [totalCount, setTotalCount] = React.useState(0)
  const [canPreviewOrders, setCanPreviewOrders] = React.useState(false)
  const [authorizedOrderKinds, setAuthorizedOrderKinds] = React.useState<OrderKind[]>([])
  const [allowedStudioOrders, setAllowedStudioOrders] = React.useState(false)
  const [allowedChatHistory, setAllowedChatHistory] = React.useState(false)

  const [activeCustomer, setActiveCustomer] = React.useState<AdminCustomerSummary | null>(null)
  const [sheetOpen, setSheetOpen] = React.useState(false)

  const [previewCustomer, setPreviewCustomer] = React.useState<CustomerSearchItem | null>(null)
  const [previewOpen, setPreviewOpen] = React.useState(false)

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

  const loadCustomers = React.useCallback(async () => {
    if (!permissions.canAccessCustomers) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const seq = ++listSeqRef.current

    setLoading(true)
    setLoadError(null)
    setOrderSearchDenied(false)
    try {
      const res = await adminApi.searchCustomerTools(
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
      setCanPreviewOrders(res.can_preview_orders === true)
      setAuthorizedOrderKinds(
        Array.isArray(res.authorized_order_kinds) ? res.authorized_order_kinds : []
      )
      setAllowedStudioOrders(res.allowed_studio_orders === true)
      setAllowedChatHistory(res.allowed_chat_history === true)
    } catch (err) {
      if (controller.signal.aborted || seq !== listSeqRef.current) return
      setCustomers([])
      setTotalCount(0)
      if (err instanceof AdminApiError && err.status === 403 && err.code === 'ORDER_ACCESS_DENIED') {
        setOrderSearchDenied(true)
        setLoadError(null)
      } else {
        setLoadError(
          err instanceof Error
            ? err.message
            : t('加载客户列表失败', 'Failed to load customers')
        )
      }
    } finally {
      if (seq === listSeqRef.current) setLoading(false)
    }
  }, [permissions.canAccessCustomers, submittedQ, offset, t])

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

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault()
    cancelPendingDebounce()
    if (submittedQ === searchInput && offset === 0) {
      void loadCustomers()
      return
    }
    setOffset(0)
    setSubmittedQ(searchInput)
  }

  const handleClearSearch = () => {
    cancelPendingDebounce()
    setSearchInput('')
    setOrderSearchDenied(false)
    setOffset(0)
    setSubmittedQ('')
  }

  const openCustomer360 = (customer: CustomerSearchItem) => {
    setActiveCustomer(toCustomer360InitialSummary(customer))
    setSheetOpen(true)
  }

  const openStorefrontPreview = (customer: CustomerSearchItem) => {
    setPreviewCustomer(customer)
    setPreviewOpen(true)
  }

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex items-center gap-2">
        <h1 className="text-xl font-semibold tracking-tight text-foreground">
          {t('客户', 'Customers')}
        </h1>
        {!loadError && !orderSearchDenied && (
          <Badge variant="muted" className="tabular-nums">
            {totalCount}
          </Badge>
        )}
      </div>

      {/* Search Toolbar */}
      <Card>
        <CardContent className="p-4">
          <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-2.5">
            <div className="relative min-w-[260px] flex-1 max-w-lg">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={handleSearchInputChange}
                onCompositionStart={handleCompositionStart}
                onCompositionEnd={handleCompositionEnd}
                placeholder={t(
                  '搜索邮箱、姓名、电话、#订单号或 CO 单号',
                  'Search email, name, phone, #order, or CO number'
                )}
                maxLength={254}
                className="pl-8 pr-8"
                data-testid="customers-search-input"
              />
              {searchInput ? (
                <button
                  type="button"
                  aria-label={t('清空搜索', 'Clear search')}
                  onClick={handleClearSearch}
                  data-testid="customers-search-clear"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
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

      {/* No Order Permission Notice (403 on explicit order number lookup) */}
      {orderSearchDenied && (
        <Alert variant="warning" data-testid="customers-order-search-no-permission">
          <ShieldAlert className="h-4 w-4" />
          <AlertTitle>
            {t('当前账号暂无订单查看权限', 'Order Permission Required')}
          </AlertTitle>
          <AlertDescription className="mt-1 flex flex-wrap items-center justify-between gap-2">
            <span>
              {t(
                '当前账号没有订单查看权限，无法按订单号检索客户。请改用邮箱、姓名或电话搜索，或联系管理员开通订单权限。',
                'Your account does not have order access to search by order number. Search by email, name, or phone instead.'
              )}
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={handleClearSearch}
            >
              {t('清空搜索', 'Clear Search')}
            </Button>
          </AlertDescription>
        </Alert>
      )}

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
        ) : !loadError && !orderSearchDenied && customers.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 p-12 text-center text-sm text-muted-foreground">
            <Users className="h-6 w-6 text-muted-foreground/60" />
            <span>{t('未找到匹配的客户记录', 'No customers found')}</span>
          </div>
        ) : !loadError && !orderSearchDenied ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('客户姓名', 'Name')}</TableHead>
                <TableHead>{t('邮箱', 'Email')}</TableHead>
                <TableHead>{t('联系电话', 'Phone')}</TableHead>
                <TableHead>{t('账号类型', 'Account Type')}</TableHead>
                <TableHead className="text-right whitespace-nowrap">
                  {t('可见订单数', 'Visible Orders')}
                </TableHead>
                <TableHead>{t('创建时间', 'Created At')}</TableHead>
                <TableHead className="text-right">{t('操作', 'Actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {customers.map(c => {
                const fullName = [c.first_name, c.last_name].filter(Boolean).join(' ').trim()
                const hasOrderCount = canPreviewOrders && c.order_count !== null
                return (
                  <TableRow
                    key={c.id}
                    className="cursor-pointer"
                    data-testid={`customer-row-${c.id}`}
                    onClick={() => openCustomer360(c)}
                  >
                    <TableCell className="font-medium text-foreground">
                      <div>{fullName || t('未填写姓名', 'Unnamed')}</div>
                      {c.company_name ? (
                        <div className="text-[11px] font-normal text-muted-foreground">
                          {c.company_name}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell className="font-mono text-xs text-foreground">
                      {c.email || '—'}
                    </TableCell>
                    <TableCell className="tabular-nums text-xs text-muted-foreground">
                      {c.phone || '—'}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge variant={c.has_account ? 'success' : 'muted'}>
                        {translateCustomerAccountType(c.has_account, locale)}
                      </Badge>
                    </TableCell>
                    <TableCell
                      className="text-right tabular-nums text-xs whitespace-nowrap"
                      data-testid={`customer-order-count-${c.id}`}
                    >
                      {!hasOrderCount ? (
                        <span className="text-muted-foreground">—</span>
                      ) : c.order_count === 0 ? (
                        <span className="text-muted-foreground">0</span>
                      ) : (
                        <span className="font-medium text-foreground">{c.order_count}</span>
                      )}
                    </TableCell>
                    <TableCell className="tabular-nums text-xs text-muted-foreground whitespace-nowrap">
                      {formatDateTime(c.created_at, locale)}
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-2">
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
                        {canPreviewOrders ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={e => {
                              e.stopPropagation()
                              openStorefrontPreview(c)
                            }}
                            data-testid={`open-storefront-preview-${c.id}`}
                          >
                            <MonitorSmartphone className="h-3.5 w-3.5" />
                            {t('前台客户视角', 'Storefront Customer View')}
                          </Button>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        ) : null}

        {/* Pagination Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-muted/40 px-4 py-3 text-xs text-muted-foreground">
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
          setCustomers(prev =>
            prev.map(item =>
              item.id === updated.id
                ? {
                    ...item,
                    first_name: updated.first_name ?? item.first_name,
                    last_name: updated.last_name ?? item.last_name,
                    phone: updated.phone ?? item.phone,
                    email: updated.email || item.email,
                  }
                : item
            )
          )
          setActiveCustomer(prev =>
            prev && prev.id === updated.id ? { ...prev, ...updated } : prev
          )
        }}
      />

      {/* Read-Only Storefront Customer View Dialog (keyed by previewCustomer.id to guarantee isolation) */}
      <StorefrontOrdersDialog
        key={previewCustomer?.id || 'none'}
        customer={previewCustomer}
        authorizedOrderKinds={authorizedOrderKinds}
        allowedStudioOrders={allowedStudioOrders}
        allowedChatHistory={allowedChatHistory}
        open={previewOpen}
        onOpenChange={nextOpen => {
          setPreviewOpen(nextOpen)
          if (!nextOpen) {
            setPreviewCustomer(null)
          }
        }}
      />
    </div>
  )
}
