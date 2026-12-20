import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import {
  CATALOG_CLI_DEFAULT_MIN_VERSION, CATALOG_CLI_VERSION_HEADER, compareSemver, isCatalogCliVersion,
  type CliStaffUser, type StaffPermission,
} from '../../shared/contracts'
import { cliAuthorization, cliIdentity } from '../../modules/staff-iam/cli'
import { iamConfig, iamEnabled } from '../../modules/staff-iam/config'

// Deliberately never set auth_context or a browser session for a CLI request.
const actors = new WeakMap<object, CliStaffUser>()
export const cliActor = (req: object) => actors.get(req)
const unauthorized = (res: MedusaResponse) => res.status(401).json({ message: '会话无效，请运行 d4u login 重新登录' })

export async function requireCliStaffAuth(req: MedusaRequest, res: MedusaResponse, next: () => void) {
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  const current = req.get(CATALOG_CLI_VERSION_HEADER)
  const { D4U_CLI_MIN_VERSION: minimum, D4U_CLI_LATEST_VERSION: latest } = process.env
  const minVersion = isCatalogCliVersion(minimum) ? minimum : CATALOG_CLI_DEFAULT_MIN_VERSION
  const release = isCatalogCliVersion(latest) ? latest : CATALOG_CLI_DEFAULT_MIN_VERSION
  const latestVersion = compareSemver(release, minVersion) < 0 ? minVersion : release
  res.setHeader('X-D4U-CLI-Min-Version', minVersion)
  res.setHeader('X-D4U-CLI-Latest-Version', latestVersion)
  if (compareSemver(current, minVersion) < 0) {
    return res.status(426).json({
      code: 'CLI_UPGRADE_REQUIRED',
      message: '当前 d4u CLI 版本过低（需 >= ' + minVersion + '），请先运行 d4u upgrade 升级后再继续操作。',
      current_version: current ?? null, min_version: minVersion, latest_version: latestVersion,
      upgrade_command: 'd4u upgrade',
    })
  }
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
