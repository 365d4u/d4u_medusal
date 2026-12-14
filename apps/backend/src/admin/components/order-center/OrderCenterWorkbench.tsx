import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  Alert,
  Badge,
  Button,
  Container,
  Heading,
  Input,
  Select,
  Skeleton,
  StatusBadge,
  Table,
  Text,
  clx,
} from '@medusajs/ui'
import {
  ArrowPath,
  ExclamationCircleSolid,
  Funnel,
  MagnifyingGlass,
  ShieldCheck,
} from '@medusajs/icons'
import { useAdminI18n } from '../../lib/admin-i18n'
import {
  FULFILLMENT_STATUS_META,
  MAX_ORDER_OFFSET,
  ORDER_FILTER_VALUES,
  ORDER_KIND_META,
  ORDER_STATUS_META,
  PAYMENT_STATUS_META,
  REFUND_STATUS_META,
  RISK_STATUS_META,
  formatOrderAmountsSummary,
  formatOrderDateTime,
  getFulfillmentStatusLabel,
  getOrderKindLabel,
  getOrderSourceLabel,
  getOrderStatusLabel,
  getPaymentStatusLabel,
  getRefundStatusLabel,
  getRiskStatusLabel,
  isOrderAccessError,
  mapOrderCenterErrorMessage,
  orderCenterApi,
  orderSearchError,
  type FulfillmentStatus,
  type OrderKind,
  type OrderListQueryParams,
  type OrderPage,
  type OrderStatus,
  type PaymentStatus,
  type RefundStatus,
  type RiskStatus,
} from '../../lib/order-center-api'
import { OrderCenterDetailDrawer } from './OrderCenterDetailDrawer'
import { OrderCenterSummaryBar } from './OrderCenterSummaryBar'
import { SuperAdminEventReplayPanel } from './SuperAdminEventReplayPanel'

interface OrderCenterWorkbenchProps {
  isSuperAdmin: boolean
}

const PAGE_LIMIT = 25

const KIND_TAB_VALUES: Array<'' | OrderKind> = ['', 'standard', 'custom', 'invoice']

export function OrderCenterWorkbench(props: OrderCenterWorkbenchProps) {
  const { t, locale } = useAdminI18n()
  const isSuperAdmin = props.isSuperAdmin === true
  const [searchParams, setSearchParams] = useSearchParams()

  const kindTabs = useMemo(
    () => [
      { value: '' as '' | OrderKind, label: t('d4u.orderCenter.kindTabs.all') },
      { value: 'standard' as '' | OrderKind, label: t('d4u.orderCenter.kindTabs.standard') },
      { value: 'custom' as '' | OrderKind, label: t('d4u.orderCenter.kindTabs.custom') },
      { value: 'invoice' as '' | OrderKind, label: t('d4u.orderCenter.kindTabs.invoice') },
    ],
    [t]
  )

  const orderKind = KIND_TAB_VALUES.find(value => value === searchParams.get('order_kind')) ?? ''
  const setOrderKind = (kind: '' | OrderKind) => {
    const next = new URLSearchParams(searchParams)
    if (kind) next.set('order_kind', kind)
    else next.delete('order_kind')
    setSearchParams(next, { replace: true })
  }
  const [orderStatus, setOrderStatus] = useState<'' | OrderStatus>('')
  const [paymentStatus, setPaymentStatus] = useState<'' | PaymentStatus>('')
  const [refundStatus, setRefundStatus] = useState<'' | RefundStatus>('')
  const [fulfillmentStatus, setFulfillmentStatus] = useState<'' | FulfillmentStatus>('')
  const [riskStatus, setRiskStatus] = useState<'' | RiskStatus>('')
  const [currencyInput, setCurrencyInput] = useState('')
  const [qInput, setQInput] = useState('')
  const [appliedQ, setAppliedQ] = useState('')
  const [appliedCurrency, setAppliedCurrency] = useState('')
  const [offset, setOffset] = useState(0)

  const [inputError, setInputError] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)
  const [showReplayPanel, setShowReplayPanel] = useState(false)

  const selectedOrderId = searchParams.get('order_id')
  const refreshList = useCallback(() => setRefreshTick(prev => prev + 1), [])

  const setSelectedOrderId = useCallback(
    (nextId: string | null) => {
      setSearchParams(
        prev => {
          const next = new URLSearchParams(prev)
          if (nextId) next.set('order_id', nextId)
          else next.delete('order_id')
          return next
        },
        { replace: false }
      )
    },
    [setSearchParams]
  )

  // Each query (including explicit retries) owns its result, totals and pagination.
  const query = useMemo<OrderListQueryParams>(() => ({
    order_kind: orderKind || undefined,
    order_status: orderStatus || undefined,
    payment_status: paymentStatus || undefined,
    refund_status: refundStatus || undefined,
    fulfillment_status: fulfillmentStatus || undefined,
    risk_status: riskStatus || undefined,
    currency_code: appliedCurrency || undefined,
    q: appliedQ || undefined,
    limit: PAGE_LIMIT,
    offset,
  }), [
    orderKind,
    orderStatus,
    paymentStatus,
    refundStatus,
    fulfillmentStatus,
    riskStatus,
    appliedCurrency,
    appliedQ,
    offset,
    refreshTick,
  ])

  const [result, setResult] = useState<{
    query: OrderListQueryParams
    page: OrderPage | null
    error?: unknown
  } | null>(null)
  useEffect(() => {
    let current = true
    void orderCenterApi.listOrders(query).then(
      page => { if (current) setResult({ query, page }) },
      error => { if (current) setResult({ query, page: null, error }) }
    )
    return () => { current = false }
  }, [query])

  const loading = result?.query !== query
  const page = !loading && !inputError ? result?.page ?? null : null
  const error = inputError ?? (!loading && !page
    ? mapOrderCenterErrorMessage(result?.error, t('d4u.orderCenter.errors.listLoadFailed'), locale)
    : null)

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault()
    const invalidQuery = orderSearchError(qInput, locale)
    if (invalidQuery) {
      setInputError(invalidQuery)
      return
    }
    const cleanQ = qInput.trim()
    const cleanCurrency = currencyInput.trim().toLowerCase()
    if (cleanCurrency && !/^[a-z]{3}$/.test(cleanCurrency)) {
      setInputError(t('d4u.orderCenter.invalidCurrencyError'))
      return
    }
    setInputError(null)
    refreshList()
    setAppliedQ(cleanQ)
    setAppliedCurrency(cleanCurrency)
    setOffset(0)
  }

  const handleResetFilters = () => {
    setOrderKind('')
    setOrderStatus('')
    setPaymentStatus('')
    setRefundStatus('')
    setFulfillmentStatus('')
    setRiskStatus('')
    setCurrencyInput('')
    setQInput('')
    setAppliedQ('')
    setAppliedCurrency('')
    setOffset(0)
    setInputError(null)
  }

  const hasActiveFilters = Boolean(
    orderKind ||
      orderStatus ||
      paymentStatus ||
      refundStatus ||
      fulfillmentStatus ||
      riskStatus ||
      appliedCurrency ||
      appliedQ ||
      inputError
  )

  const handleToggleReviewOnly = () => {
    setRiskStatus(prev => (prev === 'review' ? '' : 'review'))
    setOffset(0)
  }

  const totalCount = page?.count ?? 0
  const rangeStart = page?.orders.length ? page.offset + 1 : 0
  const rangeEnd = page?.orders.length ? Math.min(page.offset + page.orders.length, totalCount) : 0

  return (
    <div className="space-y-5">
      {/* Header Bar */}
      <Container className="p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <Heading level="h1" className="text-xl font-semibold tracking-tight text-ui-fg-base">
                {t('d4u.orderCenter.title')}
              </Heading>
              <Badge color="blue" size="2xsmall">
                {t('d4u.orderCenter.authoritativeBadge')}
              </Badge>
              {isSuperAdmin && (
                <Badge color="purple" size="2xsmall">
                  <ShieldCheck className="mr-1 h-3 w-3" />
                  {t('d4u.orderCenter.superAdminBadge')}
                </Badge>
              )}
            </div>
            <Text size="small" className="mt-1 text-ui-fg-subtle">
              {t('d4u.orderCenter.subtitle')}
            </Text>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isSuperAdmin && (
              <Button
                type="button"
                size="small"
                variant={showReplayPanel ? 'primary' : 'secondary'}
                onClick={() => setShowReplayPanel(prev => !prev)}
              >
                <ShieldCheck />
                {showReplayPanel ? t('d4u.orderCenter.hideReplay') : t('d4u.orderCenter.showReplay')}
              </Button>
            )}
            <Button
              type="button"
              size="small"
              variant="secondary"
              disabled={loading}
              onClick={refreshList}
            >
              <ArrowPath />
              {t('d4u.orderCenter.refreshList')}
            </Button>
          </div>
        </div>
      </Container>

      {/* Super Admin Bounded Event Replay Panel (Strict Super Admin Only) */}
      {isSuperAdmin && showReplayPanel && <SuperAdminEventReplayPanel isSuperAdmin={isSuperAdmin} />}

      {/* Authoritative Currency Totals & Unpriced Summary Bar */}
      <OrderCenterSummaryBar page={page} loading={loading} />

      {/* Filter & Alias Search Toolbar */}
      <Container className="space-y-4 p-4">
        {/* Top Row: Order Kind Tabs + Quick Review Risk Filter */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('d4u.orderCenter.kindFilterAria')}>
            {kindTabs.map(tab => {
              const active = orderKind === tab.value
              return (
                <Button
                  key={tab.value || 'all'}
                  type="button"
                  size="small"
                  variant={active ? 'primary' : 'secondary'}
                  onClick={() => {
                    setOrderKind(tab.value)
                    setOffset(0)
                  }}
                >
                  {tab.label}
                </Button>
              )
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="small"
              variant={riskStatus === 'review' ? 'danger' : 'secondary'}
              onClick={handleToggleReviewOnly}
            >
              <ExclamationCircleSolid />
              {riskStatus === 'review'
                ? t('d4u.orderCenter.reviewOnlyActive')
                : t('d4u.orderCenter.reviewOnlyInactive')}
            </Button>
            {hasActiveFilters && (
              <Button type="button" size="small" variant="transparent" onClick={handleResetFilters}>
                {t('d4u.orderCenter.resetFilters')}
              </Button>
            )}
          </div>
        </div>

        {/* Search & Multi-Dimension Filters */}
        <form onSubmit={handleSearchSubmit} className="space-y-3">
          <div className="flex flex-col gap-2 md:flex-row">
            <div className="relative flex-1">
              <Input
                placeholder={t('d4u.orderCenter.searchPlaceholder')}
                value={qInput}
                onPaste={e => {
                  // A single-line input silently strips newlines before onChange.
                  const raw = e.clipboardData.getData('text')
                  if (/[\r\n]/.test(raw)) {
                    e.preventDefault()
                    setQInput(raw)
                    setInputError(orderSearchError(raw, locale))
                  }
                }}
                onChange={e => setQInput(e.target.value)}
                aria-label={t('d4u.orderCenter.searchAria')}
              />
            </div>
            <div className="w-full md:w-36">
              <Input
                placeholder={t('d4u.orderCenter.currencyPlaceholder')}
                maxLength={3}
                value={currencyInput}
                onChange={e => setCurrencyInput(e.target.value)}
                aria-label={t('d4u.orderCenter.currencyAria')}
              />
            </div>
            <Button type="submit" size="small" variant="primary">
              <MagnifyingGlass />
              {t('d4u.orderCenter.searchButton')}
            </Button>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
            {/* Radix caches native option text by value. Remount controlled selects on language changes. */}
            <Select
              key={'orderStatus-' + locale}
              value={orderStatus || 'all'}
              onValueChange={v => {
                setOrderStatus(v === 'all' ? '' : (v as OrderStatus))
                setOffset(0)
              }}
            >
              <Select.Trigger aria-label={t('d4u.orderCenter.filters.orderStatusAria')}>
                <Select.Value placeholder={t('d4u.orderCenter.filters.orderStatusPlaceholder')} />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="all">{t('d4u.orderCenter.filters.allOrderStatus')}</Select.Item>
                {ORDER_FILTER_VALUES.order_status.map(st => (
                  <Select.Item key={st} value={st}>
                    {t('d4u.orderCenter.filters.orderStatusPrefix', { label: getOrderStatusLabel(st, locale) })}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>

            <Select
              key={'paymentStatus-' + locale}
              value={paymentStatus || 'all'}
              onValueChange={v => {
                setPaymentStatus(v === 'all' ? '' : (v as PaymentStatus))
                setOffset(0)
              }}
            >
              <Select.Trigger aria-label={t('d4u.orderCenter.filters.paymentStatusAria')}>
                <Select.Value placeholder={t('d4u.orderCenter.filters.paymentStatusPlaceholder')} />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="all">{t('d4u.orderCenter.filters.allPaymentStatus')}</Select.Item>
                {ORDER_FILTER_VALUES.payment_status.map(st => (
                  <Select.Item key={st} value={st}>
                    {t('d4u.orderCenter.filters.paymentStatusPrefix', { label: getPaymentStatusLabel(st, locale) })}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>

            <Select
              key={'refundStatus-' + locale}
              value={refundStatus || 'all'}
              onValueChange={v => {
                setRefundStatus(v === 'all' ? '' : (v as RefundStatus))
                setOffset(0)
              }}
            >
              <Select.Trigger aria-label={t('d4u.orderCenter.filters.refundStatusAria')}>
                <Select.Value placeholder={t('d4u.orderCenter.filters.refundStatusPlaceholder')} />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="all">{t('d4u.orderCenter.filters.allRefundStatus')}</Select.Item>
                {ORDER_FILTER_VALUES.refund_status.map(st => (
                  <Select.Item key={st} value={st}>
                    {t('d4u.orderCenter.filters.refundStatusPrefix', { label: getRefundStatusLabel(st, locale) })}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>

            <Select
              key={'fulfillmentStatus-' + locale}
              value={fulfillmentStatus || 'all'}
              onValueChange={v => {
                setFulfillmentStatus(v === 'all' ? '' : (v as FulfillmentStatus))
                setOffset(0)
              }}
            >
              <Select.Trigger aria-label={t('d4u.orderCenter.filters.fulfillmentStatusAria')}>
                <Select.Value placeholder={t('d4u.orderCenter.filters.fulfillmentStatusPlaceholder')} />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="all">{t('d4u.orderCenter.filters.allFulfillmentStatus')}</Select.Item>
                {ORDER_FILTER_VALUES.fulfillment_status.map(st => (
                  <Select.Item key={st} value={st}>
                    {t('d4u.orderCenter.filters.fulfillmentStatusPrefix', { label: getFulfillmentStatusLabel(st, locale) })}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>

            <Select
              key={'riskStatus-' + locale}
              value={riskStatus || 'all'}
              onValueChange={v => {
                setRiskStatus(v === 'all' ? '' : (v as RiskStatus))
                setOffset(0)
              }}
            >
              <Select.Trigger aria-label={t('d4u.orderCenter.filters.riskStatusAria')}>
                <Select.Value placeholder={t('d4u.orderCenter.filters.riskStatusPlaceholder')} />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="all">{t('d4u.orderCenter.filters.allRiskStatus')}</Select.Item>
                {ORDER_FILTER_VALUES.risk_status.map(st => (
                  <Select.Item key={st} value={st}>
                    {t('d4u.orderCenter.filters.riskStatusPrefix', { label: getRiskStatusLabel(st, locale) })}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>
          </div>
        </form>

        {error && <Alert variant="error">{error}</Alert>}

        {page && query.q && page.count > 1 && (
          <Alert variant="info">
            <div className="flex items-center gap-1.5 text-xs">
              <Funnel className="h-4 w-4 shrink-0" />
              <span>
                {t('d4u.orderCenter.aliasMultiHit', {
                  query: query.q,
                  count: page.count,
                  shown: page.orders.length,
                })}
              </span>
            </div>
          </Alert>
        )}
      </Container>

      {/* Orders Table */}
      <Container className="overflow-hidden p-0">
        {loading && !page ? (
          <div className="space-y-3 p-5">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : !page ? null : page.orders.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
            <Text size="small" weight="plus" className="text-ui-fg-base">
              {t('d4u.orderCenter.emptyTitle')}
            </Text>
            <Text size="xsmall" className="text-ui-fg-subtle">
              {t('d4u.orderCenter.emptySubtitle')}
            </Text>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>{t('d4u.orderCenter.table.colOrder')}</Table.HeaderCell>
                  <Table.HeaderCell>{t('d4u.orderCenter.table.colStates')}</Table.HeaderCell>
                  <Table.HeaderCell>{t('d4u.orderCenter.table.colRisk')}</Table.HeaderCell>
                  <Table.HeaderCell>{t('d4u.orderCenter.table.colAmounts')}</Table.HeaderCell>
                  <Table.HeaderCell>{t('d4u.orderCenter.table.colActionsCount')}</Table.HeaderCell>
                  <Table.HeaderCell>{t('d4u.orderCenter.table.colTimestamps')}</Table.HeaderCell>
                  <Table.HeaderCell className="text-right">{t('d4u.orderCenter.table.colActions')}</Table.HeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {page.orders.map(order => {
                  const amounts = formatOrderAmountsSummary(
                    order.amounts,
                    order.currency_code,
                    order.minor_digits,
                    locale
                  )
                  const staffAllowedCount = order.allowed_actions.filter(a => a !== 'pay').length
                  return (
                    <Table.Row
                      key={order.order_id}
                      className={clx(
                        'cursor-pointer transition-colors hover:bg-ui-bg-subtle/60',
                        selectedOrderId === order.order_id && 'bg-ui-bg-subtle'
                      )}
                      onClick={() => setSelectedOrderId(order.order_id)}
                    >
                      <Table.Cell className="py-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-sm font-semibold text-ui-fg-base">
                            {order.order_no}
                          </span>
                          <Badge color={ORDER_KIND_META[order.order_kind].color} size="2xsmall">
                            {getOrderKindLabel(order.order_kind, locale)}
                          </Badge>
                          {order.custom_stage !== null && (
                            <Badge color="grey" size="2xsmall">
                              S{order.custom_stage}
                            </Badge>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-ui-fg-muted">
                          <span className="font-mono">{order.order_id}</span>
                          <span>·</span>
                          <span>{getOrderSourceLabel(order.source, locale)}</span>
                        </div>
                      </Table.Cell>

                      <Table.Cell className="py-3">
                        <div className="flex flex-wrap gap-1.5">
                          <StatusBadge color={ORDER_STATUS_META[order.order_status].color}>
                            {getOrderStatusLabel(order.order_status, locale)}
                          </StatusBadge>
                          <StatusBadge color={PAYMENT_STATUS_META[order.payment_status].color}>
                            {getPaymentStatusLabel(order.payment_status, locale)}
                          </StatusBadge>
                          <StatusBadge color={REFUND_STATUS_META[order.refund_status].color}>
                            {getRefundStatusLabel(order.refund_status, locale)}
                          </StatusBadge>
                          <StatusBadge
                            color={FULFILLMENT_STATUS_META[order.fulfillment_status].color}
                          >
                            {getFulfillmentStatusLabel(order.fulfillment_status, locale)}
                          </StatusBadge>
                        </div>
                      </Table.Cell>

                      <Table.Cell className="py-3">
                        <Badge color={RISK_STATUS_META[order.risk_status].color} size="2xsmall">
                          {getRiskStatusLabel(order.risk_status, locale)}
                        </Badge>
                      </Table.Cell>

                      <Table.Cell className="py-3">
                        {!amounts.priced ? (
                          <div className="space-y-0.5">
                            <Badge color="orange" size="2xsmall">
                              {t('d4u.orderCenter.unpriced')}
                            </Badge>
                            <div className="text-[11px] text-ui-fg-muted">
                              {t('d4u.orderCenter.table.unpricedNullHint')}
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-0.5 text-xs tabular-nums">
                            <div className="font-medium text-ui-fg-base">
                              {t('d4u.orderCenter.table.totalLabel', { amount: amounts.total })}
                            </div>
                            <div className="text-ui-fg-subtle">
                              {t('d4u.orderCenter.table.netLabel', { amount: amounts.net })}
                            </div>
                            {(order.amounts?.due_minor ?? 0) > 0 && (
                              <div className="font-medium text-amber-700">
                                {t('d4u.orderCenter.table.dueLabel', { amount: amounts.due })}
                              </div>
                            )}
                            {(order.amounts?.overpaid_minor ?? 0) > 0 && (
                              <div className="font-medium text-purple-700">
                                {t('d4u.orderCenter.table.overpaidLabel', { amount: amounts.overpaid })}
                              </div>
                            )}
                          </div>
                        )}
                      </Table.Cell>

                      <Table.Cell className="py-3">
                        <Badge
                          color={staffAllowedCount > 0 ? 'green' : 'grey'}
                          size="2xsmall"
                          className="tabular-nums"
                        >
                          {t('d4u.orderCenter.table.actionsAvailable', { count: staffAllowedCount })}
                        </Badge>
                      </Table.Cell>

                      <Table.Cell className="py-3 text-xs text-ui-fg-subtle tabular-nums">
                        <div>
                          {t('d4u.orderCenter.table.createdShort', {
                            value: formatOrderDateTime(order.created_at, locale),
                          })}
                        </div>
                        <div className="text-[11px] text-ui-fg-muted">
                          {t('d4u.orderCenter.table.updatedShort', {
                            value: formatOrderDateTime(order.updated_at, locale),
                          })}
                        </div>
                      </Table.Cell>

                      <Table.Cell className="py-3 text-right">
                        <Button
                          type="button"
                          size="small"
                          variant="secondary"
                          onClick={e => {
                            e.stopPropagation()
                            setSelectedOrderId(order.order_id)
                          }}
                        >
                          {t('d4u.orderCenter.table.detailAction')}
                        </Button>
                      </Table.Cell>
                    </Table.Row>
                  )
                })}
              </Table.Body>
            </Table>
          </div>
        )}

        {/* Pagination Footer */}
        {page && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ui-border-base px-4 py-3 text-xs text-ui-fg-subtle">
            <div className="tabular-nums">
              {t('d4u.orderCenter.table.pagination', {
                start: rangeStart,
                end: rangeEnd,
                total: totalCount,
                limit: page.limit,
              })}
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={page.offset === 0}
                onClick={() => setOffset(Math.max(0, page.offset - page.limit))}
              >
                {t('d4u.common.previous')}
              </Button>
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={page.offset + page.limit >= totalCount || page.offset + page.limit > MAX_ORDER_OFFSET}
                onClick={() => setOffset(page.offset + page.limit)}
              >
                {t('d4u.common.next')}
              </Button>
            </div>
          </div>
        )}
      </Container>

      {/* Authoritative Detail & Server-Driven Action Drawer */}
      {!isOrderAccessError(result?.error) && (
        <OrderCenterDetailDrawer
          orderId={selectedOrderId}
          onClose={() => setSelectedOrderId(null)}
          onOrderMutated={refreshList}
        />
      )}
    </div>
  )
}
