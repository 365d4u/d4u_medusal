// TEMP Item 1150: count guest sign-ins as copy_contact on Meta only.
// Revert with the panel hook once the short-term reporting window ends.
import { isOrderTrackPath } from '../order-progress-track.ts'
import { isStorefrontPreviewPath } from '../preview-orders-path.ts'
import { isSensitivePrivacyRoute } from './clarity.ts'
import { dispatchMetaRuleEvent } from './meta-pixel.ts'
import { CHAT_HISTORY_BLOCKED_PATH, type OrderSupportPlacement } from './types.ts'

export const TEMP_GUEST_SIGNIN_META_CONTACT_ENABLED = true

const placements = new Set<OrderSupportPlacement>([
  'floating_contact_widget', 'pdp_custom_cta', 'high_custom_story_player', 'mobile_chat_drawer',
])

export function trackTempGuestSignInMetaContact(input: {
  eventId: string
  placement: OrderSupportPlacement
  enabled?: boolean
}): boolean {
  try {
    const { eventId, placement, enabled = true } = input
    if (!TEMP_GUEST_SIGNIN_META_CONTACT_ENABLED || !enabled || !placements.has(placement) ||
        !eventId.trim() || typeof window === 'undefined') return false

    const path = window.location.pathname
    if (!path || isStorefrontPreviewPath(path) || isOrderTrackPath(path) ||
        isSensitivePrivacyRoute(path) || CHAT_HISTORY_BLOCKED_PATH.test(path)) return false

    return dispatchMetaRuleEvent({
      eventName: 'Contact',
      customEvent: false,
      eventId,
      params: {
        channel: 'copy_contact',
        placement,
        content_name: `${placement}:guest_live_chat_signin`,
        content_category: 'guest_live_chat_signin',
      },
    })
  } catch {
    return false
  }
}
