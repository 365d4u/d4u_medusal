import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import type { CliStaffUser, StaffPermission } from '../../shared/contracts'
import { cliAuthorization, cliIdentity } from '../../modules/staff-iam/cli'
import { iamConfig, iamEnabled } from '../../modules/staff-iam/config'

// Deliberately never set auth_context or a browser session for a CLI request.
const actors = new WeakMap<object, CliStaffUser>()
export const cliActor = (req: object) => actors.get(req)
const unauthorized = (res: MedusaResponse) => res.status(401).json({ message: '会话无效，请运行 d4u login 重新登录' })

export async function requireCliStaffAuth(req: MedusaRequest, res: MedusaResponse, next: () => void) {
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  if (!iamEnabled()) return unauthorized(res)
  try {
    const identity = await cliIdentity(iamConfig(), cliAuthorization(req))
    if (!identity) return unauthorized(res)
    actors.set(req, identity.user)
  } catch {
    return res.status(503).json({ message: 'Staff directory unavailable' })
  }
  next()
}

export function requireCliStaffPermission(permission: StaffPermission) {
  return (req: MedusaRequest, res: MedusaResponse, next: () => void) => {
    const actor = cliActor(req)
    if (!actor) return unauthorized(res)
    if (!actor.is_super_admin && !actor.permissions.includes(permission))
      return res.status(403).json({ permission, message: '缺少' + (permission === 'products' ? '商品管理' : '') + '权限 ' + permission })
    next()
  }
}

const products = requireCliStaffPermission('products')
export function catalogAccess(req: MedusaRequest, res: MedusaResponse, next: () => void) {
  const path = req.originalUrl.split('?')[0]
  if (req.method === 'GET' && /^\/admin\/catalog-cli\/whoami\/?$/i.test(path)) return next()
  if (!/^\/admin\/catalog-cli\/(?:taxonomy|media\/(?:prepare|complete)|products\/(?:upsert|status|publish))\/?$/i.test(path))
    return res.status(403).json({ message: 'Outside catalog scope' })
  return products(req, res, next)
}
