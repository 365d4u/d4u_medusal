import { container } from '@medusajs/framework'
import { Modules } from '@medusajs/framework/utils'
import type { ICartModuleService, CartDTO } from '@medusajs/framework/types'
import type { Connection } from '../modules/customization/store'
import { businessEnvironment } from '../modules/payment-shared/environment'
import type { AttributionTouch } from '../shared/contracts'

type Touch = AttributionTouch & { utm_id?: string }
type CartTouches = { first_touch?: Touch | null; last_touch?: Touch | null }
type StorefrontSource = 'utm' | 'organic' | 'referral' | 'typein'

// Woo's Sourcebuster traffic values. Only the category leaves the storefront.
// The separate order_kind (standard/invoice) is verified again at dispatch.
function trafficSignal(touch?: Touch | null): StorefrontSource | undefined {
  if (!touch) return
  if ([touch.utm_source, touch.utm_medium, touch.utm_campaign, touch.utm_content,
    touch.utm_term, touch.utm_id, touch.gclid, touch.gbraid, touch.wbraid]
    .some(value => typeof value === 'string' && value.trim())) return 'utm'

  if (!touch.referrer) return
  let url: URL
  try { url = new URL(touch.referrer) } catch { return }
  const host = url.hostname.replace(/\.$/, '')
  if (!/^https?:$/.test(url.protocol) || /(^|\.)365d4u\.com$/.test(host)) return
  // Tracking strips search terms, so match the search host without keeping its query.
  if (/^(www\.)?google\.(com|[a-z]{2,3}|(co|com)\.[a-z]{2})$/.test(host) ||
      /(^|\.)(bing\.com|search\.yahoo\.com|yandex\.(ru|com)|duckduckgo\.com|baidu\.com)$/.test(host))
    return 'organic'
  return 'referral'
}

export function storefrontSource(touches: CartTouches): StorefrontSource {
  return trafficSignal(touches.last_touch) ?? trafficSignal(touches.first_touch) ?? 'typein'
}

// The Medusa selector accepts SQL nulls, although the response DTO used
// for its type declares these fields as optional instead of nullable.
export function openCartSelector(id: string, owner?: {customer_id:string, email?:string|null}) {
  const selector: Record<string, unknown> = {id,completed_at:null,...owner}
  return selector as Partial<CartDTO>
}

// Native and managed checkout both initiate a cart payment before Medusa
// copies cart.metadata into the order. Never use a customer's previous order.
export async function recordCartSource(db: Connection, cartId: string, sessionId: string,
  resolveCart: () => ICartModuleService = () => container.resolve(Modules.CART)) {
  const { rows: [cart] } = await db.query(`SELECT c.metadata->'d4u_attribution_v1' AS legacy,
      c.metadata->>'_wc_order_attribution_source_type' AS source,
      a.first_touch_json AS first_touch, a.last_touch_json AS last_touch
    FROM cart c LEFT JOIN d4u_attribution_record a ON a.entity_type='cart' AND a.entity_id=c.id
    WHERE c.id=$1 AND c.completed_at IS NULL AND c.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM d4u_payment_contact WHERE business_env=$2 AND session_id=$3)`,
    [cartId, businessEnvironment(), sessionId])
  if (!cart) return
  const source = storefrontSource(cart.last_touch || cart.first_touch ? cart : cart.legacy ?? {})
  if (cart.source === source) return
  // Provider containers are module-local. Resolve the application cart module
  // only for an open cart, before freezing the payment contact version.
  await resolveCart().updateCarts(openCartSelector(cartId), {
    metadata:{_wc_order_attribution_source_type:source},
  })
}
