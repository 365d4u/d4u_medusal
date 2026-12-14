import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Alert,
  Badge,
  Button,
  Container,
  Heading,
  Input,
  Select,
  StatusBadge,
  Table,
  Text,
  clx,
} from '@medusajs/ui'
import { ArrowPath, Funnel, MagnifyingGlass } from '@medusajs/icons'
import {
  customOrdersApi,
  formatDateTime,
  formatMoney,
  getOrderStatusMeta,
  getStageLabel,
  type CustomOrderDbStatus,
  type CustomOrderRecord,
} from '../../lib/custom-orders-api'
import { translateAdmin, useAdminI18n } from '../../lib/admin-i18n'

interface OrdersFulfillmentTabProps {
  refreshToken: number
  onSelectOrder: (orderId: string) => void
}

const PAGE_LIMIT = 20

function StageProgressDots({ order }: { order: CustomOrderRecord }) {
  const { t, locale } = useAdminI18n()
  const unlockedStage =
    order.status === 'shipped' || order.status === 'completed'
      ? 4
      : order.status === 'active' && order.stage_started
        ? order.current_stage
        : 0
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5">
        {([1, 2, 3, 4] as const).map(stageNo => {
          const reached = unlockedStage >= stageNo
          const isCurrent = order.status === 'active' && order.stage_started && order.current_stage === stageNo
          return (
            <div key={stageNo} className="flex items-center gap-1">
              <span
                title={getStageLabel(stageNo, true, locale)}
                className={clx(
                  'inline-flex h-5 w-5 items-center justify-center rounded-full text-[10px] font-semibold tabular-nums',
                  order.status === 'cancelled'
                    ? 'bg-ui-bg-subtle text-ui-fg-muted'
                    : isCurrent
                      ? 'bg-ui-fg-base text-ui-fg-on-color ring-2 ring-ui-border-interactive/40'
                      : reached
                        ? 'bg-emerald-600 text-white'
                        : 'border border-ui-border-base bg-ui-bg-base text-ui-fg-muted'
                )}
              >
                {stageNo}
              </span>
              {stageNo < 4 && (
                <span
                  className={clx(
                    'h-0.5 w-2.5 rounded-full',
                    reached && unlockedStage > stageNo ? 'bg-emerald-600' : 'bg-ui-border-base'
                  )}
                />
              )}
            </div>
          )
        })}
      </div>
      <span className="text-[11px] text-ui-fg-subtle">
        {order.status === 'draft'
          ? t('d4u.customOrders.fulfillment.dotsDraft')
          : order.status === 'cancelled'
            ? t('d4u.customOrders.fulfillment.dotsCancelled')
            : order.status === 'shipped'
              ? t('d4u.customOrders.fulfillment.dotsShipped')
              : order.status === 'completed'
                ? t('d4u.customOrders.fulfillment.dotsCompleted')
                : order.stage_started
                  ? t('d4u.customOrders.fulfillment.dotsStage', {
                      stage: order.current_stage,
                      label: getStageLabel(order.current_stage, false, locale),
                    })
                  : t('d4u.customOrders.fulfillment.dotsPendingStart')}
      </span>
    </div>
  )
}

export function OrdersFulfillmentTab({
  refreshToken,
  onSelectOrder,
}: OrdersFulfillmentTabProps) {
  const { t, locale } = useAdminI18n()
  const [statusFilter, setStatusFilter] = useState<'all' | CustomOrderDbStatus>('all')
  const [emailInput, setEmailInput] = useState('')
  const [bundleInput, setBundleInput] = useState('')
  const [appliedFilters, setAppliedFilters] = useState<{
    status: 'all' | CustomOrderDbStatus
    customer_email: string
    bundle_group_no: string
  }>({
    status: 'all',
    customer_email: '',
    bundle_group_no: '',
  })

  const [offset, setOffset] = useState(0)
  const [orders, setOrders] = useState<CustomOrderRecord[]>([])
  const [count, setCount] = useState(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const reqSeqRef = useRef(0)

  const loadOrders = useCallback(async () => {
    const seq = ++reqSeqRef.current
    setLoading(true)
    setError(null)
    try {
      const res = await customOrdersApi.listOrders({
        status: appliedFilters.status === 'all' ? undefined : appliedFilters.status,
        customer_email: appliedFilters.customer_email || undefined,
        bundle_group_no: appliedFilters.bundle_group_no || undefined,
        limit: PAGE_LIMIT,
        offset,
      })
      if (seq !== reqSeqRef.current) return
      setOrders(res.orders)
      setCount(res.count)
    } catch (err) {
      if (seq !== reqSeqRef.current) return
      setError(err instanceof Error ? err.message : translateAdmin('d4u.customOrders.fulfillment.loadFailed'))
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false)
      }
    }
  }, [appliedFilters, offset])

  useEffect(() => {
    void loadOrders()
    return () => {
      reqSeqRef.current += 1
    }
  }, [loadOrders, refreshToken])

  const handleApplyFilters = (e: FormEvent) => {
    e.preventDefault()
    setOffset(0)
    setAppliedFilters({
      status: statusFilter,
      customer_email: emailInput.trim().toLowerCase(),
      bundle_group_no: bundleInput.trim(),
    })
  }

  const handleReset = () => {
    setStatusFilter('all')
    setEmailInput('')
    setBundleInput('')
    setOffset(0)
    setAppliedFilters({ status: 'all', customer_email: '', bundle_group_no: '' })
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Filter Toolbar */}
      <Container className="p-5">
        <form
          onSubmit={handleApplyFilters}
          className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-[180px_minmax(0,1fr)_minmax(0,220px)_auto] lg:items-end"
        >
          <div>
            <Text size="xsmall" weight="plus" className="mb-1.5 text-ui-fg-subtle">
              {t('d4u.customOrders.fulfillment.filterStatus')}
            </Text>
            <Select
              key={'statusFilter-' + locale}
              value={statusFilter}
              onValueChange={v => {
                const next = v as 'all' | CustomOrderDbStatus
                setStatusFilter(next)
                setOffset(0)
                setAppliedFilters(prev => ({ ...prev, status: next }))
              }}
            >
              <Select.Trigger>
                <Select.Value />
              </Select.Trigger>
              <Select.Content>
                <Select.Item value="all">{t('d4u.customOrders.fulfillment.allStatuses')}</Select.Item>
                <Select.Item value="draft">{t('d4u.customOrders.fulfillment.statusDraft')}</Select.Item>
                <Select.Item value="active">{t('d4u.customOrders.fulfillment.statusActive')}</Select.Item>
                <Select.Item value="shipped">{t('d4u.customOrders.fulfillment.statusShipped')}</Select.Item>
                <Select.Item value="completed">{t('d4u.customOrders.fulfillment.statusCompleted')}</Select.Item>
                <Select.Item value="cancelled">{t('d4u.customOrders.fulfillment.statusCancelled')}</Select.Item>
              </Select.Content>
            </Select>
          </div>

          <div>
            <Text size="xsmall" weight="plus" className="mb-1.5 text-ui-fg-subtle">
              {t('d4u.customOrders.fulfillment.filterEmail')}
            </Text>
            <Input
              type="text"
              placeholder="vip@example.com"
              value={emailInput}
              onChange={e => setEmailInput(e.target.value)}
            />
          </div>

          <div>
            <Text size="xsmall" weight="plus" className="mb-1.5 text-ui-fg-subtle">
              {t('d4u.customOrders.fulfillment.filterBundle')}
            </Text>
            <Input
              type="text"
              placeholder={t('d4u.customOrders.fulfillment.bundlePlaceholder')}
              value={bundleInput}
              onChange={e => setBundleInput(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="primary" isLoading={loading}>
              <MagnifyingGlass />
              {t('d4u.customOrders.fulfillment.applyFilter')}
            </Button>
            <Button type="button" variant="secondary" disabled={loading} onClick={handleReset}>
              <Funnel />
              {t('d4u.customOrders.fulfillment.resetFilter')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={loading}
              onClick={() => void loadOrders()}
            >
              <ArrowPath />
              {t('d4u.common.refresh')}
            </Button>
          </div>
        </form>
      </Container>

      {error && (
        <Alert variant="error" dismissible>
          {error}
        </Alert>
      )}

      {/* Orders Table */}
      <Container className="p-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ui-border-base px-5 py-4">
          <div>
            <Heading level="h2" className="text-base font-semibold text-ui-fg-base">
              {t('d4u.customOrders.fulfillment.poolTitle')}
            </Heading>
            <Text size="small" className="mt-0.5 text-ui-fg-subtle">
              {t('d4u.customOrders.fulfillment.poolSubtitle')}
            </Text>
          </div>
          <Badge color="grey" size="2xsmall">
            {t('d4u.customOrders.fulfillment.totalCount', { count })}
          </Badge>
        </div>

        {loading && orders.length === 0 ? (
          <div className="p-10 text-center text-sm text-ui-fg-subtle">
            {t('d4u.customOrders.fulfillment.loading')}
          </div>
        ) : orders.length === 0 ? (
          <div className="p-12 text-center text-sm text-ui-fg-subtle">
            {t('d4u.customOrders.fulfillment.empty')}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <Table>
                <Table.Header>
                  <Table.Row>
                    <Table.HeaderCell>{t('d4u.customOrders.fulfillment.colOrder')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.fulfillment.colEmail')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.fulfillment.colStages')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.fulfillment.colPayment')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.fulfillment.colStatus')}</Table.HeaderCell>
                    <Table.HeaderCell>{t('d4u.customOrders.fulfillment.colUpdated')}</Table.HeaderCell>
                  </Table.Row>
                </Table.Header>
                <Table.Body>
                  {orders.map(order => {
                    const statusMeta = getOrderStatusMeta(order, locale)
                    const grandTotal = order.product_total_cents + order.shipping_fee_cents
                    const netPaid = Math.max(0, order.paid_total_cents - order.refunded_total_cents)
                    const isSettled = grandTotal > 0 && netPaid >= grandTotal
                    const rawPct = grandTotal > 0 ? (netPaid / grandTotal) * 100 : 0
                    const displayPct = isSettled
                      ? 100
                      : Math.min(99.9, Math.max(0, Math.floor(rawPct * 10) / 10))
                    const pctLabel = isSettled
                      ? '100%'
                      : Number.isInteger(displayPct)
                        ? `${displayPct}%`
                        : `${displayPct.toFixed(1)}%`
                    return (
                      <Table.Row
                        key={order.id}
                        className="cursor-pointer hover:bg-ui-bg-subtle/70"
                        onClick={() => onSelectOrder(order.id)}
                      >
                        <Table.Cell>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-xs font-semibold text-ui-fg-base">
                              {order.order_no}
                            </span>
                            {order.bundle_group_no && (
                              <Badge color="purple" size="2xsmall">
                                {t('d4u.customOrders.fulfillment.bundleBadge', {
                                  code: order.bundle_group_no,
                                })}
                              </Badge>
                            )}
                            {order.medusa_order_id && (
                              <Badge color="blue" size="2xsmall">
                                {t('d4u.customOrders.fulfillment.promotedBadge')}
                              </Badge>
                            )}
                          </div>
                          <div className="mt-1 max-w-[260px] truncate text-xs font-medium text-ui-fg-base">
                            {order.title}
                          </div>
                          <div className="text-[11px] text-ui-fg-muted">SKU: {order.sku}</div>
                        </Table.Cell>

                        <Table.Cell className="text-xs text-ui-fg-base">
                          {order.customer_email}
                        </Table.Cell>

                        <Table.Cell>
                          <StageProgressDots order={order} />
                        </Table.Cell>

                        <Table.Cell>
                          <div className="min-w-[160px] space-y-1">
                            <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                              <span className="font-semibold text-ui-fg-base">
                                {formatMoney(netPaid, order.currency_code)}
                              </span>
                              <span className="text-ui-fg-muted">
                                / {formatMoney(grandTotal, order.currency_code)}
                              </span>
                            </div>
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-ui-bg-switch-off">
                              <div
                                className={clx(
                                  'h-full rounded-full',
                                  isSettled ? 'bg-emerald-600' : 'bg-ui-fg-base'
                                )}
                                style={{ width: `${displayPct}%` }}
                              />
                            </div>
                            <div className="flex items-center justify-between text-[11px] tabular-nums text-ui-fg-muted">
                              <span className={isSettled ? 'font-medium text-emerald-700' : undefined}>
                                {pctLabel}
                              </span>
                              {order.refunded_total_cents > 0 && (
                                <span className="text-amber-700">
                                  {t('d4u.customOrders.fulfillment.refundedShort', {
                                    amount: formatMoney(
                                      order.refunded_total_cents,
                                      order.currency_code
                                    ),
                                  })}
                                </span>
                              )}
                            </div>
                          </div>
                        </Table.Cell>

                        <Table.Cell>
                          <div className="space-y-1">
                            <StatusBadge color={statusMeta.color}>{statusMeta.label}</StatusBadge>
                            {(order.status === 'shipped' || order.status === 'completed') &&
                              (order.shipping_carrier || order.tracking_number) && (
                                <div
                                  className="max-w-[180px] truncate font-mono text-[11px] text-ui-fg-muted"
                                  title={[order.shipping_carrier, order.tracking_number]
                                    .filter(Boolean)
                                    .join(' · ')}
                                >
                                  {[order.shipping_carrier, order.tracking_number]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </div>
                              )}
                          </div>
                        </Table.Cell>

                        <Table.Cell className="text-xs text-ui-fg-subtle">
                          {formatDateTime(order.updated_at, locale)}
                        </Table.Cell>
                      </Table.Row>
                    )
                  })}
                </Table.Body>
              </Table>
            </div>
          </>
        )}

        {(count > PAGE_LIMIT || offset > 0) && (
          <div className="flex items-center justify-between border-t border-ui-border-base px-5 py-3 text-xs text-ui-fg-subtle">
            <span>
              {orders.length > 0
                ? t('d4u.customOrders.fulfillment.pagination', {
                    start: offset + 1,
                    end: Math.min(offset + orders.length, count),
                    total: count,
                  })
                : t('d4u.customOrders.fulfillment.paginationEmpty', { total: count })}
            </span>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={offset === 0 || loading}
                onClick={() => setOffset(prev => Math.max(0, prev - PAGE_LIMIT))}
              >
                {t('d4u.common.previous')}
              </Button>
              <Button
                type="button"
                size="small"
                variant="secondary"
                disabled={offset + PAGE_LIMIT >= count || loading}
                onClick={() => setOffset(prev => prev + PAGE_LIMIT)}
              >
                {t('d4u.common.next')}
              </Button>
            </div>
          </div>
        )}
      </Container>
    </div>
  )
}
