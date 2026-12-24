import { createHash, timingSafeEqual } from 'node:crypto'
import { authenticate } from '@medusajs/framework/http'
import type { Actor } from '../modules/customization/store'
import { requireFeishuAccess } from './feishu-middleware'
import { requireStaffAccess } from './staff-access'
import { iamEnabled, passwordEnabled } from '../modules/staff-iam/config'
import { staffIam } from '../modules/staff-iam/http'
import { recordStaffInvoiceAction } from './invoice-staff-activity'

type Staff = Extract<Actor, { type: 'staff' }>
const principals = new WeakMap<object, Staff>()
export const crmPrincipal = (req: object) => principals.get(req)
const digest = (value: string) => createHash('sha256').update(value).digest()

export function crmScope(method: string, path: string) {
  if (method === 'GET') return path === '/admin/custom-orders' || path === '/admin/payment-cards' ||
    /^\/admin\/custom-orders\/(?:CO|co)_[A-Za-z0-9_-]+$/.test(path)
  return method === 'POST' && (path === '/admin/custom-orders/drafts' || path === '/admin/payment-cards' ||
    /^\/admin\/payment-cards\/[A-Za-z0-9_-]+\/cancel$/.test(path))
}

export function crmIntegrationAccess(req, res, next) {
  if (/^\/store\/(?:account|checkout\/attempts)(?:[/?]|$)/i.test(req.originalUrl)) {
    // Cover early CRM rejections before the account route middleware runs.
    if (/^\/store\/account(?:[/?]|$)/i.test(req.originalUrl)) {
      res.setHeader('Cache-Control','private, no-store, max-age=0')
      res.setHeader('Pragma','no-cache')
    } else res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
  }
  const key = req.get('x-d4u-integration-key')
  if (key === undefined || principals.has(req)) return next()
  const path = req.originalUrl.split('?')[0]
  if (!crmScope(req.method, path))
    return res.status(403).json({ code: 'CRM_SCOPE_FORBIDDEN', message: 'Integration cannot perform this action' })
  const secret = process.env.CRM_INTEGRATION_SECRET
  if (!secret?.trim() || (process.env.CRM_INTEGRATION_ENABLED !== undefined && process.env.CRM_INTEGRATION_ENABLED !== 'true')
      || !timingSafeEqual(digest(key), digest(secret)))
    return res.status(401).json({ code: 'CRM_UNAUTHORIZED', message: 'Invalid integration credential' })
  const agent = req.get('x-d4u-crm-agent-id')
  if (agent !== undefined && (agent.length > 200 || !agent.trim()))
    return res.status(400).json({ code: 'INVALID_CRM_FIELD', message: 'Invalid CRM agent identifier' })
  principals.set(req, { type: 'staff', id: 'crm_integration', role: 'staff', is_superadmin: false, crm: { agent_id: agent?.trim() } })
  return next()
}

// Restore human authentication for the project routes that opt out of Medusa admin auth.
const humanAuth = authenticate('user', ['bearer', 'session', 'api-key'])
export async function adminIntegrationAccess(req, res, next) {
  const path = req.originalUrl.split('?')[0]
  if (/^\/admin\/customer-profiles(?:\/|$)/i.test(path) && !staffIam(req))
    return res.status(401).json({ code: 'IAM_LOGIN_REQUIRED' })
  if (path === '/admin/customer-tools/preview-codes' && !staffIam(req))
    return res.status(403).json({ code: 'READ_ONLY_PREVIEW_FORBIDDEN' })
  if (crmPrincipal(req)) return next()
  const projectAdmin = /^\/admin\/(?:custom-orders|payment-cards|order-progress-links|order-progress-queue|short-links|shipping-fee-bills|staff-access)(?:\/|$)/i.test(path)
  const grants = () => {
    if (iamEnabled() && req.auth_context?.actor_type === 'user' &&
      staffIam(req)?.context !== req.auth_context &&
      !(passwordEnabled() && req.auth_context.auth_provider === 'emailpass'))
      return res.status(401).json({ code: 'IAM_LOGIN_REQUIRED', message: 'Sign in with IAM' })
    return requireFeishuAccess(req, res, () =>
      requireStaffAccess(req, res, () => recordStaffInvoiceAction(req, res, next).catch(next)).catch(next)).catch(next)
  }
  return projectAdmin ? humanAuth(req, res, error => error ? next(error) : grants()) : grants()
}
