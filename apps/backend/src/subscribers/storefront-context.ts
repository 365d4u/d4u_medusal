import type { SubscriberConfig } from '@medusajs/framework'
import { RegionWorkflowEvents, SalesChannelWorkflowEvents } from '@medusajs/framework/utils'
import { clearStorefrontContextCache } from '../lib/storefront-context-cache'

export default async function invalidateStorefrontContext() {
  clearStorefrontContextCache()
}

export const config: SubscriberConfig = {
  event: [
    RegionWorkflowEvents.CREATED, RegionWorkflowEvents.UPDATED, RegionWorkflowEvents.DELETED,
    SalesChannelWorkflowEvents.CREATED, SalesChannelWorkflowEvents.UPDATED, SalesChannelWorkflowEvents.DELETED,
  ],
  context: { subscriberId:'d4u-storefront-context' },
}
