import {
  Alert,
  Badge,
  Button,
  Container,
  Heading,
  Skeleton,
  StatusBadge,
  Text,
  clx,
} from '@medusajs/ui'
import {
  ArrowPath,
  BoltSolid,
  CheckCircleSolid,
  LockClosedSolid,
  ShieldCheck,
} from '@medusajs/icons'
import { useAdminI18n } from '../../lib/admin-i18n'
import {
  TRACKING_MODE_COLOR,
  TRACKING_STATUSES,
  TRACKING_STATUS_COLOR,
  evaluateTrackingChannelReadiness,
  formatSuccessRate,
  getTrackingAdapterLabel,
  getTrackingModeLabel,
  getTrackingStatusLabel,
  localizeTrackingWarning,
} from '../../lib/tracking-api'
import type {
  AdminTrackingOverviewResponse,
  TrackingMode,
  TrackingOutboxStatus,
} from '../../../shared/contracts/tracking'

export type TrackingOverviewState = 'loading' | 'ready' | 'refreshing' | 'stale_error' | 'error'

interface TrackingOverviewSectionProps {
  overview: AdminTrackingOverviewResponse | null
  overviewState: TrackingOverviewState
  error: string | null
  isSuperAdmin: boolean
  canWrite: boolean
  dispatching: boolean
  activeStatusFilter: '' | TrackingOutboxStatus
  onRefresh: () => void
  onDispatch: () => void
  onSelectStatusFilter: (status: '' | TrackingOutboxStatus) => void
}

const MODE_BANNER_CLASSES: Record<TrackingMode, string> = {
  dry_run:
    'border-amber-500/40 bg-amber-50/70 text-amber-950 dark:border-amber-500/35 dark:bg-amber-950/30 dark:text-amber-100',
  test:
    'border-blue-500/40 bg-blue-50/70 text-blue-950 dark:border-blue-500/35 dark:bg-blue-950/30 dark:text-blue-100',
  production:
    'border-emerald-500/40 bg-emerald-50/70 text-emerald-950 dark:border-emerald-500/35 dark:bg-emerald-950/30 dark:text-emerald-100',
}

export function TrackingOverviewSection({
  overview,
  overviewState,
  error,
  isSuperAdmin,
  canWrite,
  dispatching,
  activeStatusFilter,
  onRefresh,
  onDispatch,
  onSelectStatusFilter,
}: TrackingOverviewSectionProps) {
  const { t, locale } = useAdminI18n()

  const loading = overviewState === 'loading' || overviewState === 'refreshing'
  const isStale = overviewState === 'stale_error'
  const mode = overview?.mode ?? 'dry_run'
  const isEnabled = (overview?.enabled_adapters.length ?? 0) > 0
  const readiness = overview ? evaluateTrackingChannelReadiness(overview) : null
  const totalCount = overview
    ? TRACKING_STATUSES.reduce((sum, status) => sum + (overview.counts[status] ?? 0), 0)
    : 0

  return (
    <div className="space-y-4">
      {/* Header & Role / Operations Bar */}
      <Container className="p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Heading level="h1" className="text-xl font-semibold tracking-tight text-ui-fg-base">
                {t('d4u.tracking.title')}
              </Heading>
              {isSuperAdmin ? (
                <Badge color="purple" size="2xsmall" data-testid="tracking-role-superadmin">
                  <ShieldCheck className="mr-1 h-3 w-3" />
                  {t('d4u.tracking.role.superAdmin')}
                </Badge>
              ) : (
                <Badge color="grey" size="2xsmall" data-testid="tracking-role-readonly">
                  <LockClosedSolid className="mr-1 h-3 w-3" />
                  {t('d4u.tracking.role.readOnly')}
                </Badge>
              )}
              {overview && (
                <Badge
                  color={isStale ? 'orange' : TRACKING_MODE_COLOR[overview.mode]}
                  size="2xsmall"
                  data-testid="tracking-header-mode-badge"
                >
                  {isStale
                    ? t('d4u.tracking.overview.staleModeBadge', {
                        mode: getTrackingModeLabel(overview.mode, locale),
                      })
                    : getTrackingModeLabel(overview.mode, locale)}
                </Badge>
              )}
            </div>
            <Text size="small" className="text-ui-fg-subtle">
              {t('d4u.tracking.subtitle')}
            </Text>
            {!isSuperAdmin && (
              <Text size="xsmall" className="text-ui-fg-muted" data-testid="tracking-readonly-notice">
                {t('d4u.tracking.role.readOnlyHint')}
              </Text>
            )}
            {isSuperAdmin && !canWrite && (
              <Text size="xsmall" className="text-amber-700 dark:text-amber-300" data-testid="tracking-writes-paused-notice">
                {t('d4u.tracking.overview.writesPausedHint')}
              </Text>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="small"
              variant="secondary"
              disabled={loading}
              onClick={onRefresh}
              data-testid="tracking-refresh-btn"
            >
              <ArrowPath />
              {loading ? t('d4u.common.refreshing') : t('d4u.common.refresh')}
            </Button>

            {isSuperAdmin && (
              <Button
                type="button"
                size="small"
                variant="primary"
                disabled={dispatching || !canWrite}
                isLoading={dispatching}
                onClick={onDispatch}
                data-testid="tracking-dispatch-btn"
              >
                <BoltSolid />
                {dispatching
                  ? t('d4u.tracking.actions.dispatching')
                  : t('d4u.tracking.actions.dispatch')}
              </Button>
            )}
          </div>
        </div>
      </Container>

      {/* Safety Posture Banner + KPI Cards */}
      {overviewState === 'loading' && !overview ? (
        <Container className="space-y-4 p-5">
          <Skeleton className="h-20 w-full" />
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        </Container>
      ) : overviewState === 'error' && !overview ? (
        <Container className="space-y-3 p-5">
          <Alert variant="error" data-testid="tracking-overview-error">
            <div className="space-y-1 text-xs">
              <div>{error || t('d4u.tracking.errors.loadOverview')}</div>
              {isSuperAdmin && <div>{t('d4u.tracking.overview.writesPausedHint')}</div>}
            </div>
          </Alert>
          <div>
            <Button
              type="button"
              size="small"
              variant="secondary"
              onClick={onRefresh}
              data-testid="tracking-overview-retry-btn"
            >
              <ArrowPath />
              {t('d4u.common.retry')}
            </Button>
          </div>
        </Container>
      ) : overview && readiness ? (
        <Container className="space-y-4 p-5">
          {isStale && (
            <Alert variant="error" data-testid="tracking-overview-stale-alert">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="space-y-0.5">
                  <div className="font-semibold">{t('d4u.tracking.overview.staleTitle')}</div>
                  <div>{error || t('d4u.tracking.errors.loadOverview')}</div>
                </div>
                <Button
                  type="button"
                  size="small"
                  variant="secondary"
                  onClick={onRefresh}
                  data-testid="tracking-overview-retry-btn"
                >
                  <ArrowPath />
                  {t('d4u.common.retry')}
                </Button>
              </div>
            </Alert>
          )}

          {/* Prominent Safety Posture Banner */}
          <div
            data-testid="tracking-mode-banner"
            className={clx(
              'rounded-lg border p-4 transition-colors',
              isStale
                ? 'border-ui-border-strong bg-ui-bg-subtle/60 text-ui-fg-subtle'
                : !readiness.ready
                  ? 'border-rose-500/40 bg-rose-50/70 text-rose-950 dark:border-rose-500/35 dark:bg-rose-950/30 dark:text-rose-100'
                  : MODE_BANNER_CLASSES[mode]
            )}
          >
            <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  {mode === 'production' && readiness.ready && !isStale ? (
                    <CheckCircleSolid className="h-4 w-4 shrink-0" />
                  ) : (
                    <ShieldCheck className="h-4 w-4 shrink-0" />
                  )}
                  <Text size="small" weight="plus" className="text-current" data-testid="tracking-mode-title">
                    {readiness.ready
                      ? t(`d4u.tracking.modes.${mode}.title`)
                      : t(`d4u.tracking.modes.${mode}.notReadyTitle`)}
                  </Text>
                  <Badge color={TRACKING_MODE_COLOR[mode]} size="2xsmall">
                    {getTrackingModeLabel(mode, locale)}
                  </Badge>
                  {isStale && (
                    <Badge color="orange" size="2xsmall" data-testid="tracking-mode-stale-badge">
                      {t('d4u.tracking.overview.staleBadge')}
                    </Badge>
                  )}
                  {!readiness.ready && (
                    <Badge color="red" size="2xsmall" data-testid="tracking-channel-not-ready-badge">
                      {readiness.reason === 'dry_run_config_warnings'
                        ? t('d4u.tracking.readiness.dryRunConfigErrorBadge')
                        : t('d4u.tracking.readiness.notReadyBadge')}
                    </Badge>
                  )}
                </div>
                <Text size="small" className="text-current/90 leading-relaxed">
                  {readiness.ready
                    ? t(`d4u.tracking.modes.${mode}.description`)
                    : t(`d4u.tracking.readiness.${readiness.reason}`)}
                </Text>
              </div>

              {/* Runtime Posture Chips */}
              <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                <div className="flex items-center gap-1.5 rounded-md border border-ui-border-base bg-ui-bg-base/90 px-2.5 py-1 text-xs text-ui-fg-base">
                  <span className="text-ui-fg-subtle">{t('d4u.tracking.overview.switchLabel')}</span>
                  <StatusBadge color={isEnabled ? 'green' : 'grey'}>
                    {isEnabled ? t('d4u.common.enabled') : t('d4u.common.disabled')}
                  </StatusBadge>
                </div>

                <div
                  className="flex items-center gap-1.5 rounded-md border border-ui-border-base bg-ui-bg-base/90 px-2.5 py-1 text-xs text-ui-fg-base"
                  data-testid="tracking-readiness-indicator"
                >
                  <span className="text-ui-fg-subtle">{t('d4u.tracking.overview.readinessLabel')}</span>
                  <Badge
                    color={
                      !readiness.ready
                        ? 'red'
                        : mode === 'dry_run'
                          ? 'orange'
                          : 'green'
                    }
                    size="2xsmall"
                  >
                    {!readiness.ready
                      ? t('d4u.tracking.readiness.blockedShort')
                      : mode === 'dry_run'
                        ? t('d4u.tracking.readiness.localOnlyShort')
                        : t('d4u.tracking.readiness.readyShort')}
                  </Badge>
                </div>

                <div
                  className="flex items-center gap-1.5 rounded-md border border-ui-border-base bg-ui-bg-base/90 px-2.5 py-1 text-xs text-ui-fg-base"
                  data-testid="tracking-testcode-indicator"
                >
                  <span className="text-ui-fg-subtle">{t('d4u.tracking.overview.testCodeLabel')}</span>
                  <Badge
                    color={
                      overview.test_code_configured
                        ? 'blue'
                        : mode === 'test'
                          ? 'red'
                          : 'grey'
                    }
                    size="2xsmall"
                  >
                    {overview.test_code_configured
                      ? t('d4u.tracking.overview.testCodeConfigured')
                      : t('d4u.tracking.overview.testCodeMissing')}
                  </Badge>
                </div>

                <div
                  className="flex flex-wrap items-center gap-1.5 rounded-md border border-ui-border-base bg-ui-bg-base/90 px-2.5 py-1 text-xs text-ui-fg-base"
                  data-testid="tracking-adapters-indicator"
                >
                  <span className="text-ui-fg-subtle">{t('d4u.tracking.overview.adaptersLabel')}</span>
                  {overview.enabled_adapters.length > 0 ? (
                    overview.enabled_adapters.map(adapter => (
                      <Badge key={adapter} color="green" size="2xsmall">
                        {getTrackingAdapterLabel(adapter, locale)}
                      </Badge>
                    ))
                  ) : (
                    <Badge color="grey" size="2xsmall">
                      {t('d4u.tracking.overview.noEnabledAdapters')}
                    </Badge>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Backend Security Warnings (single Alert icon only, localized) */}
          {overview.warnings.length > 0 && (
            <Alert variant="warning" data-testid="tracking-warnings-alert">
              <div className="space-y-1">
                <div className="text-xs font-semibold">
                  {t('d4u.tracking.overview.warningsTitle')}
                </div>
                <ul className="list-disc space-y-0.5 pl-4 text-xs">
                  {overview.warnings.map((warning, index) => (
                    <li key={`${index}-${warning}`}>
                      {localizeTrackingWarning(warning, locale)}
                    </li>
                  ))}
                </ul>
              </div>
            </Alert>
          )}

          {/* KPI Summary Row: 24h Live Success Rate + 5 Clickable Status Filter Cards */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text size="xsmall" weight="plus" className="text-ui-fg-subtle">
                {t('d4u.tracking.overview.kpiHeading', { total: totalCount })}
              </Text>
              <Text size="xsmall" className="text-ui-fg-muted">
                {t('d4u.tracking.overview.kpiClickHint')}
              </Text>
            </div>

            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
              {/* 24h Real Delivery Success Rate */}
              <div
                data-testid="tracking-kpi-success-rate"
                className="flex flex-col justify-between rounded-lg border border-ui-border-base bg-ui-bg-subtle/40 p-3.5"
              >
                <Text size="xsmall" className="text-ui-fg-subtle">
                  {t('d4u.tracking.overview.successRate24h')}
                </Text>
                <div className="mt-2">
                  <Text
                    size="large"
                    weight="plus"
                    className={clx(
                      'text-xl font-semibold tabular-nums',
                      overview.success_rate_24h === null
                        ? 'text-ui-fg-muted'
                        : overview.success_rate_24h >= 0.95
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : overview.success_rate_24h >= 0.8
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-rose-600 dark:text-rose-400'
                    )}
                  >
                    {formatSuccessRate(overview.success_rate_24h, locale)}
                  </Text>
                  <Text size="xsmall" className="mt-0.5 text-ui-fg-muted">
                    {overview.success_rate_24h === null
                      ? t('d4u.tracking.overview.noLiveAttempts')
                      : t('d4u.tracking.overview.liveAttemptsOnly')}
                  </Text>
                </div>
              </div>

              {/* 5 Outbox Status Cards */}
              {TRACKING_STATUSES.map(status => {
                const count = overview.counts[status] ?? 0
                const isActive = activeStatusFilter === status
                return (
                  <button
                    key={status}
                    type="button"
                    aria-pressed={isActive}
                    data-testid={`tracking-kpi-${status}`}
                    onClick={() => onSelectStatusFilter(isActive ? '' : status)}
                    className={clx(
                      'flex flex-col justify-between rounded-lg border p-3.5 text-left transition-all',
                      'hover:border-ui-border-strong hover:bg-ui-bg-subtle/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ui-fg-interactive',
                      isActive
                        ? 'border-ui-fg-interactive bg-ui-bg-subtle ring-1 ring-ui-fg-interactive'
                        : 'border-ui-border-base bg-ui-bg-base'
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <StatusBadge color={TRACKING_STATUS_COLOR[status]}>
                        {getTrackingStatusLabel(status, locale)}
                      </StatusBadge>
                    </div>
                    <div className="mt-2 flex items-baseline justify-between gap-2">
                      <Text
                        size="large"
                        weight="plus"
                        className="text-xl font-semibold text-ui-fg-base tabular-nums"
                      >
                        {count}
                      </Text>
                      {isActive && (
                        <Text size="xsmall" className="text-ui-fg-interactive font-medium">
                          {t('d4u.tracking.overview.filteredTag')}
                        </Text>
                      )}
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
        </Container>
      ) : null}
    </div>
  )
}
