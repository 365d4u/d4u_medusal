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
      queueKey: string
      kind: 'dispatch'
      previousMode: TrackingMode | null
      latestOverview: AdminTrackingOverviewResponse
      verifiedSeq: number
    }
  | {
      queueKey: string
      kind: 'replay'
      event: ReplayableEventTarget
      previousMode: TrackingMode | null
      latestOverview: AdminTrackingOverviewResponse
      verifiedSeq: number
    }

interface VerifiedOverviewResult {
  requestSeq: number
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
  const [confirmQueue, setConfirmQueue] = useState<PendingConfirmAction[]>([])

  const [activeTab, setActiveTab] = useState<TrackingTab>('events')
  const [statusFilter, setStatusFilter] = useState<'' | TrackingOutboxStatus>('')
  const [refreshTick, setRefreshTick] = useState(0)

  const [selectedEventId, setSelectedEventId] = useState<string | null>(null)
  const [selectedAttribution, setSelectedAttribution] = useState<TrackingAttributionRecord | null>(
    null
  )

  const mountedRef = useRef(true)
  const overviewReqSeqRef = useRef(0)
  const latestOverviewRef = useRef<AdminTrackingOverviewResponse | null>(null)
  const latestOverviewSeqRef = useRef(0)
  const latestOverviewPromiseRef = useRef<Promise<AdminTrackingOverviewResponse | null> | null>(
    null
  )
  const hasOverviewRef = useRef(false)
  const isSuperAdminRef = useRef(isSuperAdmin)
  const isOverviewFreshRef = useRef(false)
  const overviewModeRef = useRef<TrackingMode | null>(null)
  const refreshAccessRef = useRef<(() => Promise<void>) | undefined>(undefined)
  const dispatchInFlightRef = useRef(false)
  const inFlightReplaysRef = useRef<Set<string>>(new Set())
  const confirmQueueRef = useRef<PendingConfirmAction[]>([])
  const confirmSeqRef = useRef(0)

  const isOverviewFresh = overview !== null && overviewState === 'ready'
  const canWrite = isSuperAdmin && isOverviewFresh
  const activeConfirmAction = confirmQueue[0] ?? null

  hasOverviewRef.current = overview !== null
  isSuperAdminRef.current = isSuperAdmin
  isOverviewFreshRef.current = isOverviewFresh
  overviewModeRef.current = overview?.mode ?? null
  refreshAccessRef.current = access?.refreshAccess

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      ++overviewReqSeqRef.current
      latestOverviewPromiseRef.current = null
      confirmQueueRef.current = []
      dispatchInFlightRef.current = false
      inFlightReplaysRef.current.clear()
    }
  }, [])

  const handleAccessError = useCallback((err: unknown) => {
    if (!mountedRef.current) return
    if (isAuthOrAccessError(err)) {
      void refreshAccessRef.current?.()
    }
  }, [])

  const releaseActionLock = useCallback((action: PendingConfirmAction) => {
    if (action.kind === 'dispatch') {
      dispatchInFlightRef.current = false
      if (mountedRef.current) setDispatching(false)
    } else {
      inFlightReplaysRef.current.delete(action.event.id)
      if (mountedRef.current) setReplayingIds(new Set(inFlightReplaysRef.current))
    }
  }, [])

  const clearConfirmQueueAndReleaseAll = useCallback(() => {
    const queued = confirmQueueRef.current
    if (queued.length === 0) return
    confirmQueueRef.current = []
    if (mountedRef.current) setConfirmQueue([])
    for (const action of queued) {
      releaseActionLock(action)
    }
  }, [releaseActionLock])

  const enqueueConfirmAction = useCallback((action: PendingConfirmAction) => {
    if (!mountedRef.current) return
    confirmQueueRef.current = [...confirmQueueRef.current, action]
    setConfirmQueue([...confirmQueueRef.current])
  }, [])

  const loadOverview = useCallback(async () => {
    if (!mountedRef.current) return
    const seq = ++overviewReqSeqRef.current
    setOverviewState(hasOverviewRef.current ? 'refreshing' : 'loading')
    setOverviewError(null)

    const request = (async (): Promise<AdminTrackingOverviewResponse | null> => {
      try {
        const response = await trackingApi.getOverview()
        if (!mountedRef.current || seq !== overviewReqSeqRef.current) return null
        setOverview(response)
        setOverviewState('ready')
        setOverviewError(null)
        hasOverviewRef.current = true
        isOverviewFreshRef.current = true
        overviewModeRef.current = response.mode
        latestOverviewRef.current = response
        latestOverviewSeqRef.current = seq
        return response
      } catch (err) {
        if (!mountedRef.current || seq !== overviewReqSeqRef.current) return null
        handleAccessError(err)
        setOverviewError(
          mapTrackingErrorMessage(err, translateAdmin('d4u.tracking.errors.loadOverview'), locale)
        )
        setOverviewState(hasOverviewRef.current ? 'stale_error' : 'error')
        isOverviewFreshRef.current = false
        clearConfirmQueueAndReleaseAll()
        return null
      }
    })()

    latestOverviewPromiseRef.current = request
    await request
  }, [locale, handleAccessError, clearConfirmQueueAndReleaseAll])

  useEffect(() => {
    void loadOverview()
  }, [loadOverview, refreshTick])

  useEffect(() => {
    if (!isSuperAdmin || overviewState === 'error' || overviewState === 'stale_error') {
      clearConfirmQueueAndReleaseAll()
    }
  }, [isSuperAdmin, overviewState, clearConfirmQueueAndReleaseAll])

  const handleRefreshAll = useCallback(() => {
    setRefreshTick(prev => prev + 1)
  }, [])

  // Pre-submit live overview check (P1): tracks requestSeq so superseded stale responses
  // (e.g. a delayed dry_run reply arriving after a newer production overview) NEVER trigger a write.
  const verifyOverviewBeforeWrite = useCallback(async (): Promise<VerifiedOverviewResult | null> => {
    if (!mountedRef.current) return null
    const previousMode = overviewModeRef.current
    const seq = ++overviewReqSeqRef.current

    const request = (async (): Promise<AdminTrackingOverviewResponse | null> => {
      try {
        const response = await trackingApi.getOverview()
        if (!mountedRef.current) return null
        if (seq === overviewReqSeqRef.current) {
          setOverview(response)
          setOverviewState('ready')
          setOverviewError(null)
          hasOverviewRef.current = true
          isOverviewFreshRef.current = true
          overviewModeRef.current = response.mode
          latestOverviewRef.current = response
          latestOverviewSeqRef.current = seq
        }
        return response
      } catch (err) {
        if (!mountedRef.current) return null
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
          clearConfirmQueueAndReleaseAll()
        }
        toast.error(message)
        return null
      }
    })()

    latestOverviewPromiseRef.current = request
    const response = await request
    if (!mountedRef.current) return null

    // If a newer overview request superseded `seq`, NEVER allow a stale non-production response
    // (e.g. a delayed dry_run reply) to bypass confirmation or trigger a write.
    // Note: if this response is already `production` while another concurrent production check
    // is still in flight, we can enqueue confirmation immediately (still 0 POSTs until confirmed).
    if (seq !== overviewReqSeqRef.current) {
      if (
        response &&
        response.mode === 'production' &&
        latestOverviewSeqRef.current < overviewReqSeqRef.current
      ) {
        return {
          requestSeq: seq,
          previousMode,
          latestOverview: response,
        }
      }
      let guard = 0
      while (
        mountedRef.current &&
        latestOverviewSeqRef.current < overviewReqSeqRef.current &&
        guard < 5
      ) {
        const pendingLatest: Promise<AdminTrackingOverviewResponse | null> | null =
          latestOverviewPromiseRef.current
        if (!pendingLatest) break
        guard += 1
        await pendingLatest
        if (pendingLatest === latestOverviewPromiseRef.current) break
      }
      if (
        !mountedRef.current ||
        !isOverviewFreshRef.current ||
        !latestOverviewRef.current ||
        latestOverviewSeqRef.current !== overviewReqSeqRef.current
      ) {
        return null
      }
      return {
        requestSeq: latestOverviewSeqRef.current,
        previousMode,
        latestOverview: latestOverviewRef.current,
      }
    }

    if (!response) return null
    return {
      requestSeq: seq,
      previousMode,
      latestOverview: response,
    }
  }, [handleAccessError, locale, clearConfirmQueueAndReleaseAll])

  // Assumes dispatchInFlightRef.current is already locked by caller.
  const executeDispatchLocked = useCallback(
    async (verifiedSeq: number, verifiedMode: TrackingMode) => {
      try {
        if (
          !mountedRef.current ||
          !isSuperAdminRef.current ||
          !isOverviewFreshRef.current ||
          latestOverviewSeqRef.current !== verifiedSeq ||
          overviewModeRef.current !== verifiedMode
        ) {
          return
        }
        const result = await trackingApi.dispatch(DEFAULT_DISPATCH_LIMIT)
        if (!mountedRef.current) return
        if (result.processed > 0) {
          toast.success(t('d4u.tracking.toasts.dispatchSuccess', { count: result.processed }))
        } else {
          toast.info(t('d4u.tracking.toasts.dispatchZero'))
        }
        setRefreshTick(prev => prev + 1)
      } catch (err) {
        if (!mountedRef.current) return
        handleAccessError(err)
        toast.error(
          mapTrackingErrorMessage(err, translateAdmin('d4u.tracking.errors.dispatchFailed'), locale)
        )
      } finally {
        dispatchInFlightRef.current = false
        if (mountedRef.current) setDispatching(false)
      }
    },
    [t, locale, handleAccessError]
  )

  // Assumes target.id is already locked in inFlightReplaysRef by caller.
  const executeReplayLocked = useCallback(
    async (target: ReplayableEventTarget, verifiedSeq: number, verifiedMode: TrackingMode) => {
      try {
        if (
          !mountedRef.current ||
          !isSuperAdminRef.current ||
          !isOverviewFreshRef.current ||
          !isEventReplayable(target.status) ||
          latestOverviewSeqRef.current !== verifiedSeq ||
          overviewModeRef.current !== verifiedMode
        ) {
          return
        }
        const result = await trackingApi.replayEvent(target.id)
        if (!mountedRef.current) return
        toast.success(t('d4u.tracking.toasts.replaySuccess', { id: result.event_id }))
        setRefreshTick(prev => prev + 1)
      } catch (err) {
        if (!mountedRef.current) return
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
        if (mountedRef.current) setReplayingIds(new Set(inFlightReplaysRef.current))
      }
    },
    [t, locale, handleAccessError]
  )

  const handleRequestDispatch = useCallback(async () => {
    if (!mountedRef.current || !isSuperAdminRef.current || !isOverviewFreshRef.current || dispatchInFlightRef.current) {
      return
    }
    dispatchInFlightRef.current = true
    setDispatching(true)

    const verified = await verifyOverviewBeforeWrite()
    if (!mountedRef.current || !verified || !isSuperAdminRef.current) {
      dispatchInFlightRef.current = false
      if (mountedRef.current) setDispatching(false)
      return
    }

    const { requestSeq, previousMode, latestOverview } = verified
    const modeChanged = previousMode !== null && latestOverview.mode !== previousMode
    if (latestOverview.mode === 'production' || modeChanged) {
      enqueueConfirmAction({
        queueKey: `dispatch-${++confirmSeqRef.current}`,
        kind: 'dispatch',
        previousMode,
        latestOverview,
        verifiedSeq: requestSeq,
      })
      return
    }

    await executeDispatchLocked(requestSeq, latestOverview.mode)
  }, [verifyOverviewBeforeWrite, enqueueConfirmAction, executeDispatchLocked])

  const handleRequestReplay = useCallback(
    async (target: ReplayableEventTarget) => {
      if (
        !mountedRef.current ||
        !isSuperAdminRef.current ||
        !isOverviewFreshRef.current ||
        !isEventReplayable(target.status) ||
        inFlightReplaysRef.current.has(target.id)
      ) {
        return
      }
      inFlightReplaysRef.current.add(target.id)
      setReplayingIds(new Set(inFlightReplaysRef.current))

      const verified = await verifyOverviewBeforeWrite()
      if (!mountedRef.current || !verified || !isSuperAdminRef.current) {
        inFlightReplaysRef.current.delete(target.id)
        if (mountedRef.current) setReplayingIds(new Set(inFlightReplaysRef.current))
        return
      }

      const { requestSeq, previousMode, latestOverview } = verified
      const modeChanged = previousMode !== null && latestOverview.mode !== previousMode
      if (latestOverview.mode === 'production' || modeChanged) {
        enqueueConfirmAction({
          queueKey: `replay-${target.id}-${++confirmSeqRef.current}`,
          kind: 'replay',
          event: target,
          previousMode,
          latestOverview,
          verifiedSeq: requestSeq,
        })
        return
      }

      await executeReplayLocked(target, requestSeq, latestOverview.mode)
    },
    [verifyOverviewBeforeWrite, enqueueConfirmAction, executeReplayLocked]
  )

  const handleCancelConfirmAction = useCallback(
    (expectedQueueKey: string) => {
      const head = confirmQueueRef.current[0]
      if (!head || head.queueKey !== expectedQueueKey) return
      confirmQueueRef.current = confirmQueueRef.current.slice(1)
      if (mountedRef.current) setConfirmQueue([...confirmQueueRef.current])
      releaseActionLock(head)
    },
    [releaseActionLock]
  )

  const handleConfirmPendingAction = useCallback(
    async (expectedQueueKey: string) => {
      const head = confirmQueueRef.current[0]
      if (!head || head.queueKey !== expectedQueueKey) return
      confirmQueueRef.current = confirmQueueRef.current.slice(1)
      if (mountedRef.current) setConfirmQueue([...confirmQueueRef.current])

      if (!mountedRef.current || !isSuperAdminRef.current) {
        releaseActionLock(head)
        return
      }

      // If a newer overview arrived while this confirmation was queued, check whether it is
      // already fresh with the exact confirmed mode; otherwise re-verify before sending POST.
      let seqToUse = head.verifiedSeq
      const confirmedMode = head.latestOverview.mode
      if (
        isOverviewFreshRef.current &&
        overviewModeRef.current === confirmedMode &&
        latestOverviewSeqRef.current >= head.verifiedSeq
      ) {
        seqToUse = latestOverviewSeqRef.current
      } else {
        const rechecked = await verifyOverviewBeforeWrite()
        if (!mountedRef.current || !rechecked || !isSuperAdminRef.current) {
          releaseActionLock(head)
          return
        }
        if (rechecked.latestOverview.mode !== confirmedMode) {
          enqueueConfirmAction({
            ...head,
            queueKey: `${head.kind}-${++confirmSeqRef.current}`,
            previousMode: confirmedMode,
            latestOverview: rechecked.latestOverview,
            verifiedSeq: rechecked.requestSeq,
          })
          return
        }
        seqToUse = rechecked.requestSeq
      }

      if (head.kind === 'dispatch') {
        await executeDispatchLocked(seqToUse, confirmedMode)
      } else {
        await executeReplayLocked(head.event, seqToUse, confirmedMode)
      }
    },
    [
      releaseActionLock,
      verifyOverviewBeforeWrite,
      enqueueConfirmAction,
      executeDispatchLocked,
      executeReplayLocked,
    ]
  )

  const handleSelectStatusFromKpi = useCallback((nextStatus: '' | TrackingOutboxStatus) => {
    setActiveTab('events')
    setStatusFilter(nextStatus)
  }, [])

  // Build confirmation dialog title, description, and action label from verified live overview
  const confirmContent = (() => {
    if (!activeConfirmAction) return null
    const { latestOverview, previousMode } = activeConfirmAction
    const readiness = evaluateTrackingChannelReadiness(latestOverview)
    const modeChanged = previousMode !== null && previousMode !== latestOverview.mode
    const fromLabel = previousMode ? getTrackingModeLabel(previousMode, locale) : ''
    const toLabel = getTrackingModeLabel(latestOverview.mode, locale)

    if (latestOverview.mode === 'production') {
      const title =
        activeConfirmAction.kind === 'dispatch'
          ? t('d4u.tracking.confirmProd.dispatchTitle')
          : t('d4u.tracking.confirmProd.replayTitle')
      let description: string
      if (!readiness.ready) {
        description =
          activeConfirmAction.kind === 'dispatch'
            ? t('d4u.tracking.confirmProd.dispatchNotReadyDesc')
            : t('d4u.tracking.confirmProd.replayNotReadyDesc', {
                id: activeConfirmAction.event.event_id,
              })
      } else if (activeConfirmAction.kind === 'dispatch') {
        description = t('d4u.tracking.confirmProd.dispatchDesc')
      } else if (activeConfirmAction.event.status === 'skipped_dry_run') {
        description = t('d4u.tracking.confirmProd.replayDryRunDesc', {
          id: activeConfirmAction.event.event_id,
        })
      } else {
        description = t('d4u.tracking.confirmProd.replayDesc', {
          id: activeConfirmAction.event.event_id,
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

      {/* Verified Production / Mode-Change Confirmation Dialog (FIFO queued, P1 & P2) */}
      <Prompt
        key={activeConfirmAction?.queueKey ?? 'closed'}
        open={Boolean(activeConfirmAction)}
        onOpenChange={open => {
          if (!open && activeConfirmAction) {
            handleCancelConfirmAction(activeConfirmAction.queueKey)
          }
        }}
      >
        <Prompt.Content data-testid="tracking-prod-confirm-dialog">
          <Prompt.Header>
            <Prompt.Title>{confirmContent?.title ?? ''}</Prompt.Title>
            <Prompt.Description>{confirmContent?.description ?? ''}</Prompt.Description>
          </Prompt.Header>
          <Prompt.Footer>
            <Prompt.Cancel
              onClick={() => {
                if (activeConfirmAction) {
                  handleCancelConfirmAction(activeConfirmAction.queueKey)
                }
              }}
              data-testid="tracking-prod-cancel-btn"
            >
              {t('d4u.common.cancel')}
            </Prompt.Cancel>
            <Prompt.Action
              onClick={() => {
                if (activeConfirmAction) {
                  void handleConfirmPendingAction(activeConfirmAction.queueKey)
                }
              }}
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
