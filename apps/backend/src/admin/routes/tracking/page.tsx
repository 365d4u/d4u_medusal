import { defineRouteConfig } from '@medusajs/admin-sdk'
import { ChartActivity } from '@medusajs/icons'
import { StaffBoundary } from '../../lib/staff-boundary'
import { TrackingWorkbench } from '../../components/tracking/TrackingWorkbench'

export default function TrackingPage() {
  return (
    <StaffBoundary>
      <TrackingWorkbench />
    </StaffBoundary>
  )
}

export const config = defineRouteConfig({
  label: 'd4u.nav.tracking',
  translationNs: 'translation',
  icon: ChartActivity,
})
