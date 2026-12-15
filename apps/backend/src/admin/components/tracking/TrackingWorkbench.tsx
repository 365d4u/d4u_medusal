import { useCallback, useEffect, useRef, useState } from 'react'
import { Tabs, toast } from '@medusajs/ui'
import { translateAdmin, useAdminI18n } from '../../lib/admin-i18n'
import { useStaffAccess } from '../../lib/staff-boundary'
import {
  DEFAULT_DISPATCH_LIMIT,
  canPerformTrackingWrite,
  mapTrackingErrorMessage,
  trackingApi,
} from '../../lib/tracking-api'
import type {
  AdminTrackingOverviewResponse,
  TrackingAttributionRecord,
  TrackingOutboxStatus,
} from '../../../shared/contracts/tracking'
import { TrackingOverviewSection } from './TrackingOverviewSection'
import { TrackingEventsTab } from './TrackingEventsTab'
import { TrackingAttributionsTab } from './TrackingAttributionsTab'
import { TrackingEventDrawer } from './TrackingEventDrawer'
import { TrackingAttributionDrawer } from './TrackingAttributionDrawer'

type TrackingTab = 'events' | 'attributions'

export function TrackingWorkbench() {
  const { t, locale } = useAdminI18n('d4u.nav.tracking')
  const access = useStaffAccess()
  const isSuperAdmin = canPerformTrackingWrite(access?.grant)

  const [overview, setOverview] = useState<AdminTrackingOverviewResponse | null>(null)
  const [loadingOverview, setLoadingOverview] = useState(true)
  const [overviewError, setOverviewError] = useState<string | null>(null)
  const [dispatching, setDispatching] = useState(false)

  const [activeTab, setActiveTab] = useState<TrackingTab>('events')
  const [statusFilter, setStatusFilter] = useState<'' | TrackingOutboxStatus>('')
  const [refreshTick, setRefreshTick] = useState(0)

  const [selectedEventId, setSelectedEventId] = useState<string | null>(null)
  const [selectedAttribution, setSelectedAttribution] = useState<TrackingAttributionRecord | null>(
    null
  )

  const overviewReqSeqRef = useRef(0)

  const loadOverview = useCallback(async () => {
    const seq = ++overviewReqSeqRef.current
    setLoadingOverview(true)
    setOverviewError(null)
    try {
      const response = await trackingApi.getOverview()
      if (seq !== overviewReqSeqRef.current) return
      setOverview(response)
    } catch (err) {
      if (seq !== overviewReqSeqRef.current) return
      setOverviewError(
        mapTrackingErrorMessage(err, translateAdmin('d4u.tracking.errors.loadOverview'), locale)
      )
    } finally {
      if (seq === overviewReqSeqRef.current) {
        setLoadingOverview(false)
      }
    }
  }, [locale])

  useEffect(() => {
    void loadOverview()
  }, [loadOverview, refreshTick])

  const handleRefreshAll = useCallback(() => {
    setRefreshTick(prev => prev + 1)
  }, [])

  const handleDispatch = useCallback(async () => {
    if (!isSuperAdmin || dispatching) return
    setDispatching(true)
    try {
      const result = await trackingApi.dispatch(DEFAULT_DISPATCH_LIMIT)
      if (result.processed > 0) {
        toast.success(t('d4u.tracking.toasts.dispatchSuccess', { count: result.processed }))
      } else {
        toast.info(t('d4u.tracking.toasts.dispatchEmpty'))
      }
      setRefreshTick(prev => prev + 1)
    } catch (err) {
      toast.error(
        mapTrackingErrorMessage(err, translateAdmin('d4u.tracking.errors.dispatchFailed'), locale)
      )
    } finally {
      setDispatching(false)
    }
  }, [isSuperAdmin, dispatching, t, locale])

  const handleSelectStatusFromKpi = useCallback((nextStatus: '' | TrackingOutboxStatus) => {
    setActiveTab('events')
    setStatusFilter(nextStatus)
  }, [])

  return (
    <div
      className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 pb-10"
      data-testid="tracking-workbench"
    >
      <TrackingOverviewSection
        overview={overview}
        loading={loadingOverview}
        error={overviewError}
        isSuperAdmin={isSuperAdmin}
        dispatching={dispatching}
        activeStatusFilter={statusFilter}
        onRefresh={handleRefreshAll}
        onDispatch={() => void handleDispatch()}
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
            refreshTick={refreshTick}
            onInspectEvent={id => setSelectedEventId(id)}
            onEventMutated={handleRefreshAll}
          />
        </Tabs.Content>

        <Tabs.Content value="attributions" className="pt-4">
          <TrackingAttributionsTab
            refreshTick={refreshTick}
            onInspectRecord={record => setSelectedAttribution(record)}
          />
        </Tabs.Content>
      </Tabs>

      <TrackingEventDrawer
        eventId={selectedEventId}
        isSuperAdmin={isSuperAdmin}
        refreshTick={refreshTick}
        onClose={() => setSelectedEventId(null)}
        onEventReplayed={handleRefreshAll}
      />

      <TrackingAttributionDrawer
        record={selectedAttribution}
        onClose={() => setSelectedAttribution(null)}
      />
    </div>
  )
}
