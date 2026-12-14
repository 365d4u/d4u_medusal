import { StaffBoundary } from '../../lib/staff-boundary'
import { defineRouteConfig } from '@medusajs/admin-sdk'
import { ChatBubbleLeftRight } from '@medusajs/icons'
import { ReviewManager } from '../reviews/page'

export default function ProductReviews() {
  return (
    <StaffBoundary>
      <ReviewManager productReviews />
    </StaffBoundary>
  )
}

export const config = defineRouteConfig({
  label: 'd4u.nav.productReviews',
  translationNs: 'translation',
  icon: ChatBubbleLeftRight,
})
