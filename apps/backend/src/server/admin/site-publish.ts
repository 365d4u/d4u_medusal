import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Pool } from 'pg'
import { cliVersionPolicy, resolveCliActor } from '../../lib/catalog-cli/auth'
import { SiteError, siteService, type Actor, type SiteDependencies } from '../../lib/site-publish/service'
import { SiteUnavailable } from '../../lib/site-publish/storage'
import { compareSemver, type CliStaffUser } from '../../shared/contracts'
import * as site from '../../shared/contracts/site-publish'

interface Options extends SiteDependencies {
  pool: () => Pool
  authenticate?: typeof resolveCliActor
  audit: (request: FastifyRequest, user: CliStaffUser, command: site.SitePublishAuditCommand) => void
}
const root = '/admin/catalog-cli/site/'
const invalid = () => new SiteError(400, 'SITE_GUARDRAIL_FAILED', 'Invalid site request')
function parse<T>(schema: { safeParse(value: unknown): { success: true, data: T } | { success: false } }, value: unknown) {
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw invalid()
  return parsed.data
}
function param(req: FastifyRequest, name: string) {
  const id = (req.params as Record<string, string>)[name]
  if (!/^[\w.:-]{1,128}$/.test(id)) throw invalid()
  return id
}
function header(req: FastifyRequest, name: string) {
  const value = req.headers[name]
  return typeof value === 'string' ? value : ''
}

function uploadRequest(body: unknown) {
  const result = site.sitePreviewUploadUrlRequestSchema.safeParse(body)
  if (result.success) return result.data
  const violations: site.SiteGuardrailViolation[] = []
  for (const issue of result.error.issues) {
    if (issue.code !== 'too_big') continue
    if (issue.path[0] === 'size_bytes') violations.push({
      file: 'archive', rule_code: 'ARCHIVE_TOO_LARGE', message: 'Compressed archive exceeds 20 MiB',
    })
    if (issue.path[0] === 'file_count') violations.push({
      file: 'archive', rule_code: 'ARCHIVE_TOO_MANY_FILES', message: 'Archive exceeds 2000 files',
    })
  }
  if (violations.length) throw new SiteError(422, 'SITE_GUARDRAIL_FAILED', 'Invalid archive', { violations })
  throw invalid()
}

export async function registerSitePublishRoutes(app: FastifyInstance, options: Options) {
  const actors = new WeakMap<FastifyRequest, Actor>()
  const service = () => siteService(options.pool(), options)
  const ctx = (req: FastifyRequest) => ({ actor: actors.get(req)!, key: header(req, 'idempotency-key') })
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof SiteError)
      return reply.code(error.status).send({ code: error.code, message: error.message, details: error.details })
    const status = (error as { statusCode?: number }).statusCode ?? 500
    if (status >= 400 && status < 500)
      return reply.code(status).send({ code: 'SITE_GUARDRAIL_FAILED', message: 'Invalid site request' })
    return reply.code(503).send({ code: 'SITE_PREVIEW_NOT_READY',
      message: error instanceof SiteUnavailable ? error.message : 'Site publishing unavailable' })
  })

  // This plugin has its own CLI boundary, independent of cookie and catalog middleware.
  app.addHook('onRequest', async (req, reply) => {
    const { minVersion, latestVersion } = cliVersionPolicy()
    reply.headers({ 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer',
      'x-d4u-cli-min-version': minVersion, 'x-d4u-cli-latest-version': latestVersion })
    const version = header(req, 'x-d4u-cli-version')
    if (version.length > 32 || compareSemver(version, minVersion) < 0)
      throw new SiteError(426, 'CLI_UPGRADE_REQUIRED', 'Upgrade d4u CLI', { min_version: minVersion, latest_version: latestVersion })
    const token = /^Bearer\s+(d4u_cli_\S+)$/i.exec(header(req, 'authorization'))?.[1]
    const user = token && await (options.authenticate ?? resolveCliActor)(token)
    if (!user) throw new SiteError(401, 'SITE_PERMISSION_DENIED', 'Run d4u login')
    const path = req.routeOptions.url!.slice(root.length)
    const command = path === 'snapshot' ? 'site.pull' : path === 'status' ? 'site.status' :
      path.startsWith('previews') ? 'site.preview' : path.startsWith('approvals') ? 'site.approve' :
      path === 'publish' ? 'site.publish' : path === 'releases' ? 'site.releases' : 'site.rollback'
    options.audit(req, user, command)
    const admin = user.is_super_admin
    const readOnly = req.method !== 'POST' && path !== 'snapshot'
    const privileged = command === 'site.rollback' || path.endsWith('/decision')
    if (!admin && (privileged || !(user.permissions.includes('landing-edit') ||
        (readOnly && user.permissions.includes('landing-preview')))))
      throw new SiteError(403, 'SITE_PERMISSION_DENIED', 'Insufficient site permissions')
    actors.set(req, { id: user.user_id, admin, mode: req.headers['x-d4u-actor-mode'] === 'ai' ? 'ai_assisted' : 'human' })
  })

  const limits = { bodyLimit: 32 * 1024 }
  app.get(root + 'snapshot', async () => service().snapshot())
  app.get(root + 'status', async () => service().status())
  app.post(root + 'previews/upload-url', limits, async req =>
    service().upload(ctx(req), uploadRequest(req.body)))
  app.post(root + 'previews', limits, async req =>
    service().create(ctx(req), parse(site.siteCreatePreviewRequestSchema, req.body)))
  app.get(root + 'previews/:preview_id', async req => service().preview(param(req, 'preview_id')))
  app.post(root + 'publish', limits, async req =>
    service().publish(ctx(req), parse(site.sitePublishRequestSchema, req.body)))
  app.get(root + 'approvals/:approval_id', async req => service().approval(param(req, 'approval_id')))
  app.post(root + 'approvals/:approval_id/decision', limits, async req =>
    service().decision(ctx(req), param(req, 'approval_id'), parse(site.siteApprovalDecisionRequestSchema, req.body)))
  app.get(root + 'releases', async req => service().releases(parse(site.siteReleasesQuerySchema, req.query)))
  app.post(root + 'rollback', limits, async req =>
    service().rollback(ctx(req), parse(site.siteRollbackRequestSchema, req.body)))
}
