import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  Alert,
  Badge,
  Button,
  Container,
  Input,
  Label,
  Select,
  Skeleton,
  StatusBadge,
  Table,
  Text,
  toast,
} from '@medusajs/ui'
import {
  ArrowPath,
  Check,
  Eye,
  Funnel,
  MagnifyingGlass,
  ShieldCheck,
  SquareTwoStack,
  XMark,
} from '@medusajs/icons'
import { translateAdmin, useAdminI18n } from '../../lib/admin-i18n'
import {
  DEFAULT_TRACKING_PAGE_LIMIT,
  TRACKING_EVENTS,
  TRACKING_ORDER_TYPES,
  TRACKING_ORDER_TYPE_COLOR,
  TRACKING_SOURCE_COLOR,
  TRACKING_STATUSES,
  TRACKING_STATUS_COLOR,
  clampTrackingOffset,
  copyToClipboard,
  formatTrackingAmount,
  formatTrackingDateTime,
  getTrackingEntityLabel,
  getTrackingEventNameLabel,
  getTrackingOrderTypeLabel,
  getTrackingPaginationState,
  getTrackingPaymentStageLabel,
  getTrackingSourceLabel,
  getTrackingStatusLabel,
  isAuthoritativeEvent,
  isEventReplayable,
  mapTrackingErrorMessage,
  trackingApi,
  validateTrackingTextFilter,
} from '../../lib/tracking-api'
import type {
  StandardTrackingEventName,
  TrackingOrderType,
  TrackingOutboxEvent,
  TrackingOutboxStatus,
} from '../../../shared/contracts/tracking'
import type { ReplayableEventTarget } from './TrackingWorkbench'

interface TrackingEventsTabProps {
  statusFilter: '' | TrackingOutboxStatus
  onStatusFilterChange: (next: '' | TrackingOutboxStatus) => void
  isSuperAdmin: boolean
  canWrite: boolean
  replayingIds: ReadonlySet<string>
  refreshTick: number
  onInspectEvent: (id: string) => void
  onRequestReplay: (target: ReplayableEventTarget) => void
  onAccessError: (err: unknown) => void
}

export function TrackingEventsTab({
  statusFilter,
  onStatusFilterChange,
  isSuperAdmin,
  canWrite,
  replayingIds,
  refreshTick,
  onInspectEvent,
  onRequestReplay,
  onAccessError,
}: TrackingEventsTabProps) {
  const { t, locale } = useAdminI18n()
  const [eventNameFilter, setEventNameFilter] = useState<'' | StandardTrackingEventName>('')
  const [orderTypeFilter, setOrderTypeFilter] = useState<'' | TrackingOrderType>('')
  const [qInput, setQInput] = useState('')
  const [appliedQ, setAppliedQ] = useState('')
  const [inputError, setInputError] = useState<string | null>(null)
  const [offset, setOffset] = useState(0)

  const [events, setEvents] = useState<TrackingOutboxEvent[]>([])
  const [count, setCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [loadedQueryKey, setLoadedQueryKey] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const reqSeqRef = useRef(0)

  useEffect(() => {
    setOffset(0)
  }, [statusFilter])

  const currentQueryKey = useMemo(
    () =>
      JSON.stringify({
        status: statusFilter,
        eventName: eventNameFilter,
        orderType: orderTypeFilter,
        q: appliedQ,
        offset,
        refreshTick,
      }),
    [statusFilter, eventNameFilter, orderTypeFilter, appliedQ, offset, refreshTick]
  )

  const loadEvents = useCallback(async () => {
    const seq = ++reqSeqRef.current
    setLoading(true)
    setError(null)
    try {
      const response = await trackingApi.listEvents({
        status: statusFilter || undefined,
        event_name: eventNameFilter || undefined,
        order_type: orderTypeFilter || undefined,
        q: appliedQ || undefined,
        limit: DEFAULT_TRACKING_PAGE_LIMIT,
        offset,
      })
      if (seq !== reqSeqRef.current) return
      // P2-4: Auto-clamp offset if count shrank past current non-zero page
      if (response.offset > 0 && response.offset >= response.count) {
        const clamped = clampTrackingOffset(
          response.offset,
          response.count,
          DEFAULT_TRACKING_PAGE_LIMIT
        )
        if (clamped !== offset) {
          setOffset(clamped)
          return
        }
      }
      setEvents(response.events)
      setCount(response.count)
      setLoadedQueryKey(currentQueryKey)
    } catch (err) {
      if (seq !== reqSeqRef.current) return
      onAccessError(err)
      setEvents([])
      setCount(0)
      setLoadedQueryKey(null)
      setError(mapTrackingErrorMessage(err, translateAdmin('d4u.tracking.errors.loadEvents'), locale))
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false)
      }
    }
  }, [
    statusFilter,
    eventNameFilter,
    orderTypeFilter,
    appliedQ,
    offset,
    locale,
    currentQueryKey,
    onAccessError,
  ])

  useEffect(() => {
    void loadEvents()
  }, [loadEvents])

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault()
    const validationError = validateTrackingTextFilter(qInput, 'text', locale)
    if (validationError) {
      setInputError(validationError)
      return
    }
    setInputError(null)
    setOffset(0)
    setAppliedQ(qInput.trim())
  }

  const handleResetFilters = () => {
    onStatusFilterChange('')
    setEventNameFilter('')
    setOrderTypeFilter('')
    setQInput('')
    setAppliedQ('')
    setInputError(null)
    setOffset(0)
  }

  const handleCopyEventId = async (eventIdValue: string) => {
    const ok = await copyToClipboard(eventIdValue)
    if (ok) {
      setCopiedId(eventIdValue)
      toast.success(t('d4u.tracking.toasts.copiedEventId', { id: eventIdValue }))
      setTimeout(() => {
        setCopiedId(prev => (prev === eventIdValue ? null : prev))
      }, 1500)
    } else {
      toast.error(t('d4u.tracking.toasts.copyFailed'))
    }
  }

  const isListStale = loading || loadedQueryKey !== currentQueryKey
  const hasActiveFilters = Boolean(statusFilter || eventNameFilter || orderTypeFilter || appliedQ)
  const pagination = getTrackingPaginationState(offset, events.length, count, DEFAULT_TRACKING_PAGE_LIMIT)

  return (
    <div className="space-y-4">
      {/* Multi-dimensional Filter Bar */}
      <Container className="p-4">
        <form onSubmit={handleSearchSubmit} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-12">
            <div className="space-y-1 lg:col-span-2">
              <Label htmlFor="tracking-filter-status" className="text-xs text-ui-fg-subtle">
                {t('d4u.tracking.events.filters.status')}
              </Label>
              <Select
                key={`tracking-status-${locale}`}
                value={statusFilter || 'all'}
                onValueChange={val => {
                  onStatusFilterChange(val === 'all' ? '' : (val as TrackingOutboxStatus))
                  setOffset(0)
                }}
              >
                <Select.Trigger id="tracking-filter-status" data-testid="tracking-filter-status">
                  <Select.Value />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="all">{t('d4u.common.all')}</Select.Item>
                  {TRACKING_STATUSES.map(status => (
                    <Select.Item key={status} value={status}>
                      {getTrackingStatusLabel(status, locale)}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
            </div>

            <div className="space-y-1 lg:col-span-3">
              <Label htmlFor="tracking-filter-event-name" className="text-xs text-ui-fg-subtle">
                {t('d4u.tracking.events.filters.eventName')}
              </Label>
              <Select
                key={`tracking-event-name-${locale}`}
                value={eventNameFilter || 'all'}
                onValueChange={val => {
                  setEventNameFilter(val === 'all' ? '' : (val as StandardTrackingEventName))
                  setOffset(0)
                }}
              >
                <Select.Trigger
                  id="tracking-filter-event-name"
                  data-testid="tracking-filter-event-name"
                >
                  <Select.Value />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="all">{t('d4u.common.all')}</Select.Item>
                  {TRACKING_EVENTS.map(eventName => (
                    <Select.Item key={eventName} value={eventName}>
                      {getTrackingEventNameLabel(eventName, locale)} ({eventName})
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
            </div>

            <div className="space-y-1 lg:col-span-2">
              <Label htmlFor="tracking-filter-order-type" className="text-xs text-ui-fg-subtle">
                {t('d4u.tracking.events.filters.orderType')}
              </Label>
              <Select
                key={`tracking-order-type-${locale}`}
                value={orderTypeFilter || 'all'}
                onValueChange={val => {
                  setOrderTypeFilter(val === 'all' ? '' : (val as TrackingOrderType))
                  setOffset(0)
                }}
              >
                <Select.Trigger
                  id="tracking-filter-order-type"
                  data-testid="tracking-filter-order-type"
                >
                  <Select.Value />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="all">{t('d4u.common.all')}</Select.Item>
                  {TRACKING_ORDER_TYPES.map(orderType => (
                    <Select.Item key={orderType} value={orderType}>
                      {getTrackingOrderTypeLabel(orderType, locale)}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
            </div>

            <div className="space-y-1 lg:col-span-5">
              <Label htmlFor="tracking-filter-q" className="text-xs text-ui-fg-subtle">
                {t('d4u.tracking.events.filters.searchLabel')}
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  id="tracking-filter-q"
                  data-testid="tracking-filter-q"
                  placeholder={t('d4u.tracking.events.filters.searchPlaceholder')}
                  value={qInput}
                  onChange={e => {
                    setQInput(e.target.value)
                    if (inputError) setInputError(null)
                  }}
                />
                <Button
                  type="submit"
                  size="small"
                  variant="secondary"
                  data-testid="tracking-events-search-btn"
                >
                  <MagnifyingGlass />
                  {t('d4u.tracking.actions.search')}
                </Button>
                {hasActiveFilters && (
                  <Button
                    type="button"
                    size="small"
                    variant="transparent"
                    onClick={handleResetFilters}
                    data-testid="tracking-events-reset-btn"
                  >
                    <XMark />
                    {t('d4u.tracking.actions.reset')}
                  </Button>
                )}
              </div>
            </div>
          </div>

          {inputError && <Alert variant="error">{inputError}</Alert>}
        </form>
      </Container>

      {/* Events Table */}
      <Container className="overflow-hidden p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ui-border-base px-4 py-3">
          <div className="flex items-center gap-2">
            <Funnel className="h-4 w-4 text-ui-fg-subtle" />
            <Text size="small" weight="plus" className="text-ui-fg-base">
              {t('d4u.tracking.events.tableTitle')}
            </Text>
            <Badge color="grey" size="2xsmall" className="tabular-nums">
              {t('d4u.tracking.pagination.totalCount', { count })}
            </Badge>
          </div>
          <Button
            type="button"
            size="small"
            variant="transparent"
            disabled={loading}
            onClick={() => void loadEvents()}
          >
            <ArrowPath />
            {loading ? t('d4u.common.refreshing') : t('d4u.common.refresh')}
          </Button>
        </div>

        {loading && events.length === 0 ? (
          <div className="space-y-2.5 p-4">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : error ? (
          <div className="space-y-3 p-4" data-testid="tracking-events-error">
            <Alert variant="error">{error}</Alert>
            <Button type="button" size="small" variant="secondary" onClick={() => void loadEvents()}>
              <ArrowPath />
              {t('d4u.common.retry')}
            </Button>
          </div>
        ) : events.length === 0 ? (
          <div className="px-6 py-10 text-center" data-testid="tracking-events-empty">
            <Text size="small" className="text-ui-fg-subtle">
              {t('d4u.tracking.events.empty')}
            </Text>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table data-testid="tracking-events-table">
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>{t('d4u.tracking.events.columns.event')}</Table.HeaderCell>
                  <Table.HeaderCell>{t('d4u.tracking.events.columns.eventId')}</Table.HeaderCell>
                  <Table.HeaderCell>{t('d4u.tracking.events.columns.orderStage')}</Table.HeaderCell>
                  <Table.HeaderCell className="text-right">
                    {t('d4u.tracking.events.columns.amount')}
                  </Table.HeaderCell>
                  <Table.HeaderCell>{t('d4u.tracking.events.columns.status')}</Table.HeaderCell>
                  <Table.HeaderCell className="text-right">
                    {t('d4u.tracking.events.columns.retries')}
                  </Table.HeaderCell>
                  <Table.HeaderCell>{t('d4u.tracking.events.columns.createdAt')}</Table.HeaderCell>
                  <Table.HeaderCell className="text-right">
                    {t('d4u.tracking.events.columns.actions')}
                  </Table.HeaderCell>
                </Table.Row>
              </Table.Header>

              <Table.Body>
                {events.map(row => {
                  const authoritative = isAuthoritativeEvent(row.event_name, row.source)
                  const replayable = isEventReplayable(row.status)
                  const isRowReplaying = replayingIds.has(row.id)
                  const replayDisabled = !canWrite || isListStale || isRowReplaying

                  return (
                    <Table.Row
                      key={row.id}
                      onClick={() => onInspectEvent(row.id)}
                      className="cursor-pointer transition-colors hover:bg-ui-bg-subtle/60"
                      data-testid={`tracking-event-row-${row.id}`}
                    >
                      <Table.Cell>
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-ui-fg-base">
                              {getTrackingEventNameLabel(row.event_name, locale)}
                            </span>
                            <Badge color={TRACKING_SOURCE_COLOR[row.source]} size="2xsmall">
                              {authoritative && <ShieldCheck className="mr-1 h-3 w-3" />}
                              {getTrackingSourceLabel(row.source, locale)}
                            </Badge>
                          </div>
                          <div className="font-mono text-[11px] text-ui-fg-muted">
                            {row.event_name}
                          </div>
                        </div>
                      </Table.Cell>

                      <Table.Cell>
                        <div className="flex items-center gap-1">
                          <span
                            className="max-w-[190px] truncate font-mono text-xs text-ui-fg-base"
                            title={row.event_id}
                          >
                            {row.event_id}
                          </span>
                          <Button
                            type="button"
                            size="small"
                            variant="transparent"
                            aria-label={t('d4u.tracking.actions.copyEventIdAria')}
                            onClick={e => {
                              e.stopPropagation()
                              void handleCopyEventId(row.event_id)
                            }}
                          >
                            {copiedId === row.event_id ? (
                              <Check className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <SquareTwoStack className="h-3.5 w-3.5" />
                            )}
                          </Button>
                        </div>
                      </Table.Cell>

                      <Table.Cell>
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-1">
                            {row.order_type ? (
                              <Badge color={TRACKING_ORDER_TYPE_COLOR[row.order_type]} size="2xsmall">
                                {getTrackingOrderTypeLabel(row.order_type, locale)}
                              </Badge>
                            ) : (
                              <span className="text-xs text-ui-fg-muted">—</span>
                            )}
                            {row.payment_stage && (
                              <Badge color="grey" size="2xsmall">
                                {getTrackingPaymentStageLabel(row.payment_stage, locale)}
                              </Badge>
                            )}
                          </div>
                          <div className="max-w-[200px] truncate font-mono text-[11px] text-ui-fg-muted">
                            {getTrackingEntityLabel(row.entity_type, locale)} · {row.entity_id}
                          </div>
                        </div>
                      </Table.Cell>

                      <Table.Cell className="text-right font-medium text-ui-fg-base tabular-nums">
                        {formatTrackingAmount(row.value_cents, row.currency, locale)}
                      </Table.Cell>

                      <Table.Cell>
                        <div className="space-y-0.5">
                          <StatusBadge color={TRACKING_STATUS_COLOR[row.status]}>
                            {getTrackingStatusLabel(row.status, locale)}
                          </StatusBadge>
                          {row.last_error && (
                            <div
                              className="max-w-[180px] truncate text-[11px] text-ui-fg-error"
                              title={row.last_error}
                            >
                              {row.last_error}
                            </div>
                          )}
                        </div>
                      </Table.Cell>

                      <Table.Cell className="text-right text-xs text-ui-fg-subtle tabular-nums">
                        {row.retry_count} / {row.max_retries}
                      </Table.Cell>

                      <Table.Cell className="whitespace-nowrap text-xs text-ui-fg-subtle tabular-nums">
                        {formatTrackingDateTime(row.created_at, locale)}
                      </Table.Cell>

                      <Table.Cell className="text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <Button
                            type="button"
                            size="small"
                            variant="secondary"
                            onClick={e => {
                              e.stopPropagation()
                              onInspectEvent(row.id)
                            }}
                            data-testid={`tracking-event-inspect-${row.id}`}
                          >
                            <Eye />
                            {t('d4u.tracking.actions.inspect')}
                          </Button>

                          {isSuperAdmin && replayable && (
                            <Button
                              type="button"
                              size="small"
                              variant="secondary"
                              disabled={replayDisabled}
                              isLoading={isRowReplaying}
                              onClick={e => {
                                e.stopPropagation()
                                if (replayDisabled) return
                                onRequestReplay({
                                  id: row.id,
                                  event_id: row.event_id,
                                  status: row.status,
                                })
                              }}
                              data-testid={`tracking-event-replay-${row.id}`}
                            >
                              <ArrowPath />
                              {t('d4u.tracking.actions.replayShort')}
                            </Button>
                          )}
                        </div>
                      </Table.Cell>
                    </Table.Row>
                  )
                })}
              </Table.Body>
            </Table>
          </div>
        )}

        {/* Pagination Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ui-border-base px-4 py-3 text-xs text-ui-fg-subtle">
          <div className="flex flex-wrap items-center gap-2">
            <span className="tabular-nums" data-testid="tracking-events-range">
              {t('d4u.tracking.pagination.range', {
                start: pagination.start,
                end: pagination.end,
                total: count,
              })}
            </span>
            {pagination.hitOffsetCap && (
              <span className="text-amber-700 dark:text-amber-300" data-testid="tracking-events-offset-cap">
                {t('d4u.tracking.pagination.offsetCapHint')}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="small"
              variant="secondary"
              disabled={!pagination.hasPrev || loading}
              onClick={() => setOffset(pagination.prevOffset)}
              data-testid="tracking-events-prev-btn"
            >
              {t('d4u.common.previous')}
            </Button>
            <Button
              type="button"
              size="small"
              variant="secondary"
              disabled={!pagination.hasNext || loading}
              onClick={() => setOffset(pagination.nextOffset)}
              data-testid="tracking-events-next-btn"
            >
              {t('d4u.common.next')}
            </Button>
          </div>
        </div>
      </Container>
    </div>
  )
}
