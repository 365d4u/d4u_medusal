import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Alert,
  Badge,
  Button,
  Drawer,
  Skeleton,
  StatusBadge,
  Table,
  Text,
  toast,
} from '@medusajs/ui'
import {
  ArrowPath,
  Check,
  ChevronDown,
  ChevronRight,
  ShieldCheck,
  SquareTwoStack,
} from '@medusajs/icons'
import { translateAdmin, useAdminI18n } from '../../lib/admin-i18n'
import {
  TRACKING_DELIVERY_STATUS_COLOR,
  TRACKING_MODE_COLOR,
  TRACKING_ORDER_TYPE_COLOR,
  TRACKING_SOURCE_COLOR,
  TRACKING_STATUS_COLOR,
  copyToClipboard,
  formatDurationMs,
  formatJsonPretty,
  formatTrackingAmount,
  formatTrackingDateTime,
  getTrackingAdapterLabel,
  getTrackingDeliveryStatusLabel,
  getTrackingEntityLabel,
  getTrackingEventNameLabel,
  getTrackingModeLabel,
  getTrackingOrderTypeLabel,
  getTrackingPaymentStageLabel,
  getTrackingSourceLabel,
  getTrackingStatusLabel,
  isAuthoritativeEvent,
  isEventReplayable,
  mapTrackingErrorMessage,
  touchEntries,
  trackingApi,
} from '../../lib/tracking-api'
import type {
  AdminTrackingEventResponse,
  TrackingDeliveryLog,
} from '../../../shared/contracts/tracking'
import type { ReplayableEventTarget } from './TrackingWorkbench'

interface TrackingEventDrawerProps {
  eventId: string | null
  isSuperAdmin: boolean
  canWrite: boolean
  replayingIds: ReadonlySet<string>
  refreshTick: number
  onClose: () => void
  onRequestReplay: (target: ReplayableEventTarget) => void
  onAccessError: (err: unknown) => void
}

function JsonPreviewBlock({
  title,
  value,
  defaultOpen = false,
  testId,
}: {
  title: string
  value: unknown
  defaultOpen?: boolean
  testId?: string
}) {
  const { t } = useAdminI18n()
  const [open, setOpen] = useState(defaultOpen)
  const [copied, setCopied] = useState(false)
  const pretty = formatJsonPretty(value)

  const handleCopy = async () => {
    const ok = await copyToClipboard(pretty)
    if (ok) {
      setCopied(true)
      toast.success(t('d4u.common.copied'))
      setTimeout(() => setCopied(false), 1500)
    } else {
      toast.error(t('d4u.tracking.toasts.copyFailed'))
    }
  }

  return (
    <div className="rounded-md border border-ui-border-base bg-ui-bg-subtle/40" data-testid={testId}>
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          onClick={() => setOpen(prev => !prev)}
          className="flex flex-1 items-center gap-1.5 text-left text-xs font-medium text-ui-fg-base"
        >
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ui-fg-subtle" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ui-fg-subtle" />
          )}
          <span>{title}</span>
        </button>
        <Button type="button" size="small" variant="transparent" onClick={() => void handleCopy()}>
          {copied ? <Check className="h-3.5 w-3.5" /> : <SquareTwoStack className="h-3.5 w-3.5" />}
          {copied ? t('d4u.common.copied') : t('d4u.common.copy')}
        </Button>
      </div>
      {open && (
        <pre className="max-h-72 overflow-auto border-t border-ui-border-base bg-ui-bg-base p-3 font-mono text-[11px] leading-relaxed text-ui-fg-base">
          {pretty}
        </pre>
      )}
    </div>
  )
}

function DeliveryLogCard({ delivery }: { delivery: TrackingDeliveryLog }) {
  const { t, locale } = useAdminI18n()
  return (
    <div
      className="space-y-3 rounded-lg border border-ui-border-base bg-ui-bg-base p-3.5"
      data-testid={`tracking-delivery-${delivery.id}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge color="blue" size="2xsmall">
            {getTrackingAdapterLabel(delivery.adapter, locale)}
          </Badge>
          <Badge color={TRACKING_MODE_COLOR[delivery.mode]} size="2xsmall">
            {getTrackingModeLabel(delivery.mode, locale)}
          </Badge>
          <StatusBadge color={TRACKING_DELIVERY_STATUS_COLOR[delivery.status]}>
            {getTrackingDeliveryStatusLabel(delivery.status, locale)}
          </StatusBadge>
          <Badge
            color={
              delivery.http_status === null
                ? 'grey'
                : delivery.http_status >= 200 && delivery.http_status < 300
                  ? 'green'
                  : delivery.http_status === 429
                    ? 'orange'
                    : 'red'
            }
            size="2xsmall"
            className="tabular-nums"
          >
            {delivery.http_status !== null
              ? t('d4u.tracking.drawer.httpStatusValue', { status: delivery.http_status })
              : t('d4u.tracking.drawer.httpStatusNone')}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-ui-fg-subtle tabular-nums">
          <span>{formatDurationMs(delivery.duration_ms)}</span>
          <span>·</span>
          <span>{formatTrackingDateTime(delivery.created_at, locale)}</span>
        </div>
      </div>

      {delivery.error_message && (
        <Alert variant={delivery.status === 'partial_failed' ? 'warning' : 'error'}>
          <div className="space-y-0.5 text-xs">
            <div className="font-semibold">{t('d4u.tracking.drawer.deliveryErrorLabel')}</div>
            <div className="break-words font-mono text-[11px]">{delivery.error_message}</div>
          </div>
        </Alert>
      )}

      <div className="space-y-2">
        <JsonPreviewBlock
          title={t('d4u.tracking.drawer.requestSummaryJson')}
          value={delivery.request_summary_json}
          testId={`tracking-delivery-req-${delivery.id}`}
        />
        <JsonPreviewBlock
          title={t('d4u.tracking.drawer.responseSummaryJson')}
          value={delivery.response_summary_json}
          testId={`tracking-delivery-res-${delivery.id}`}
        />
      </div>
    </div>
  )
}

export function TrackingEventDrawer({
  eventId,
  isSuperAdmin,
  canWrite,
  replayingIds,
  refreshTick,
  onClose,
  onRequestReplay,
  onAccessError,
}: TrackingEventDrawerProps) {
  const { t, locale } = useAdminI18n()
  const [detail, setDetail] = useState<AdminTrackingEventResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState(false)
  const reqSeqRef = useRef(0)

  const loadDetail = useCallback(
    async (id: string) => {
      const seq = ++reqSeqRef.current
      setLoading(true)
      setError(null)
      try {
        const response = await trackingApi.getEvent(id)
        if (seq !== reqSeqRef.current) return
        setDetail(response)
      } catch (err) {
        if (seq !== reqSeqRef.current) return
        onAccessError(err)
        setDetail(null)
        setError(
          mapTrackingErrorMessage(err, translateAdmin('d4u.tracking.errors.loadEventDetail'), locale)
        )
      } finally {
        if (seq === reqSeqRef.current) {
          setLoading(false)
        }
      }
    },
    [locale, onAccessError]
  )

  useEffect(() => {
    if (!eventId) {
      ++reqSeqRef.current
      setDetail(null)
      setError(null)
      setLoading(false)
      return
    }
    setDetail(prev => (prev?.event.id === eventId ? prev : null))
    void loadDetail(eventId)
  }, [eventId, refreshTick, loadDetail])

  const handleCopyEventId = async (value: string) => {
    const ok = await copyToClipboard(value)
    if (ok) {
      setCopiedId(true)
      toast.success(t('d4u.tracking.toasts.copiedEventId', { id: value }))
      setTimeout(() => setCopiedId(false), 1500)
    } else {
      toast.error(t('d4u.tracking.toasts.copyFailed'))
    }
  }

  const event = detail && detail.event.id === eventId ? detail.event : null
  const deliveries = event ? detail!.deliveries : []
  const payload = event?.payload_json
  const identityEntries: Array<[string, string]> = []
  if (payload?.attribution?.anonymous_id) {
    identityEntries.push(['anonymous_id', payload.attribution.anonymous_id])
  }
  if (payload?.attribution?.crm_contact_id) {
    identityEntries.push(['crm_contact_id', payload.attribution.crm_contact_id])
  }
  if (payload?.attribution?.zernio_visitor_id) {
    identityEntries.push(['zernio_visitor_id', payload.attribution.zernio_visitor_id])
  }
  const metadataEntries = payload?.metadata
    ? Object.entries(payload.metadata).filter(
        (entry): entry is [string, string] =>
          typeof entry[1] === 'string' && entry[1].trim().length > 0
      )
    : []
  const firstTouchEntries = touchEntries(payload?.attribution?.first_touch)
  const lastTouchEntries = touchEntries(payload?.attribution?.last_touch)
  const hasStructuredContext =
    identityEntries.length > 0 ||
    metadataEntries.length > 0 ||
    firstTouchEntries.length > 0 ||
    lastTouchEntries.length > 0

  const replayable = event ? isEventReplayable(event.status) : false
  const isReplayingThisEvent = Boolean(event && replayingIds.has(event.id))
  const replayDisabled = !event || !canWrite || loading || isReplayingThisEvent

  return (
    <Drawer
      open={Boolean(eventId)}
      onOpenChange={open => {
        if (!open) onClose()
      }}
    >
      <Drawer.Content className="w-full max-w-3xl" data-testid="tracking-event-drawer">
        <Drawer.Header className="border-b border-ui-border-base">
          <div className="flex w-full flex-wrap items-start justify-between gap-3 pr-6">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Drawer.Title className="text-base font-semibold text-ui-fg-base">
                  {event
                    ? getTrackingEventNameLabel(event.event_name, locale)
                    : t('d4u.tracking.drawer.titleFallback')}
                </Drawer.Title>
                {event && (
                  <>
                    <StatusBadge color={TRACKING_STATUS_COLOR[event.status]}>
                      {getTrackingStatusLabel(event.status, locale)}
                    </StatusBadge>
                    <Badge color={TRACKING_SOURCE_COLOR[event.source]} size="2xsmall">
                      {isAuthoritativeEvent(event.event_name, event.source) && (
                        <ShieldCheck className="mr-1 h-3 w-3" />
                      )}
                      {getTrackingSourceLabel(event.source, locale)}
                    </Badge>
                  </>
                )}
              </div>

              {event && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-ui-fg-subtle">
                  <span className="break-all font-mono">{event.event_id}</span>
                  <Button
                    type="button"
                    size="small"
                    variant="transparent"
                    onClick={() => void handleCopyEventId(event.event_id)}
                  >
                    {copiedId ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <SquareTwoStack className="h-3.5 w-3.5" />
                    )}
                    {copiedId ? t('d4u.common.copied') : t('d4u.common.copy')}
                  </Button>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {event && (
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  disabled={loading}
                  onClick={() => void loadDetail(event.id)}
                >
                  <ArrowPath />
                  {t('d4u.common.refresh')}
                </Button>
              )}
              {event && isSuperAdmin && replayable && (
                <Button
                  type="button"
                  size="small"
                  variant="primary"
                  disabled={replayDisabled}
                  isLoading={isReplayingThisEvent}
                  onClick={() => {
                    if (replayDisabled) return
                    onRequestReplay({
                      id: event.id,
                      event_id: event.event_id,
                      status: event.status,
                    })
                  }}
                  data-testid="tracking-drawer-replay-btn"
                >
                  <ArrowPath />
                  {isReplayingThisEvent
                    ? t('d4u.tracking.actions.replaying')
                    : t('d4u.tracking.actions.safeReplay')}
                </Button>
              )}
            </div>
          </div>
        </Drawer.Header>

        <Drawer.Body className="space-y-5 overflow-y-auto p-5">
          {loading && !event ? (
            <div className="space-y-3">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-40 w-full" />
              <Skeleton className="h-32 w-full" />
            </div>
          ) : error ? (
            <div className="space-y-3">
              <Alert variant="error">{error}</Alert>
              {eventId && (
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  onClick={() => void loadDetail(eventId)}
                >
                  <ArrowPath />
                  {t('d4u.common.retry')}
                </Button>
              )}
            </div>
          ) : event && payload ? (
            <>
              {isSuperAdmin && replayable && (
                <Alert variant="info">
                  <Text size="xsmall">{t('d4u.tracking.drawer.replaySafetyHint')}</Text>
                </Alert>
              )}

              {event.last_error && (
                <Alert variant="error">
                  <div className="space-y-0.5 text-xs">
                    <div className="font-semibold">{t('d4u.tracking.drawer.lastErrorLabel')}</div>
                    <div className="break-words font-mono text-[11px]">{event.last_error}</div>
                  </div>
                </Alert>
              )}

              {/* Structured Event Summary */}
              <section className="space-y-3">
                <Text size="small" weight="plus" className="text-ui-fg-base">
                  {t('d4u.tracking.drawer.summaryHeading')}
                </Text>

                <div className="grid grid-cols-1 gap-3 rounded-lg border border-ui-border-base bg-ui-bg-subtle/30 p-4 sm:grid-cols-2">
                  <div>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.tracking.drawer.fields.eventName')}
                    </Text>
                    <Text size="small" weight="plus" className="mt-0.5 text-ui-fg-base">
                      {getTrackingEventNameLabel(event.event_name, locale)}
                      <span className="ml-1.5 font-mono text-xs font-normal text-ui-fg-muted">
                        ({event.event_name})
                      </span>
                    </Text>
                  </div>

                  <div>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.tracking.drawer.fields.amount')}
                    </Text>
                    <Text size="small" weight="plus" className="mt-0.5 text-ui-fg-base tabular-nums">
                      {formatTrackingAmount(event.value_cents, event.currency, locale)}
                    </Text>
                  </div>

                  <div>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.tracking.drawer.fields.entity')}
                    </Text>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                      <Badge color="grey" size="2xsmall">
                        {getTrackingEntityLabel(event.entity_type, locale)}
                      </Badge>
                      <span className="break-all font-mono text-xs text-ui-fg-base">
                        {event.entity_id}
                      </span>
                    </div>
                  </div>

                  <div>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.tracking.drawer.fields.orderStage')}
                    </Text>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                      {event.order_type ? (
                        <Badge color={TRACKING_ORDER_TYPE_COLOR[event.order_type]} size="2xsmall">
                          {getTrackingOrderTypeLabel(event.order_type, locale)}
                        </Badge>
                      ) : (
                        <Text size="small" className="text-ui-fg-muted">—</Text>
                      )}
                      {event.payment_stage && (
                        <Badge color="grey" size="2xsmall">
                          {getTrackingPaymentStageLabel(event.payment_stage, locale)}
                        </Badge>
                      )}
                    </div>
                  </div>

                  <div>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.tracking.drawer.fields.customerId')}
                    </Text>
                    <Text size="small" className="mt-0.5 break-all font-mono text-xs text-ui-fg-base">
                      {event.customer_id || '—'}
                    </Text>
                  </div>

                  <div>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.tracking.drawer.fields.outboxId')}
                    </Text>
                    <Text size="small" className="mt-0.5 break-all font-mono text-xs text-ui-fg-base">
                      {event.id}
                    </Text>
                  </div>

                  <div>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.tracking.drawer.fields.retryProgress')}
                    </Text>
                    <Text size="small" className="mt-0.5 text-ui-fg-base tabular-nums">
                      {event.retry_count} / {event.max_retries}
                    </Text>
                  </div>

                  <div>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.tracking.drawer.fields.eventTime')}
                    </Text>
                    <Text size="small" className="mt-0.5 text-ui-fg-base tabular-nums">
                      {formatTrackingDateTime(payload.event_time, locale)}
                    </Text>
                  </div>

                  <div>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.tracking.drawer.fields.createdAt')}
                    </Text>
                    <Text size="small" className="mt-0.5 text-ui-fg-base tabular-nums">
                      {formatTrackingDateTime(event.created_at, locale)}
                    </Text>
                  </div>

                  <div>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.tracking.drawer.fields.dispatchedAt')}
                    </Text>
                    <Text size="small" className="mt-0.5 text-ui-fg-base tabular-nums">
                      {formatTrackingDateTime(event.dispatched_at, locale)}
                    </Text>
                  </div>

                  <div>
                    <Text size="xsmall" className="text-ui-fg-subtle">
                      {t('d4u.tracking.drawer.fields.nextRetryAt')}
                    </Text>
                    <Text size="small" className="mt-0.5 text-ui-fg-base tabular-nums">
                      {formatTrackingDateTime(event.next_retry_at, locale)}
                    </Text>
                  </div>
                </div>
              </section>

              {/* Payload Items */}
              {payload.items.length > 0 && (
                <section className="space-y-2">
                  <Text size="small" weight="plus" className="text-ui-fg-base">
                    {t('d4u.tracking.drawer.itemsHeading', { count: payload.items.length })}
                  </Text>
                  <div className="overflow-x-auto rounded-lg border border-ui-border-base">
                    <Table>
                      <Table.Header>
                        <Table.Row>
                          <Table.HeaderCell>{t('d4u.tracking.drawer.itemCols.itemId')}</Table.HeaderCell>
                          <Table.HeaderCell>{t('d4u.tracking.drawer.itemCols.sku')}</Table.HeaderCell>
                          <Table.HeaderCell className="text-right">
                            {t('d4u.tracking.drawer.itemCols.quantity')}
                          </Table.HeaderCell>
                          <Table.HeaderCell className="text-right">
                            {t('d4u.tracking.drawer.itemCols.price')}
                          </Table.HeaderCell>
                        </Table.Row>
                      </Table.Header>
                      <Table.Body>
                        {payload.items.map((item, idx) => (
                          <Table.Row key={`${item.item_id}-${idx}`}>
                            <Table.Cell className="font-mono text-xs">{item.item_id}</Table.Cell>
                            <Table.Cell className="font-mono text-xs text-ui-fg-subtle">
                              {item.sku || '—'}
                            </Table.Cell>
                            <Table.Cell className="text-right tabular-nums">{item.quantity}</Table.Cell>
                            <Table.Cell className="text-right tabular-nums">
                              {formatTrackingAmount(item.price_cents, event.currency, locale)}
                            </Table.Cell>
                          </Table.Row>
                        ))}
                      </Table.Body>
                    </Table>
                  </div>
                </section>
              )}

              {/* Structured Attribution & Metadata Context (P2-2: driven by visible groups) */}
              {hasStructuredContext && (
                <section className="space-y-3" data-testid="tracking-drawer-context-section">
                  <Text size="small" weight="plus" className="text-ui-fg-base">
                    {t('d4u.tracking.drawer.contextHeading')}
                  </Text>

                  {(identityEntries.length > 0 || metadataEntries.length > 0) && (
                    <div
                      className="grid grid-cols-1 gap-2 rounded-lg border border-ui-border-base bg-ui-bg-subtle/30 p-3.5 text-xs sm:grid-cols-2"
                      data-testid="tracking-drawer-identity-metadata"
                    >
                      {identityEntries.map(([key, value]) => (
                        <div key={`id-${key}`}>
                          <span className="text-ui-fg-subtle">{key}: </span>
                          <span className="break-all font-mono text-ui-fg-base">{value}</span>
                        </div>
                      ))}
                      {metadataEntries.map(([key, value]) => (
                        <div key={`meta-${key}`}>
                          <span className="text-ui-fg-subtle">{key}: </span>
                          <span className="break-all font-mono text-ui-fg-base">{value}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {firstTouchEntries.length > 0 && (
                    <div
                      className="space-y-2 rounded-lg border border-ui-border-base bg-ui-bg-subtle/30 p-3.5 text-xs"
                      data-testid="tracking-drawer-first-touch"
                    >
                      <Text size="xsmall" weight="plus" className="text-ui-fg-subtle">
                        {t('d4u.tracking.drawer.firstTouchSubheading')}
                      </Text>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {firstTouchEntries.map(([key, value]) => (
                          <div key={`ft-${key}`}>
                            <span className="text-ui-fg-subtle">{key}: </span>
                            <span className="break-all font-mono text-ui-fg-base">{value}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {lastTouchEntries.length > 0 && (
                    <div
                      className="space-y-2 rounded-lg border border-ui-border-base bg-ui-bg-subtle/30 p-3.5 text-xs"
                      data-testid="tracking-drawer-last-touch"
                    >
                      <Text size="xsmall" weight="plus" className="text-ui-fg-subtle">
                        {t('d4u.tracking.drawer.lastTouchSubheading')}
                      </Text>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        {lastTouchEntries.map(([key, value]) => (
                          <div key={`lt-${key}`}>
                            <span className="text-ui-fg-subtle">{key}: </span>
                            <span className="break-all font-mono text-ui-fg-base">{value}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              )}

              {/* Raw Payload Preview */}
              <JsonPreviewBlock
                title={t('d4u.tracking.drawer.payloadJsonTitle')}
                value={payload}
                testId="tracking-event-payload-json"
              />

              {/* Delivery Logs */}
              <section className="space-y-3" data-testid="tracking-deliveries-section">
                <div className="flex items-center justify-between gap-2">
                  <Text size="small" weight="plus" className="text-ui-fg-base">
                    {t('d4u.tracking.drawer.deliveriesHeading', { count: deliveries.length })}
                  </Text>
                  <Text size="xsmall" className="text-ui-fg-muted">
                    {t('d4u.tracking.drawer.scrubbedHint')}
                  </Text>
                </div>

                {deliveries.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-ui-border-base px-4 py-6 text-center text-xs text-ui-fg-subtle">
                    {t('d4u.tracking.drawer.noDeliveries')}
                  </div>
                ) : (
                  <div className="space-y-3">
                    {deliveries.map(delivery => (
                      <DeliveryLogCard key={delivery.id} delivery={delivery} />
                    ))}
                  </div>
                )}
              </section>
            </>
          ) : null}
        </Drawer.Body>
      </Drawer.Content>
    </Drawer>
  )
}
