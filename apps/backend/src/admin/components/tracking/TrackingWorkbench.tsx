import { useCallback, useEffect, useRef, useState } from 'react'
import { Prompt, Tabs, toast } from '@medusajs/ui'
import { translateAdmin, useAdminI18n } from '../../lib/admin-i18n'
import { useStaffAccess } from '../../lib/staff-boundary'
import {
  DEFAULT_DISPATCH_LIMIT,
  TrackingApiError,
  canPerformTrackingWrite,
  isAuthOrAccessError,
  isEventReplayable,
  mapTrackingErrorMessage,
  trackingApi,
} from '../../lib/tracking-api'
import type {
  AdminTrackingOverviewResponse,
  TrackingAttributionRecord,
  TrackingOutboxEvent,
  TrackingOutboxStatus,
} from '../../../shared/contracts/tracking'
import {
  TrackingOverviewSection,
  type TrackingOverviewState,
} from './TrackingOverviewSection'
import { TrackingEventsTab } from './TrackingEventsTab'
import { TrackingAttributionsTab } from './TrackingAttributionsTab'
import { TrackingEventDrawer } from './TrackingEventDrawer'
import { TrackingAttributionDrawer } from './TrackingAttributionDrawer'

type TrackingTab = 'events' | 'attributions'

export type ReplayableEventTarget = Pick<TrackingOutboxEvent, 'id' | 'event_id' | 'status'>

type PendingProductionAction =
  | { kind: 'dispatch' }
  | { kind: 'replay'; event: ReplayableEventTarget }

export function TrackingWorkbench() {
  const { t, locale } = useAdminI18n('d4u.nav.tracking')
  const access = useStaffAccess()
  const isSuperAdmin = canPerformTrackingWrite(access?.grant)

  const [overview, setOverview] = useState<AdminTrackingOverviewResponse | null>(null)
  const [overviewState, setOverviewState] = useState<TrackingOverviewState>('loading')
  const [overviewError, setOverviewError] = useState<string | null>(null)
  const [dispatching, setDispatching] = useState(false)
  const [replayingIds, setReplayingIds] = useState<ReadonlySet<string>>(() => new Set())
  const [pendingProdAction, setPendingProdAction] = useState<PendingProductionAction | null>(null)

  const [activeTab, setActiveTab] = useState<TrackingTab>('events')
  const [statusFilter, setStatusFilter] = useState<'' | TrackingOutboxStatus>('')
  const [refreshTick, setRefreshTick] = useState(0)

  const [selectedEventId, setSelectedEventId] = useState<string | null>(null)
  const [selectedAttribution, setSelectedAttribution] = useState<TrackingAttributionRecord | null>(
    null
  )

  const overviewReqSeqRef = useRef(0)
  const hasOverviewRef = useRef(false)
  const isSuperAdminRef = useRef(isSuperAdmin)
  const isOverviewFreshRef = useRef(false)
  const overviewModeRef = useRef<AdminTrackingOverviewResponse['mode'] | null>(null)
  const refreshAccessRef = useRef<(() => Promise<void>) | undefined>(undefined)
  const dispatchInFlightRef = useRef(false)
  const inFlightReplaysRef = useRef<Set<string>>(new Set())

  const isOverviewFresh = overview !== null && overviewState === 'ready'
  const canWrite = isSuperAdmin && isOverviewFresh

  hasOverviewRef.current = overview !== null
  isSuperAdminRef.current = isSuperAdmin
  isOverviewFreshRef.current = isOverviewFresh
  overviewModeRef.current = overview?.mode ?? null
  refreshAccessRef.current = access?.refreshAccess

  const handleAccessError = useCallback((err: unknown) => {
    if (isAuthOrAccessError(err)) {
      void refreshAccessRef.current?.()
    }
  }, [])

  const loadOverview = useCallback(async () => {
    const seq = ++overviewReqSeqRef.current
    setOverviewState(hasOverviewRef.current ? 'refreshing' : 'loading')
    setOverviewError(null)
    try {
      const response = await trackingApi.getOverview()
      if (seq !== overviewReqSeqRef.current) return
      setOverview(response)
      setOverviewState('ready')
      setOverviewError(null)
    } catch (err) {
      if (seq !== overviewReqSeqRef.current) return
      handleAccessError(err)
      setOverviewError(
        mapTrackingErrorMessage(err, translateAdmin('d4u.tracking.errors.loadOverview'), locale)
      )
      setOverviewState(hasOverviewRef.current ? 'stale_error' : 'error')
      setPendingProdAction(null)
    }
  }, [locale, handleAccessError])

  useEffect(() => {
    void loadOverview()
  }, [loadOverview, refreshTick])

  useEffect(() => {
    if (!canWrite && pendingProdAction) {
      setPendingProdAction(null)
    }
  }, [canWrite, pendingProdAction])

  const handleRefreshAll = useCallback(() => {
    setRefreshTick(prev => prev + 1)
  }, [])

  const executeDispatch = useCallback(async () => {
    if (!isSuperAdminRef.current || !isOverviewFreshRef.current || dispatchInFlightRef.current) {
      return
    }
    dispatchInFlightRef.current = true
    setDispatching(true)
    try {
      const result = await trackingApi.dispatch(DEFAULT_DISPATCH_LIMIT)
      if (result.processed > 0) {
        toast.success(t('d4u.tracking.toasts.dispatchSuccess', { count: result.processed }))
      } else {
        toast.info(t('d4u.tracking.toasts.dispatchZero'))
      }
      setRefreshTick(prev => prev + 1)
    } catch (err) {
      handleAccessError(err)
      toast.error(
        mapTrackingErrorMessage(err, translateAdmin('d4u.tracking.errors.dispatchFailed'), locale)
      )
    } finally {
      dispatchInFlightRef.current = false
      setDispatching(false)
    }
  }, [t, locale, handleAccessError])

  const executeReplay = useCallback(
    async (target: ReplayableEventTarget) => {
      if (
        !isSuperAdminRef.current ||
        !isOverviewFreshRef.current ||
        !isEventReplayable(target.status) ||
        inFlightReplaysRef.current.has(target.id)
      ) {
        return
      }
      inFlightReplaysRef.current.add(target.id)
      setReplayingIds(new Set(inFlightReplaysRef.current))
      try {
        const result = await trackingApi.replayEvent(target.id)
        toast.success(t('d4u.tracking.toasts.replaySuccess', { id: result.event_id }))
        setRefreshTick(prev => prev + 1)
      } catch (err) {
        handleAccessError(err)
        toast.error(
          mapTrackingErrorMessage(err, translateAdmin('d4u.tracking.errors.replayFailed'), locale)
        )
        if (
          err instanceof TrackingApiError &&
          (err.status === 409 || err.code === 'EVENT_NOT_REPLAYABLE')
        ) {
          setRefreshTick(prev => prev + 1)
        }
      } finally {
        inFlightReplaysRef.current.delete(target.id)
        setReplayingIds(new Set(inFlightReplaysRef.current))
      }
    },
    [t, locale, handleAccessError]
  )

  const handleRequestDispatch = useCallback(() => {
    if (!isSuperAdminRef.current || !isOverviewFreshRef.current || dispatchInFlightRef.current) {
      return
    }
    if (overviewModeRef.current === 'production') {
      setPendingProdAction({ kind: 'dispatch' })
      return
    }
    void executeDispatch()
  }, [executeDispatch])

  const handleRequestReplay = useCallback(
    (target: ReplayableEventTarget) => {
      if (
        !isSuperAdminRef.current ||
        !isOverviewFreshRef.current ||
        !isEventReplayable(target.status) ||
        inFlightReplaysRef.current.has(target.id)
      ) {
        return
      }
      if (overviewModeRef.current === 'production') {
        setPendingProdAction({ kind: 'replay', event: target })
        return
      }
      void executeReplay(target)
    },
    [executeReplay]
  )

  const handleConfirmProductionAction = useCallback(() => {
    const action = pendingProdAction
    setPendingProdAction(null)
    if (!action || !isSuperAdminRef.current || !isOverviewFreshRef.current) return
    if (action.kind === 'dispatch') {
      void executeDispatch()
    } else {
      void executeReplay(action.event)
    }
  }, [pendingProdAction, executeDispatch, executeReplay])

  const handleSelectStatusFromKpi = useCallback((nextStatus: '' | TrackingOutboxStatus) => {
    setActiveTab('events')
    setStatusFilter(nextStatus)
  }, [])

  const prodConfirmDescription =
    pendingProdAction?.kind === 'dispatch'
      ? t('d4u.tracking.confirmProd.dispatchDesc')
      : pendingProdAction?.kind === 'replay' && pendingProdAction.event.status === 'skipped_dry_run'
        ? t('d4u.tracking.confirmProd.replayDryRunDesc', {
            id: pendingProdAction.event.event_id,
          })
        : pendingProdAction?.kind === 'replay'
          ? t('d4u.tracking.confirmProd.replayDesc', {
              id: pendingProdAction.event.event_id,
            })
          : ''

  return (
    <div
      className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 pb-10"
      data-testid="tracking-workbench"
    >
      <TrackingOverviewSection
        overview={overview}
        overviewState={overviewState}
        error={overviewError}
        isSuperAdmin={isSuperAdmin}
        canWrite={canWrite}
        dispatching={dispatching}
        activeStatusFilter={statusFilter}
        onRefresh={handleRefreshAll}
        onDispatch={handleRequestDispatch}
        onSelectStatusFilter={handleSelectStatusFromKpi}
      />

      <Tabs value={activeTab} onValueChange={val => setActiveTab(val as TrackingTab)}>
        <Tabs.List className="mb-1 flex flex-wrap gap-1">
          <Tabs.Trigger value="events" data-testid="tracking-tab-events">
            {t('d4u.tracking.tabs.events')}
          </Tabs.Trigger>
          <Tabs.Trigger value="attributions" data-testid="tracking-tab-attributions">
            {t('d4u.tracking.tabs.attributions')}
          </Tabs.Trigger>
        </Tabs.List>

        <Tabs.Content value="events" className="pt-4">
          <TrackingEventsTab
            statusFilter={statusFilter}
            onStatusFilterChange={setStatusFilter}
            isSuperAdmin={isSuperAdmin}
            canWrite={canWrite}
            replayingIds={replayingIds}
            refreshTick={refreshTick}
            onInspectEvent={id => setSelectedEventId(id)}
            onRequestReplay={handleRequestReplay}
            onAccessError={handleAccessError}
          />
        </Tabs.Content>

        <Tabs.Content value="attributions" className="pt-4">
          <TrackingAttributionsTab
            refreshTick={refreshTick}
            onInspectRecord={record => setSelectedAttribution(record)}
            onAccessError={handleAccessError}
          />
        </Tabs.Content>
      </Tabs>

      <TrackingEventDrawer
        eventId={selectedEventId}
        isSuperAdmin={isSuperAdmin}
        canWrite={canWrite}
        replayingIds={replayingIds}
        refreshTick={refreshTick}
        onClose={() => setSelectedEventId(null)}
        onRequestReplay={handleRequestReplay}
        onAccessError={handleAccessError}
      />

      <TrackingAttributionDrawer
        record={selectedAttribution}
        onClose={() => setSelectedAttribution(null)}
      />

      {/* Production Mode Delivery Confirmation Dialog (P1-2) */}
      <Prompt
        open={Boolean(pendingProdAction)}
        onOpenChange={open => {
          if (!open) setPendingProdAction(null)
        }}
      >
        <Prompt.Content data-testid="tracking-prod-confirm-dialog">
          <Prompt.Header>
            <Prompt.Title>
              {pendingProdAction?.kind === 'dispatch'
                ? t('d4u.tracking.confirmProd.dispatchTitle')
                : t('d4u.tracking.confirmProd.replayTitle')}
            </Prompt.Title>
            <Prompt.Description>{prodConfirmDescription}</Prompt.Description>
          </Prompt.Header>
          <Prompt.Footer>
            <Prompt.Cancel data-testid="tracking-prod-cancel-btn">
              {t('d4u.common.cancel')}
            </Prompt.Cancel>
            <Prompt.Action
              onClick={handleConfirmProductionAction}
              data-testid="tracking-prod-confirm-btn"
            >
              {t('d4u.tracking.confirmProd.confirmAction')}
            </Prompt.Action>
          </Prompt.Footer>
        </Prompt.Content>
      </Prompt>
    </div>
  )
}
