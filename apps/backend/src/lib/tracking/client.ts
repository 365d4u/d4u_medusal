import type { MedusaRequest } from '@medusajs/framework/http'
import { visitorIp, visitorUserAgent } from '../../shared/contracts/tracking-client'
import type { TrackingClient } from '../../modules/tracking/service'

// Delivery hints only. Never trust fields from request JSON or use them for authorization.
export function trackingClient(req: Pick<MedusaRequest,'headers'|'ip'>): TrackingClient {
  const ip = visitorIp(process.env.TRUST_CF_CONNECTING_IP==='true' && req.headers?.['cf-connecting-ip'],
    req.headers?.['x-forwarded-for'],req.headers?.['x-real-ip'],req.ip)
  const ua = visitorUserAgent(req.headers?.['user-agent'])
  return {...(ip && {client_ip_address:ip}),...(ua && {client_user_agent:ua})}
}
