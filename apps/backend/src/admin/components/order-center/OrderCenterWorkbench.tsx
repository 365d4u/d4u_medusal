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
import {
  FULFILLMENT_STATUS_META,
  MAX_ORDER_OFFSET,
  ORDER_FILTER_VALUES,
  ORDER_KIND_META,
  ORDER_SOURCE_LABELS,
  ORDER_STATUS_META,
  PAYMENT_STATUS_META,
  REFUND_STATUS_META,
  RISK_STATUS_META,
  formatOrderAmountsSummary,
  formatOrderDateTime,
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

const KIND_TABS: Array<{ value: '' | OrderKind; label: string }> = [
  { value: '', label: '全部订单 (All)' },
  { value: 'standard', label: '标品单 (Standard)' },
  { value: 'custom', label: '定制单 (Custom)' },
  { value: 'invoice', label: '人工账单 (Invoice)' },
]

export function OrderCenterWorkbench(props: OrderCenterWorkbenchProps) {
  const isSuperAdmin = props.isSuperAdmin === true
  const [searchParams, setSearchParams] = useSearchParams()

  const orderKind = KIND_TABS.find(tab => tab.value === searchParams.get('order_kind'))?.value ?? ''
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
    ? mapOrderCenterErrorMessage(result?.error, '无法加载统一订单中心列表')
    : null)

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault()
    const invalidQuery = orderSearchError(qInput)
    if (invalidQuery) {
      setInputError(invalidQuery)
      return
    }
    const cleanQ = qInput.trim()
    const cleanCurrency = currencyInput.trim().toLowerCase()
    if (cleanCurrency && !/^[a-z]{3}$/.test(cleanCurrency)) {
      setInputError('币种筛选须为 3 位 ISO 字母代码（如 usd、cad、eur），或留空。')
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
                统一订单中心 · Order Center
              </Heading>
              <Badge color="blue" size="2xsmall">
                权威单源 · Server-Driven Actions
              </Badge>
              {isSuperAdmin && (
                <Badge color="purple" size="2xsmall">
                  <ShieldCheck className="mr-1 h-3 w-3" />
                  超级管理员
                </Badge>
              )}
            </div>
            <Text size="small" className="mt-1 text-ui-fg-subtle">
              统一检索标品单、定制单与过渡账单；独立四态展示、精确安全整数账目汇总与服务端驱动动作工作台。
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
                {showReplayPanel ? '收起事件受控重放' : '超管：单事件受控重放'}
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
              刷新列表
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
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="订单类型筛选">
            {KIND_TABS.map(tab => {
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
              {riskStatus === 'review' ? '仅看「待核单」中（点击取消）' : '一键筛出待核单'}
            </Button>
            {hasActiveFilters && (
              <Button type="button" size="small" variant="transparent" onClick={handleResetFilters}>
                清空筛选
              </Button>
            )}
          </div>
        </div>

        {/* Search & Multi-Dimension Filters */}
        <form onSubmit={handleSearchSubmit} className="space-y-3">
          <div className="flex flex-col gap-2 md:flex-row">
            <div className="relative flex-1">
              <Input
                placeholder="精确搜索：原生订单 ID / 主单号 (#1001, INV-1002, CO-...) / 原生展示号 / 定制 ID / cd_no"
                value={qInput}
                onPaste={e => {
                  // A single-line input silently strips newlines before onChange.
                  const raw = e.clipboardData.getData('text')
                  if (/[\r\n]/.test(raw)) {
                    e.preventDefault()
                    setQInput(raw)
                    setInputError(orderSearchError(raw))
                  }
                }}
                onChange={e => setQInput(e.target.value)}
                aria-label="多编号别名检索"
              />
            </div>
            <div className="w-full md:w-36">
              <Input
                placeholder="币种 (如 usd)"
                maxLength={3}
                value={currencyInput}
                onChange={e => setCurrencyInput(e.target.value)}
                aria-label="币种过滤"
              />
            </div>
            <Button type="submit" size="small" variant="primary">
              <MagnifyingGlass />
              精确查询
            </Button>
          </div>

          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
            <Select
              value={orderStatus || 'all'}
              onValueChange={v => {
                setOrderStatus(v === 'all' ? '' : (v as OrderStatus))
                setOffset(0)
              }}
            >
              <Select.Trigger aria-label="订单态筛选">
                <Select.Value placeholder="订单态" />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="all">全部订单态</Select.Item>
                {ORDER_FILTER_VALUES.order_status.map(st => (
                  <Select.Item key={st} value={st}>
                    订单：{ORDER_STATUS_META[st].label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>

            <Select
              value={paymentStatus || 'all'}
              onValueChange={v => {
                setPaymentStatus(v === 'all' ? '' : (v as PaymentStatus))
                setOffset(0)
              }}
            >
              <Select.Trigger aria-label="支付态筛选">
                <Select.Value placeholder="支付态" />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="all">全部支付态</Select.Item>
                {ORDER_FILTER_VALUES.payment_status.map(st => (
                  <Select.Item key={st} value={st}>
                    支付：{PAYMENT_STATUS_META[st].label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>

            <Select
              value={refundStatus || 'all'}
              onValueChange={v => {
                setRefundStatus(v === 'all' ? '' : (v as RefundStatus))
                setOffset(0)
              }}
            >
              <Select.Trigger aria-label="退款态筛选">
                <Select.Value placeholder="退款态" />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="all">全部退款态</Select.Item>
                {ORDER_FILTER_VALUES.refund_status.map(st => (
                  <Select.Item key={st} value={st}>
                    退款：{REFUND_STATUS_META[st].label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>

            <Select
              value={fulfillmentStatus || 'all'}
              onValueChange={v => {
                setFulfillmentStatus(v === 'all' ? '' : (v as FulfillmentStatus))
                setOffset(0)
              }}
            >
              <Select.Trigger aria-label="履约态筛选">
                <Select.Value placeholder="履约态" />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="all">全部履约态</Select.Item>
                {ORDER_FILTER_VALUES.fulfillment_status.map(st => (
                  <Select.Item key={st} value={st}>
                    履约：{FULFILLMENT_STATUS_META[st].label}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select>

            <Select
              value={riskStatus || 'all'}
              onValueChange={v => {
                setRiskStatus(v === 'all' ? '' : (v as RiskStatus))
                setOffset(0)
              }}
            >
              <Select.Trigger aria-label="风险态筛选">
                <Select.Value placeholder="风险态" />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="all">全部风险态</Select.Item>
                {ORDER_FILTER_VALUES.risk_status.map(st => (
                  <Select.Item key={st} value={st}>
                    风险：{RISK_STATUS_META[st].label}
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
              别名检索「<span className="font-mono font-semibold">{query.q}</span>」命中{' '}
              <span className="font-semibold">{page.count}</span>{' '}
              笔授权候选订单，本页显示 {page.orders.length} 笔。请核对原生订单 ID 后打开详情。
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
              未找到匹配的统一订单记录
            </Text>
            <Text size="xsmall" className="text-ui-fg-subtle">
              请尝试切换筛选条件或核对精确编号（历史 WooCommerce 订单请切换至顶部「历史与原版订单管理」视图查看）。
            </Text>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>主单号 / 类型 / 原生 ID</Table.HeaderCell>
                  <Table.HeaderCell>独立四态（订单 / 支付 / 退款 / 履约）</Table.HeaderCell>
                  <Table.HeaderCell>风险态</Table.HeaderCell>
                  <Table.HeaderCell>应收 / 净收 / 差额</Table.HeaderCell>
                  <Table.HeaderCell>可执行动作</Table.HeaderCell>
                  <Table.HeaderCell>创建 / 更新 (UTC+8)</Table.HeaderCell>
                  <Table.HeaderCell className="text-right">操作</Table.HeaderCell>
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {page.orders.map(order => {
                  const amounts = formatOrderAmountsSummary(
                    order.amounts,
                    order.currency_code,
                    order.minor_digits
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
                            {ORDER_KIND_META[order.order_kind].label}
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
                          <span>{ORDER_SOURCE_LABELS[order.source]}</span>
                        </div>
                      </Table.Cell>

                      <Table.Cell className="py-3">
                        <div className="flex flex-wrap gap-1.5">
                          <StatusBadge color={ORDER_STATUS_META[order.order_status].color}>
                            {ORDER_STATUS_META[order.order_status].label}
                          </StatusBadge>
                          <StatusBadge color={PAYMENT_STATUS_META[order.payment_status].color}>
                            {PAYMENT_STATUS_META[order.payment_status].label}
                          </StatusBadge>
                          <StatusBadge color={REFUND_STATUS_META[order.refund_status].color}>
                            {REFUND_STATUS_META[order.refund_status].label}
                          </StatusBadge>
                          <StatusBadge
                            color={FULFILLMENT_STATUS_META[order.fulfillment_status].color}
                          >
                            {FULFILLMENT_STATUS_META[order.fulfillment_status].label}
                          </StatusBadge>
                        </div>
                      </Table.Cell>

                      <Table.Cell className="py-3">
                        <Badge color={RISK_STATUS_META[order.risk_status].color} size="2xsmall">
                          {RISK_STATUS_META[order.risk_status].label}
                        </Badge>
                      </Table.Cell>

                      <Table.Cell className="py-3">
                        {!amounts.priced ? (
                          <div className="space-y-0.5">
                            <Badge color="orange" size="2xsmall">
                              金额待核
                            </Badge>
                            <div className="text-[11px] text-ui-fg-muted">
                              amounts = null（不计为 0）
                            </div>
                          </div>
                        ) : (
                          <div className="space-y-0.5 text-xs tabular-nums">
                            <div className="font-medium text-ui-fg-base">应收：{amounts.total}</div>
                            <div className="text-ui-fg-subtle">净收：{amounts.net}</div>
                            {(order.amounts?.due_minor ?? 0) > 0 && (
                              <div className="font-medium text-amber-700">待收：{amounts.due}</div>
                            )}
                            {(order.amounts?.overpaid_minor ?? 0) > 0 && (
                              <div className="font-medium text-purple-700">
                                超收：{amounts.overpaid}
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
                          {staffAllowedCount} 项可用
                        </Badge>
                      </Table.Cell>

                      <Table.Cell className="py-3 text-xs text-ui-fg-subtle tabular-nums">
                        <div>建：{formatOrderDateTime(order.created_at)}</div>
                        <div className="text-[11px] text-ui-fg-muted">
                          更：{formatOrderDateTime(order.updated_at)}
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
                          详情 / 动作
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
              显示第 {rangeStart} - {rangeEnd} 条，共 {totalCount} 条（每页 {page.limit} 条）
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={page.offset === 0}
                onClick={() => setOffset(Math.max(0, page.offset - page.limit))}
              >
                上一页
              </Button>
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={page.offset + page.limit >= totalCount || page.offset + page.limit > MAX_ORDER_OFFSET}
                onClick={() => setOffset(page.offset + page.limit)}
              >
                下一页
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
