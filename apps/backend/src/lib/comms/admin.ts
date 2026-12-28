import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import type { Pool } from 'pg'
import { ZodError } from 'zod'
import { CommsChannel, CommsPreview, CommsRetry, SmsBlock, SmsUnblock } from '../../shared/contracts/comms'
import { allowsStaffRequest, currentStaffGrant, type StaffGrant } from '../staff-access'
import { managementDb } from '../store-management'
import { paidSmtpSettings } from '../paid-smtp'
import { TrackingKeyError } from '../tracking/envelope'
import { CommsError, validateTemplate } from './registry'
import { listTemplates, readChannels, readTemplate, suppress, unblock, writeChannel, writeTemplate } from './store'
import { preview } from './preview'
import { logs, retry, suppressions, testSend } from './delivery'

type Request = AuthenticatedMedusaRequest & { staff_grant?: StaffGrant }
function admin(run: (db: Pool, req: Request, actor: string) => Promise<unknown>) {
  return async (req: Request, res: MedusaResponse) => {
    res.setHeader('Cache-Control', 'private, no-store')
    const auth = req.auth_context
    if (!auth?.actor_id || auth.actor_type !== 'user') return res.status(401).json({ code: 'auth_required' })
    const grant = req.staff_grant ?? (await currentStaffGrant(auth.actor_id))
    if (!req.originalUrl.startsWith('/admin/comms/') || !allowsStaffRequest(grant, req.method, req.originalUrl))
      return res.status(403).json({ code: 'forbidden' })
    try {
      return res.json(await run(managementDb(), req, auth.actor_id))
    } catch (error) {
      if (error instanceof ZodError)
        return res.status(400).json({ code: 'invalid_input', fields: error.issues.map((i) => i.path.join('.')) })
      if (error instanceof CommsError) return res.status(error.status).json({ code: error.code })
      if (error instanceof TrackingKeyError) return res.status(503).json({ code: 'encryption_key_unavailable' })
      // Never forward database diagnostics, SMTP errors or request payloads.
      return res.status(500).json({ code: 'comms_unavailable' })
    }
  }
}
export const overview = admin(async (db) => {
  const { rows } = await db.query(`SELECT channel,status,count(*)::int AS count FROM d4u_comms_delivery_log
  WHERE created_at>=now()-interval '7 days' GROUP BY channel,status ORDER BY channel,status`)
  const {
    rows: [{ count }],
  } = await db.query('SELECT count(*)::int AS count FROM d4u_comms_sms_suppression')
  return {
    ...(await readChannels(db)),
    smtp_configured: !!paidSmtpSettings(),
    stats_7d: rows,
    suppression_count: count,
  }
})
export const channels = admin(readChannels)
export const updateChannel = admin((db, req, actor) => writeChannel(db, req.params.configKey, req.body, actor))
export const templates = admin(async (db) => ({ templates: await listTemplates(db) }))
const selected = (db: Pool, req: Request) =>
  readTemplate(db, CommsChannel.parse(req.params.channel), req.params.key)
export const template = admin(selected)
const edit = (reset: boolean) =>
  admin((db, req, actor) =>
    writeTemplate(db, CommsChannel.parse(req.params.channel), req.params.key, req.body, actor, reset),
  )
export const updateTemplate = edit(false)
export const resetTemplate = edit(true)
export const previewTemplate = admin(async (db, req) => {
  const { draft, variables } = CommsPreview.parse(req.body)
  const t = await selected(db, req)
  return preview(
    validateTemplate({ ...t, ...draft }),
    variables,
    t.channel === 'sms' ? (await readChannels(db)).sms_channel.allowed_link_hosts : undefined,
  )
})
export const deliveryLogs = admin((db, req) => logs(db, req.query))
export const sendTest = admin((db, req) => testSend(db, req.body))
export const retryDelivery = admin((db, req) => retry(db, CommsRetry.parse({ id: req.params.id }).id))
export const listSuppressions = admin((db, req) => suppressions(db, req.query))
export const addSuppression = admin((db, req, actor) => {
  const { phone_e164, note } = SmsBlock.parse(req.body)
  return suppress(db, phone_e164, 'admin_block', 'admin:' + actor, note)
})
export const deleteSuppression = admin((db, req) =>
  unblock(db, SmsUnblock.parse({ phone_e164: req.params.phone }).phone_e164),
)
