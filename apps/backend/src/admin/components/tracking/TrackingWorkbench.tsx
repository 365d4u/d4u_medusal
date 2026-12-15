import { useCallback, useEffect, useRef, useState } from 'react'
import { Prompt, Tabs, toast } from '@medusajs/ui'
import { translateAdmin, useAdminI18n } from '../../lib/admin-i18n'
import { useStaffAccess } from '../../lib/staff-boundary'
import {
  DEFAULT_DISPATCH_LIMIT,
  TrackingApiError,
  canPerformTrackingWrite,
  evaluateTrackingChannelReadiness,
  getTrackingModeLabel,
  isAuthOrAccessError,
  isEventReplayable,
  mapTrackingErrorMessage,
  trackingApi,
} from '../../lib/tracking-api'
import type {
  AdminTrackingOverviewResponse,
  TrackingAttributionRecord,
  TrackingMode,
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

type PendingConfirmAction =
  | {
      kind: 'dispatch'
      previousMode: TrackingMode | null
      latestOverview: AdminTrackingOverviewResponse
    }
  | {
      kind: 'replay'
      event: ReplayableEventTarget
      previousMode: TrackingMode | null
      latestOverview: AdminTrackingOverviewResponse
    }

export function TrackingWorkbench() {
  const { t, locale } = useAdminI18n('d4u.nav.tracking')
  const access = useStaffAccess()
  const isSuperAdmin = canPerformTrackingWrite(access?.grant)

  const [overview, setOverview] = useState<AdminTrackingOverviewResponse | null>(null)
  const [overviewState, setOverviewState] = useState<TrackingOverviewState>('loading')
  const [overviewError, setOverviewError] = useState<string | null>(null)
  const [dispatching, setDispatching] = useState(false)
  const [replayingIds, setReplayingIds] = useState<ReadonlySet<string>>(() => new Set())
  const [pendingConfirmAction, setPendingConfirmAction] = useState<PendingConfirmAction | null>(
    null
  )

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
  const overviewModeRef = useRef<TrackingMode | null>(null)
  const refreshAccessRef = useRef<(() => Promise<void>) | undefined>(undefined)
  const dispatchInFlightRef = useRef(false)
  const inFlightReplaysRef = useRef<Set<string>>(new Set())
  const pendingConfirmActionRef = useRef<PendingConfirmAction | null>(null)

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

  const releaseActionLock = useCallback((action: PendingConfirmAction) => {
    if (action.kind === 'dispatch') {
      dispatchInFlightRef.current = false
      setDispatching(false)
    } else {
      inFlightReplaysRef.current.delete(action.event.id)
      setReplayingIds(new Set(inFlightReplaysRef.current))
    }
  }, [])

  const clearPendingConfirmAndRelease = useCallback(() => {
    const action = pendingConfirmActionRef.current
    if (!action) return
    pendingConfirmActionRef.current = null
    setPendingConfirmAction(null)
    releaseActionLock(action)
  }, [releaseActionLock])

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
      clearPendingConfirmAndRelease()
    }
  }, [locale, handleAccessError, clearPendingConfirmAndRelease])

  useEffect(() => {
    void loadOverview()
  }, [loadOverview, refreshTick])

  useEffect(() => {
    if (!canWrite && pendingConfirmActionRef.current) {
      clearPendingConfirmAndRelease()
    }
  }, [canWrite, clearPendingConfirmAndRelease])

  const handleRefreshAll = useCallback(() => {
    setRefreshTick(prev => prev + 1)
  }, [])

  // Pre-submit live overview check (P1-2): prevents silent dry_run -> production mode switches from bypassing confirmation.
  const verifyOverviewBeforeWrite = useCallback(async (): Promise<{
    previousMode: TrackingMode | null
    latestOverview: AdminTrackingOverviewResponse
  } | null> => {
    const previousMode = overviewModeRef.current
    const seq = ++overviewReqSeqRef.current
    try {
      const latestOverview = await trackingApi.getOverview()
      if (seq === overviewReqSeqRef.current) {
        setOverview(latestOverview)
        setOverviewState('ready')
        setOverviewError(null)
        hasOverviewRef.current = true
        isOverviewFreshRef.current = true
        overviewModeRef.current = latestOverview.mode
      }
      return { previousMode, latestOverview }
    } catch (err) {
      handleAccessError(err)
      const message = mapTrackingErrorMessage(
        err,
        translateAdmin('d4u.tracking.errors.verifyOverviewBeforeWrite'),
        locale
      )
      if (seq === overviewReqSeqRef.current) {
        setOverviewError(message)
        setOverviewState(hasOverviewRef.current ? 'stale_error' : 'error')
        isOverviewFreshRef.current = false
      }
      toast.error(message)
      return null
    }
  }, [handleAccessError, locale])

  // Assumes dispatchInFlightRef.current is already locked by caller.
  const executeDispatchLocked = useCallback(async () => {
    try {
      if (!isSuperAdminRef.current || !isOverviewFreshRef.current) return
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

  // Assumes target.id is already locked in inFlightReplaysRef by caller.
  const executeReplayLocked = useCallback(
    async (target: ReplayableEventTarget) => {
      try {
        if (
          !isSuperAdminRef.current ||
          !isOverviewFreshRef.current ||
          !isEventReplayable(target.status)
        ) {
          return
        }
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

  const handleRequestDispatch = useCallback(async () => {
    if (
      !isSuperAdminRef.current ||
      !isOverviewFreshRef.current ||
      dispatchInFlightRef.current ||
      pendingConfirmActionRef.current
    ) {
      return
    }
    dispatchInFlightRef.current = true
    setDispatching(true)

    const verified = await verifyOverviewBeforeWrite()
    if (!verified || !isSuperAdminRef.current) {
      dispatchInFlightRef.current = false
      setDispatching(false)
      return
    }

    const { previousMode, latestOverview } = verified
    const modeChanged = previousMode !== null && latestOverview.mode !== previousMode
    if (latestOverview.mode === 'production' || modeChanged) {
      if (pendingConfirmActionRef.current) {
        dispatchInFlightRef.current = false
        setDispatching(false)
        return
      }
      const action: PendingConfirmAction = {
        kind: 'dispatch',
        previousMode,
        latestOverview,
      }
      pendingConfirmActionRef.current = action
      setPendingConfirmAction(action)
      return
    }

    await executeDispatchLocked()
  }, [verifyOverviewBeforeWrite, executeDispatchLocked])

  const handleRequestReplay = useCallback(
    async (target: ReplayableEventTarget) => {
      if (
        !isSuperAdminRef.current ||
        !isOverviewFreshRef.current ||
        !isEventReplayable(target.status) ||
        inFlightReplaysRef.current.has(target.id) ||
        pendingConfirmActionRef.current
      ) {
        return
      }
      inFlightReplaysRef.current.add(target.id)
      setReplayingIds(new Set(inFlightReplaysRef.current))

      const verified = await verifyOverviewBeforeWrite()
      if (!verified || !isSuperAdminRef.current) {
        inFlightReplaysRef.current.delete(target.id)
        setReplayingIds(new Set(inFlightReplaysRef.current))
        return
      }

      const { previousMode, latestOverview } = verified
      const modeChanged = previousMode !== null && latestOverview.mode !== previousMode
      if (latestOverview.mode === 'production' || modeChanged) {
        if (pendingConfirmActionRef.current) {
          inFlightReplaysRef.current.delete(target.id)
          setReplayingIds(new Set(inFlightReplaysRef.current))
          return
        }
        const action: PendingConfirmAction = {
          kind: 'replay',
          event: target,
          previousMode,
          latestOverview,
        }
        pendingConfirmActionRef.current = action
        setPendingConfirmAction(action)
        return
      }

      await executeReplayLocked(target)
    },
    [verifyOverviewBeforeWrite, executeReplayLocked]
  )

  const handleConfirmPendingAction = useCallback(() => {
    const action = pendingConfirmActionRef.current
    if (!action) return
    pendingConfirmActionRef.current = null
    setPendingConfirmAction(null)
    if (!isSuperAdminRef.current || !isOverviewFreshRef.current) {
      releaseActionLock(action)
      return
    }
    if (action.kind === 'dispatch') {
      void executeDispatchLocked()
    } else {
      void executeReplayLocked(action.event)
    }
  }, [releaseActionLock, executeDispatchLocked, executeReplayLocked])

  const handleSelectStatusFromKpi = useCallback((nextStatus: '' | TrackingOutboxStatus) => {
    setActiveTab('events')
    setStatusFilter(nextStatus)
  }, [])

  // Build confirmation dialog title, description, and action label from verified live overview
  const confirmContent = (() => {
    if (!pendingConfirmAction) return null
    const { latestOverview, previousMode } = pendingConfirmAction
    const readiness = evaluateTrackingChannelReadiness(latestOverview)
    const modeChanged = previousMode !== null && previousMode !== latestOverview.mode
    const fromLabel = previousMode ? getTrackingModeLabel(previousMode, locale) : ''
    const toLabel = getTrackingModeLabel(latestOverview.mode, locale)

    if (latestOverview.mode === 'production') {
      const title =
        pendingConfirmAction.kind === 'dispatch'
          ? t('d4u.tracking.confirmProd.dispatchTitle')
          : t('d4u.tracking.confirmProd.replayTitle')
      let description: string
      if (!readiness.ready) {
        description =
          pendingConfirmAction.kind === 'dispatch'
            ? t('d4u.tracking.confirmProd.dispatchNotReadyDesc')
            : t('d4u.tracking.confirmProd.replayNotReadyDesc', {
                id: pendingConfirmAction.event.event_id,
              })
      } else if (pendingConfirmAction.kind === 'dispatch') {
        description = t('d4u.tracking.confirmProd.dispatchDesc')
      } else if (pendingConfirmAction.event.status === 'skipped_dry_run') {
        description = t('d4u.tracking.confirmProd.replayDryRunDesc', {
          id: pendingConfirmAction.event.event_id,
        })
      } else {
        description = t('d4u.tracking.confirmProd.replayDesc', {
          id: pendingConfirmAction.event.event_id,
        })
      }
      if (modeChanged) {
        description = `${t('d4u.tracking.confirmProd.switchedNotice', { from: fromLabel })} ${description}`
      }
      return {
        title,
        description,
        confirmLabel: t('d4u.tracking.confirmProd.confirmAction'),
      }
    }

    return {
      title: t('d4u.tracking.confirmModeChange.title'),
      description: readiness.ready
        ? t('d4u.tracking.confirmModeChange.desc', { from: fromLabel, to: toLabel })
        : t('d4u.tracking.confirmModeChange.descNotReady', { from: fromLabel, to: toLabel }),
      confirmLabel: t('d4u.tracking.confirmModeChange.confirmAction'),
    }
  })()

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
        onDispatch={() => void handleRequestDispatch()}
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
            onRequestReplay={target => void handleRequestReplay(target)}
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
        onRequestReplay={target => void handleRequestReplay(target)}
        onAccessError={handleAccessError}
      />

      <TrackingAttributionDrawer
        record={selectedAttribution}
        onClose={() => setSelectedAttribution(null)}
      />

      {/* Verified Production / Mode-Change Confirmation Dialog (P1-2 & P2-5) */}
      <Prompt
        open={Boolean(pendingConfirmAction)}
        onOpenChange={open => {
          if (!open) clearPendingConfirmAndRelease()
        }}
      >
        <Prompt.Content data-testid="tracking-prod-confirm-dialog">
          <Prompt.Header>
            <Prompt.Title>{confirmContent?.title ?? ''}</Prompt.Title>
            <Prompt.Description>{confirmContent?.description ?? ''}</Prompt.Description>
          </Prompt.Header>
          <Prompt.Footer>
            <Prompt.Cancel
              onClick={clearPendingConfirmAndRelease}
              data-testid="tracking-prod-cancel-btn"
            >
              {t('d4u.common.cancel')}
            </Prompt.Cancel>
            <Prompt.Action
              onClick={handleConfirmPendingAction}
              data-testid="tracking-prod-confirm-btn"
            >
              {confirmContent?.confirmLabel ?? t('d4u.tracking.confirmProd.confirmAction')}
            </Prompt.Action>
          </Prompt.Footer>
        </Prompt.Content>
      </Prompt>
    </div>
  )
}
