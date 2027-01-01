import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { createInvoice, invoiceSharePath, invoiceRecord } from './invoices'
import { createInput, WooError, wooError } from './woocommerce-contract'
import { retiredWooOrderCreation, wooDependencies } from './woocommerce-http'

const dependencies = { createInvoice, invoiceRecord, repository: wooDependencies.repository }

// Only the loopback reverse proxy overwrites X-Forwarded-For with one TCP peer.
// Neither a public bearer header nor CRM contact IDs grant access to this route.
function trustedWorker(req: MedusaRequest, env: NodeJS.ProcessEnv) {
  if (env.WOO_COMPAT_CREATE_ENABLED !== 'true' || !env.WOO_CRM_WORKER_IPS) return false
  const proxy = req.socket?.remoteAddress
  const client = req.headers?.['x-forwarded-for']
  return ['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(proxy || '') &&
    typeof client === 'string' && isIP(client) !== 0 &&
    env.WOO_CRM_WORKER_IPS.split(',').some(ip => ip.trim() === client)
}

export function crmWebsiteInvoice(deps = dependencies, env: NodeJS.ProcessEnv = process.env) {
  return async (req: MedusaRequest, res: MedusaResponse) => {
    if (!trustedWorker(req, env)) return retiredWooOrderCreation(req, res)
    res.setHeader('Cache-Control', 'no-store')
    try {
      const body = req.body as Record<string, unknown> | null
      const key = req.headers['idempotency-key']
      if (typeof key !== 'string' || !/^payment-request:[A-Za-z0-9_-]{1,160}$/.test(key) ||
          !body || body.request_id !== key) {
        throw wooError('invalid_request_id', 'Expected matching CRM request IDs.')
      }
      if (typeof body.crm_id !== 'string' || !/^[1-9][0-9]{0,39}$/.test(body.crm_id) ||
          body.respond_id !== undefined || (body.currency !== undefined && body.currency !== 'USD')) {
        throw wooError('invalid_crm_invoice', 'Expected a CRM website request in USD.')
      }
      const input = createInput(body)
      const origin = env.STOREFRONT_URL?.replace(/\/$/, '')
      if (!origin || !/^https:\/\/[a-z0-9.-]+$/i.test(origin)) {
        throw wooError('woocommerce_not_ready', 'Storefront URL is not configured.', 503)
      }
      const h = createHash('sha256').update('woocommerce-compat:' + key).digest('hex')
      const requestId = [h.slice(0,8), h.slice(8,12), h.slice(12,16), h.slice(16,20), h.slice(20,32)].join('-')
      const invoice = await deps.createInvoice(req.scope, {
        items: [{ title: input.name, quantity: 1, unit_price: input.amount }], note: input.note,
      }, 'api:woocommerce-compat', requestId, { metadata: input.metadata, suppressEmail: true, writeChannel: 'crm' })
      const id = String(invoice.display_id)
      await deps.repository(req.scope).summaries([id])
      const record = await deps.invoiceRecord(id)
      return res.status(200).json({
        success: true, order_id: Number(id), source: 'CRM',
        payment_url: origin + invoiceSharePath({display_id:id,token:record.token}),
      })
    } catch (error: any) {
      const known = error instanceof WooError ? error :
        error?.type === 'invalid_data' && error?.message === 'This request ID was already used for a different invoice.'
          ? wooError('woocommerce_idempotency_conflict', 'CRM request ID already used for a different invoice.', 409)
          : null
      if (!known) req.scope.resolve('logger').error('CRM website invoice creation failed. Request details withheld.')
      return res.status(known?.status || 500).json({
        code: known?.code || 'create_order_failed', message: known?.message || 'Could not create invoice.',
      })
    }
  }
}
