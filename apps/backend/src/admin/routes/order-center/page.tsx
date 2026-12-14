import { defineRouteConfig } from '@medusajs/admin-sdk'
import { ShoppingBag } from '@medusajs/icons'
import { StaffBoundary } from '../../lib/staff-boundary'
import UnifiedOrders from '../../lib/unified-orders'

export default function OrderCenterPage() {
  return (
    <StaffBoundary>
      <UnifiedOrders />
    </StaffBoundary>
  )
}

export const config = defineRouteConfig({
  label: 'd4u.nav.orderCenter',
  translationNs: 'translation',
  icon: ShoppingBag,
})
