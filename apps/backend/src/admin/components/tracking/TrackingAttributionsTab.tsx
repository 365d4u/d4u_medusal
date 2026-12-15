import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import {
  Alert,
  Badge,
  Button,
  Container,
  Input,
  Label,
  Select,
  Skeleton,
  Table,
  Text,
  toast,
} from '@medusajs/ui'
import {
  ArrowPath,
  Check,
  Eye,
  Funnel,
  LockClosedSolid,
  MagnifyingGlass,
  SquareTwoStack,
  XMark,
} from '@medusajs/icons'
import { translateAdmin, useAdminI18n } from '../../lib/admin-i18n'
import {
  DEFAULT_TRACKING_PAGE_LIMIT,
  TRACKING_ENTITIES,
  TRACKING_ENTITY_COLOR,
  clampTrackingOffset,
  collectClickIds,
  copyToClipboard,
  extractTouchAdHierarchy,
  formatTrackingDateTime,
  getAttributionProtectionKind,
  getTrackingEntityLabel,
  getTrackingPaginationState,
  mapTrackingErrorMessage,
  trackingApi,
  validateTrackingTextFilter,
  type TouchAdHierarchy,
} from '../../lib/tracking-api'
import type {
  TrackingAttributionRecord,
  TrackingEntityType,
} from '../../../shared/contracts/tracking'

interface TrackingAttributionsTabProps {
  refreshTick: number
  onInspectRecord: (record: TrackingAttributionRecord) => void
  onAccessError: (err: unknown) => void
}

function TouchAdHierarchyLine({
  prefix,
  group,
  testId,
}: {
  prefix: string
  group: TouchAdHierarchy
  testId?: string
}) {
  const { t } = useAdminI18n()
  const segments: string[] = []
  if (group.adId) {
    segments.push(t('d4u.tracking.attributions.adSegment', { id: group.adId }))
  }
  if (group.adsetId) {
    segments.push(t('d4u.tracking.attributions.adsetSegment', { id: group.adsetId }))
  }
  if (group.campaignId) {
    segments.push(t('d4u.tracking.attributions.campaignSegment', { id: group.campaignId }))
  }
  const summary = segments.join(' · ')
  return (
    <div
      className="max-w-[220px] truncate font-mono text-[11px] text-ui-fg-base"
      title={`${prefix} ${summary}`}
      data-testid={testId}
    >
      <span className="font-sans text-ui-fg-muted">{prefix} </span>
      {summary}
    </div>
  )
}

export function TrackingAttributionsTab({
  refreshTick,
  onInspectRecord,
  onAccessError,
}: TrackingAttributionsTabProps) {
  const { t, locale } = useAdminI18n()
  const [entityTypeFilter, setEntityTypeFilter] = useState<'' | TrackingEntityType>('')
  const [entityIdInput, setEntityIdInput] = useState('')
  const [adIdInput, setAdIdInput] = useState('')
  const [utmSourceInput, setUtmSourceInput] = useState('')

  const [appliedEntityId, setAppliedEntityId] = useState('')
  const [appliedAdId, setAppliedAdId] = useState('')
  const [appliedUtmSource, setAppliedUtmSource] = useState('')
  const [inputError, setInputError] = useState<string | null>(null)
  const [offset, setOffset] = useState(0)

  const [records, setRecords] = useState<TrackingAttributionRecord[]>([])
  const [count, setCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)

  const reqSeqRef = useRef(0)

  const loadAttributions = useCallback(async () => {
    const seq = ++reqSeqRef.current
    setLoading(true)
    setError(null)
    try {
      const response = await trackingApi.listAttributions({
        entity_type: entityTypeFilter || undefined,
        entity_id: appliedEntityId || undefined,
        ad_id: appliedAdId || undefined,
        utm_source: appliedUtmSource || undefined,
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
      setRecords(response.attributions)
      setCount(response.count)
    } catch (err) {
      if (seq !== reqSeqRef.current) return
      onAccessError(err)
      setRecords([])
      setCount(0)
      setError(
        mapTrackingErrorMessage(err, translateAdmin('d4u.tracking.errors.loadAttributions'), locale)
      )
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false)
      }
    }
  }, [
    entityTypeFilter,
    appliedEntityId,
    appliedAdId,
    appliedUtmSource,
    offset,
    locale,
    onAccessError,
  ])

  useEffect(() => {
    void loadAttributions()
  }, [loadAttributions, refreshTick])

  const handleSearch = (e: FormEvent) => {
    e.preventDefault()
    const entityErr = validateTrackingTextFilter(entityIdInput, 'id', locale)
    if (entityErr) {
      setInputError(entityErr)
      return
    }
    const adErr = validateTrackingTextFilter(adIdInput, 'text', locale)
    if (adErr) {
      setInputError(adErr)
      return
    }
    const utmErr = validateTrackingTextFilter(utmSourceInput, 'text', locale)
    if (utmErr) {
      setInputError(utmErr)
      return
    }
    setInputError(null)
    setOffset(0)
    setAppliedEntityId(entityIdInput.trim())
    setAppliedAdId(adIdInput.trim())
    setAppliedUtmSource(utmSourceInput.trim())
  }

  const handleReset = () => {
    setEntityTypeFilter('')
    setEntityIdInput('')
    setAdIdInput('')
    setUtmSourceInput('')
    setAppliedEntityId('')
    setAppliedAdId('')
    setAppliedUtmSource('')
    setInputError(null)
    setOffset(0)
  }

  const handleCopyEntityId = async (entityId: string) => {
    const ok = await copyToClipboard(entityId)
    if (ok) {
      setCopiedId(entityId)
      toast.success(t('d4u.common.copied'))
      setTimeout(() => setCopiedId(prev => (prev === entityId ? null : prev)), 1500)
    } else {
      toast.error(t('d4u.tracking.toasts.copyFailed'))
    }
  }

  const hasFilters = Boolean(
    entityTypeFilter || appliedEntityId || appliedAdId || appliedUtmSource
  )
  const pagination = getTrackingPaginationState(
    offset,
    records.length,
    count,
    DEFAULT_TRACKING_PAGE_LIMIT
  )

  return (
    <div className="space-y-4">
      {/* Attribution Filter Bar */}
      <Container className="p-4">
        <form onSubmit={handleSearch} className="space-y-3">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-12">
            <div className="space-y-1 lg:col-span-2">
              <Label htmlFor="tracking-attr-entity-type" className="text-xs text-ui-fg-subtle">
                {t('d4u.tracking.attributions.filters.entityType')}
              </Label>
              <Select
                key={`tracking-entity-type-${locale}`}
                value={entityTypeFilter || 'all'}
                onValueChange={val => {
                  setEntityTypeFilter(val === 'all' ? '' : (val as TrackingEntityType))
                  setOffset(0)
                }}
              >
                <Select.Trigger
                  id="tracking-attr-entity-type"
                  data-testid="tracking-attr-entity-type"
                >
                  <Select.Value />
                </Select.Trigger>
                <Select.Content>
                  <Select.Item value="all">{t('d4u.common.all')}</Select.Item>
                  {TRACKING_ENTITIES.map(entityType => (
                    <Select.Item key={entityType} value={entityType}>
                      {getTrackingEntityLabel(entityType, locale)}
                    </Select.Item>
                  ))}
                </Select.Content>
              </Select>
            </div>

            <div className="space-y-1 lg:col-span-3">
              <Label htmlFor="tracking-attr-entity-id" className="text-xs text-ui-fg-subtle">
                {t('d4u.tracking.attributions.filters.entityId')}
              </Label>
              <Input
                id="tracking-attr-entity-id"
                data-testid="tracking-attr-entity-id"
                placeholder={t('d4u.tracking.attributions.filters.entityIdPlaceholder')}
                value={entityIdInput}
                onChange={e => {
                  setEntityIdInput(e.target.value)
                  if (inputError) setInputError(null)
                }}
              />
            </div>

            <div className="space-y-1 lg:col-span-2">
              <Label htmlFor="tracking-attr-ad-id" className="text-xs text-ui-fg-subtle">
                {t('d4u.tracking.attributions.filters.adId')}
              </Label>
              <Input
                id="tracking-attr-ad-id"
                data-testid="tracking-attr-ad-id"
                placeholder={t('d4u.tracking.attributions.filters.adIdPlaceholder')}
                value={adIdInput}
                onChange={e => {
                  setAdIdInput(e.target.value)
                  if (inputError) setInputError(null)
                }}
              />
            </div>

            <div className="space-y-1 lg:col-span-5">
              <Label htmlFor="tracking-attr-utm-source" className="text-xs text-ui-fg-subtle">
                {t('d4u.tracking.attributions.filters.utmSource')}
              </Label>
              <div className="flex items-center gap-2">
                <Input
                  id="tracking-attr-utm-source"
                  data-testid="tracking-attr-utm-source"
                  placeholder={t('d4u.tracking.attributions.filters.utmSourcePlaceholder')}
                  value={utmSourceInput}
                  onChange={e => {
                    setUtmSourceInput(e.target.value)
                    if (inputError) setInputError(null)
                  }}
                />
                <Button
                  type="submit"
                  size="small"
                  variant="secondary"
                  data-testid="tracking-attr-search-btn"
                >
                  <MagnifyingGlass />
                  {t('d4u.tracking.actions.search')}
                </Button>
                {hasFilters && (
                  <Button
                    type="button"
                    size="small"
                    variant="transparent"
                    onClick={handleReset}
                    data-testid="tracking-attr-reset-btn"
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

      {/* Attributions Table */}
      <Container className="overflow-hidden p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ui-border-base px-4 py-3">
          <div className="flex items-center gap-2">
            <Funnel className="h-4 w-4 text-ui-fg-subtle" />
            <Text size="small" weight="plus" className="text-ui-fg-base">
              {t('d4u.tracking.attributions.tableTitle')}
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
            onClick={() => void loadAttributions()}
          >
            <ArrowPath />
            {loading ? t('d4u.common.refreshing') : t('d4u.common.refresh')}
          </Button>
        </div>

        {loading && records.length === 0 ? (
          <div className="space-y-2.5 p-4">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        ) : error ? (
          <div className="space-y-3 p-4" data-testid="tracking-attributions-error">
            <Alert variant="error">{error}</Alert>
            <Button
              type="button"
              size="small"
              variant="secondary"
              onClick={() => void loadAttributions()}
            >
              <ArrowPath />
              {t('d4u.common.retry')}
            </Button>
          </div>
        ) : records.length === 0 ? (
          <div className="px-6 py-10 text-center" data-testid="tracking-attributions-empty">
            <Text size="small" className="text-ui-fg-subtle">
              {t('d4u.tracking.attributions.empty')}
            </Text>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <Table data-testid="tracking-attributions-table">
              <Table.Header>
                <Table.Row>
                  <Table.HeaderCell>{t('d4u.tracking.attributions.columns.entity')}</Table.HeaderCell>
                  <Table.HeaderCell>{t('d4u.tracking.attributions.columns.identity')}</Table.HeaderCell>
                  <Table.HeaderCell>{t('d4u.tracking.attributions.columns.utm')}</Table.HeaderCell>
                  <Table.HeaderCell>{t('d4u.tracking.attributions.columns.adHierarchy')}</Table.HeaderCell>
                  <Table.HeaderCell>{t('d4u.tracking.attributions.columns.clickIds')}</Table.HeaderCell>
                  <Table.HeaderCell>{t('d4u.tracking.attributions.columns.crmLock')}</Table.HeaderCell>
                  <Table.HeaderCell>{t('d4u.tracking.attributions.columns.updatedAt')}</Table.HeaderCell>
                  <Table.HeaderCell className="text-right">
                    {t('d4u.tracking.attributions.columns.actions')}
                  </Table.HeaderCell>
                </Table.Row>
              </Table.Header>

              <Table.Body>
                {records.map(row => {
                  const clickIds = collectClickIds(row)
                  const firstUtm = [row.first_utm_source, row.first_utm_campaign]
                    .filter(Boolean)
                    .join(' / ')
                  const lastUtm = [row.last_utm_source, row.last_utm_medium, row.last_utm_campaign]
                    .filter(Boolean)
                    .join(' / ')
                  const adHierarchy = extractTouchAdHierarchy(row)
                  const protectionKind = getAttributionProtectionKind(row)

                  return (
                    <Table.Row
                      key={row.id}
                      onClick={() => onInspectRecord(row)}
                      className="cursor-pointer transition-colors hover:bg-ui-bg-subtle/60"
                      data-testid={`tracking-attr-row-${row.id}`}
                    >
                      <Table.Cell>
                        <div className="space-y-1">
                          <Badge color={TRACKING_ENTITY_COLOR[row.entity_type]} size="2xsmall">
                            {getTrackingEntityLabel(row.entity_type, locale)}
                          </Badge>
                          <div className="flex items-center gap-1">
                            <span
                              className="max-w-[160px] truncate font-mono text-xs text-ui-fg-base"
                              title={row.entity_id}
                            >
                              {row.entity_id}
                            </span>
                            <Button
                              type="button"
                              size="small"
                              variant="transparent"
                              aria-label={t('d4u.tracking.actions.copyEntityIdAria')}
                              onClick={e => {
                                e.stopPropagation()
                                void handleCopyEntityId(row.entity_id)
                              }}
                            >
                              {copiedId === row.entity_id ? (
                                <Check className="h-3 w-3 text-emerald-600" />
                              ) : (
                                <SquareTwoStack className="h-3 w-3" />
                              )}
                            </Button>
                          </div>
                        </div>
                      </Table.Cell>

                      <Table.Cell>
                        <div className="space-y-0.5 text-xs">
                          <div
                            className="max-w-[170px] truncate font-mono text-ui-fg-base"
                            title={row.customer_id ?? undefined}
                          >
                            {row.customer_id
                              ? t('d4u.tracking.attributions.customerShort', { id: row.customer_id })
                              : t('d4u.tracking.attributions.noCustomer')}
                          </div>
                          {row.anonymous_id && (
                            <div
                              className="max-w-[170px] truncate font-mono text-[11px] text-ui-fg-muted"
                              title={row.anonymous_id}
                            >
                              {t('d4u.tracking.attributions.anonShort', { id: row.anonymous_id })}
                            </div>
                          )}
                        </div>
                      </Table.Cell>

                      <Table.Cell>
                        <div className="space-y-0.5 text-xs">
                          <div className="max-w-[190px] truncate text-ui-fg-base" title={firstUtm}>
                            <span className="text-ui-fg-muted">
                              {t('d4u.tracking.attributions.firstTouchPrefix')}{' '}
                            </span>
                            {firstUtm || '—'}
                          </div>
                          <div className="max-w-[190px] truncate text-ui-fg-subtle" title={lastUtm}>
                            <span className="text-ui-fg-muted">
                              {t('d4u.tracking.attributions.lastTouchPrefix')}{' '}
                            </span>
                            {lastUtm || '—'}
                          </div>
                        </div>
                      </Table.Cell>

                      <Table.Cell data-testid={`tracking-attr-hierarchy-${row.id}`}>
                        {!adHierarchy.first && !adHierarchy.last ? (
                          <span className="text-xs text-ui-fg-muted">—</span>
                        ) : (
                          <div className="space-y-0.5">
                            {adHierarchy.first && (
                              <TouchAdHierarchyLine
                                prefix={t('d4u.tracking.attributions.firstTouchPrefix')}
                                group={adHierarchy.first}
                                testId={`tracking-attr-first-ad-${row.id}`}
                              />
                            )}
                            {adHierarchy.last && (
                              <TouchAdHierarchyLine
                                prefix={t('d4u.tracking.attributions.lastTouchPrefix')}
                                group={adHierarchy.last}
                                testId={`tracking-attr-last-ad-${row.id}`}
                              />
                            )}
                          </div>
                        )}
                      </Table.Cell>

                      <Table.Cell>
                        {clickIds.length === 0 ? (
                          <span className="text-xs text-ui-fg-muted">—</span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {clickIds.map(item => (
                              <Badge
                                key={item.key}
                                color={
                                  item.key === 'fbclid'
                                    ? 'blue'
                                    : item.key === 'gclid'
                                      ? 'green'
                                      : item.key === 'ttclid'
                                        ? 'purple'
                                        : 'grey'
                                }
                                size="2xsmall"
                                className="font-mono"
                                title={`${item.key}: ${item.value}`}
                              >
                                {item.key}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </Table.Cell>

                      <Table.Cell>
                        <div className="space-y-1">
                          <Badge
                            color={
                              protectionKind === 'crm_locked'
                                ? 'purple'
                                : protectionKind === 'unlocked'
                                  ? 'grey'
                                  : 'blue'
                            }
                            size="2xsmall"
                            data-testid={`tracking-attr-lock-${row.id}`}
                          >
                            {protectionKind !== 'unlocked' && (
                              <LockClosedSolid className="mr-1 h-3 w-3" />
                            )}
                            {protectionKind === 'crm_locked'
                              ? t('d4u.tracking.attributions.crmLockedBadge')
                              : protectionKind === 'session_first_touch_locked'
                                ? t('d4u.tracking.attributions.sessionFirstTouchLockedBadge')
                                : protectionKind === 'source_locked'
                                  ? t('d4u.tracking.attributions.sourceLockedBadge')
                                  : t('d4u.tracking.attributions.unlockedBadge')}
                          </Badge>
                          {row.crm_contact_id && (
                            <div
                              className="max-w-[150px] truncate font-mono text-[11px] text-ui-fg-subtle"
                              title={row.crm_contact_id}
                            >
                              CRM: {row.crm_contact_id}
                            </div>
                          )}
                        </div>
                      </Table.Cell>

                      <Table.Cell className="whitespace-nowrap text-xs text-ui-fg-subtle tabular-nums">
                        {formatTrackingDateTime(row.updated_at || row.created_at, locale)}
                      </Table.Cell>

                      <Table.Cell className="text-right">
                        <Button
                          type="button"
                          size="small"
                          variant="secondary"
                          onClick={e => {
                            e.stopPropagation()
                            onInspectRecord(row)
                          }}
                          data-testid={`tracking-attr-inspect-${row.id}`}
                        >
                          <Eye />
                          {t('d4u.tracking.actions.inspect')}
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
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ui-border-base px-4 py-3 text-xs text-ui-fg-subtle">
          <div className="flex flex-wrap items-center gap-2">
            <span className="tabular-nums" data-testid="tracking-attr-range">
              {t('d4u.tracking.pagination.range', {
                start: pagination.start,
                end: pagination.end,
                total: count,
              })}
            </span>
            {pagination.hitOffsetCap && (
              <span className="text-amber-700 dark:text-amber-300" data-testid="tracking-attr-offset-cap">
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
              data-testid="tracking-attr-prev-btn"
            >
              {t('d4u.common.previous')}
            </Button>
            <Button
              type="button"
              size="small"
              variant="secondary"
              disabled={!pagination.hasNext || loading}
              onClick={() => setOffset(pagination.nextOffset)}
              data-testid="tracking-attr-next-btn"
            >
              {t('d4u.common.next')}
            </Button>
          </div>
        </div>
      </Container>
    </div>
  )
}
