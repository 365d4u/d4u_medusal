import { createHash, timingSafeEqual } from 'node:crypto'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'

// No Medusa user, session or staff grant is ever established for a machine token.
const actors = new WeakMap<object, string>()
const digest = (token: string) => createHash('sha256').update(token).digest()
export const catalogActor = (req: object) => actors.get(req)

function credentials() {
  const entries = (process.env.CATALOG_CLI_TOKENS || '').split(/[,\n]/)
  if (process.env.CATALOG_CLI_TOKEN) entries.push('catalog-cli:' + process.env.CATALOG_CLI_TOKEN)
  return entries.flatMap(entry => {
    const match = /^([\w.@-]{1,100}):([^\s,]{24,})$/.exec(entry.trim())
    return match ? [{ actor: match[1], hash: digest(match[2]) }] : []
  })
}

export function catalogAccess(req: MedusaRequest, res: MedusaResponse, next: () => void) {
  res.setHeader('Cache-Control', 'private, no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  if (!/^\/admin\/catalog-cli\/(?:whoami|taxonomy|media\/(?:prepare|complete)|products\/(?:upsert|status|publish))\/?$/i
    .test(req.originalUrl.split('?')[0])) return res.status(403).json({ message: 'Outside catalog scope' })
  const keys = credentials()
  if (!keys.length) return res.status(503).json({ message: 'Catalog CLI is disabled' })
  const token = req.get('X-D4U-Catalog-Token') ?? /^Bearer\s+(\S+)$/i.exec(req.get('Authorization') || '')?.[1]
  const supplied = digest(token ?? '')
  const matches = keys.filter(key => timingSafeEqual(key.hash, supplied))
  if (matches.length !== 1) return res.status(401).json({ message: 'Invalid catalog credential' })
  actors.set(req, matches[0].actor)
  next()
}
