import { database } from '../../modules/payment-shared/security'
import type { InternalRecipients } from '../../shared/contracts/comms'
import { defaultTemplate, renderTemplate, type EmailContent } from './registry'
import { sendOutboxMail, smtpFailure, smtpLogCode, SmtpUnknown } from '../mail-outbox'
import { formatCustomerTemplateOrderId } from '../customer-order-ref'
import { mailCode, retrySchedule, safeMailLogCode, type MailCode } from '../mail-retry'
import { maskRecipient } from './log'

// Separate pool queries keep an optional comms read/write failure out of business transactions.
const pool = () => (process.env.DATABASE_URL ? database(process.env.DATABASE_URL) : null)
// Bound optional reads so an unavailable comms table cannot consume the OTP deadline.
async function optionalRead<T>(read: Promise<T>) {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      read,
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 500)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
async function override(key: string) {
  const db = pool()
  if (!db) return
  try {
    const { templateRow }: typeof import('./store') = require('./store')
    const row = await optionalRead(templateRow(db, 'email', key))
    if (row?.is_customized) return { ...defaultTemplate('email', key), ...row }
  } catch {
    /* Rolling migration: retain the existing mail path. */
  }
}
export async function emailOverride(key: string, values: Record<string, string>, original: EmailContent) {
  const t = await override(key)
  if (!t) return
  try {
    return { ...original, ...renderTemplate(t, values, original) }
  } catch {
    return
  }
}
export function logMail(
  key: string,
  to: string,
  status: 'sent' | 'skipped' | 'failed',
  order?: string,
  messageId?: string,
  errorCode: MailCode | 'smtp_unconfirmed' = 'smtp_failed',
) {
  // Only typed, non-content fields. Never persist SMTP errors, bodies, codes or links.
  const db = pool()
  if (!db) return
  void (async () => {
    await db.query(
      `INSERT INTO d4u_comms_delivery_log(channel,template_key,recipient,recipient_masked,provider,status,order_no,provider_message_id,error_code)
   VALUES('email',$1,$2,$3,'smtp',$4,$5,$6,$7)`,
      [
        key,
        to,
        maskRecipient(to),
        status,
        order,
        messageId,
        status === 'failed' ? safeMailLogCode(errorCode) : status === 'skipped' ? 'template_disabled' : null,
      ],
    )
  })().catch(() => {})
}
export async function liveEmail(
  key: string,
  to: string,
  original: EmailContent,
  values?: Record<string, string>,
  order?: string,
) {
  const t = await override(key)
  if (t?.enabled === false) {
    logMail(key, to, 'skipped', order)
    return null
  }
  if (!t || !values) return original
  try {
    return { ...original, ...renderTemplate(t, values, original) }
  } catch {
    return original
  }
}

const routes: Record<string, [string, (keyof InternalRecipients)?]> = {
  customer: ['invoice'],
  admin_copy: ['invoice_copy', 'invoice_copy'],
  email: ['paid_notification', 'payment_internal'],
  customer_email: ['customer_processing_order'],
  on_hold_email: ['invoice_hold_internal', 'payment_hold'],
  customer_installment_failed: ['installment_payment_failed'],
  klarna_approved_email: ['paid_notification', 'payment_internal'],
  afterpay_approved_email: ['paid_notification', 'payment_internal'],
  klarna_failed_email: ['klarna_internal_alert', 'klarna_alert'],
  afterpay_failed_email: ['klarna_internal_alert', 'klarna_alert'],
}
async function recipients(scene: keyof InternalRecipients | undefined, env: string, fallback: string) {
  const db = pool()
  if (db && scene && (env === 'production' || env === 'test')) {
    try {
      const { readRecipients }: typeof import('./store') = require('./store')
      const list = (await optionalRead(readRecipients(db)))?.[scene][env]
      if (list?.length) return list
    } catch {
      /* Defaults still work during rollout. */
    }
  }
  return [fallback]
}

// Called only after the existing environment, recipient, ledger and outbox checks.
export async function deliverBusinessEmail(
  envelope: any,
  to: string,
  mail: EmailContent & { messageId: string; attachments?: unknown },
) {
  const [key, scene] = routes[envelope.channel]
  const order = envelope.invoice_number ?? envelope.order_no
  // The first four templates are snapshotted at enqueue via customizedMail.
  // In particular the installment retry link is rebuilt only after live validation.
  const templateOrderId =
    key === 'installment_payment_failed' ? formatCustomerTemplateOrderId(order) : order
  const values = { ORDER_ID: templateOrderId, ...(key === 'installment_payment_failed' ? { EMAIL: to } : {}) }
  const live = ['invoice_hold_internal', 'klarna_internal_alert', 'installment_payment_failed'].includes(key)
  const message = await liveEmail(key, to, mail, live ? values : undefined, order)
  if (!message) return { suppressed: true }
  const targets = await recipients(scene, envelope.environment, to)
  const results = await Promise.allSettled(
    targets.map(async (target) => {
      try {
        const receipt = await sendOutboxMail(message, target)
        logMail(key, target, 'sent', order, mail.messageId)
        return receipt
      } catch (error) {
        logMail(key, target, 'failed', order, mail.messageId, smtpLogCode(error))
        throw error
      }
    }),
  )
  // A group can be retried only when every recipient was definitely rejected.
  // The strictest rejection sets the group's budget, regardless of target order.
  const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
  if (failures.length && results.length > 1) {
    if (failures.length !== results.length) throw new SmtpUnknown()
    const rejected = failures.map(({ reason }) => {
      const failure = smtpFailure(reason)
      if (failure?.state !== 'rejected') throw new SmtpUnknown()
      return { reason, budget: retrySchedule(mailCode(failure.smtp_error)).length }
    })
    throw rejected.reduce((a, b) => a.budget <= b.budget ? a : b).reason
  }
  const first = results[0]
  if (first.status === 'rejected') throw first.reason
  return first.value
}
