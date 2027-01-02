import type { CronItem, TaskList } from 'graphile-worker' with { 'resolution-mode': 'import' }
import type { Pool } from 'pg'
import { isCustomNativeAnchorEnabled, pgCustomizationRuntime } from '../adapters/pg-customization-acl'
import { graphileInvoice } from '../lib/invoice-email-queue'
import { graphilePaid } from '../lib/paid-notifications-queue'
import { pdsCron } from '../lib/pds-media/tasks'
import { trackingDispatcher } from '../lib/tracking/dispatcher'
import { graphileTracking } from '../lib/tracking/queue'
import { workerReaders } from '../lib/tracking/worker-readers'
import { deliveryRuntime, graphileCustom, graphileOrders } from '../modules/customization/outbox-queue'
import { iamConfig, iamEnabled } from '../modules/staff-iam/config'
import {
  runWorkerUnifiedNonCartSweep,
  workerCustomPaymentRecoveryEnabled,
  workerUnifiedNonCartSweepEnabled,
} from '../modules/unified-payment/worker-runtime'
import { PRIORITY_LOW } from './priorities'
import { log } from './runtime'

export const TRACKING_REPAIR_CRON_TASK = 'tracking.repair_outbox'
export const CUSTOM_OUTBOX_REPAIR_CRON_TASK = 'custom_outbox.repair_pending'
export const ORDER_CENTER_RECONCILE_CRON_TASK = 'order_center.reconcile_and_repair'
export const INVOICE_EMAIL_RECONCILE_CRON_TASK = 'invoice.reconcile_emails'
export const PAID_NOTIFICATIONS_RECONCILE_CRON_TASK = 'paid_notifications.reconcile'
export const STAFF_DIRECTORY_CRON_TASK = 'staff.sync_directory'
export const DAILY_SHIPMENTS_CRON_TASK = 'daily_shipments.sync'
export const GUEST_DEPOSIT_EXPIRY_CRON_TASK = 'customization.expire_guest_deposits'
export const CUSTOMER_AUTH_MAINTENANCE_CRON_TASK = 'customer_auth.maintenance'
export const RECONCILE_PAID_ORDERS_CRON_TASK = 'orders.reconcile_paid'
export const CUSTOM_PAYMENT_RECOVERY_CRON_TASK = 'customization.payment_recovery'
export const UNIFIED_PAYMENT_RECOVERY_NON_CART_CRON_TASK = 'unified_payment.recovery_non_cart'
export const UNIFIED_PAYMENT_EXPIRY_NON_CART_CRON_TASK = 'unified_payment.expiry_non_cart'

export const WORKER_CRON_TASKS = [
  TRACKING_REPAIR_CRON_TASK,
  CUSTOM_OUTBOX_REPAIR_CRON_TASK,
  ORDER_CENTER_RECONCILE_CRON_TASK,
  INVOICE_EMAIL_RECONCILE_CRON_TASK,
  PAID_NOTIFICATIONS_RECONCILE_CRON_TASK,
  STAFF_DIRECTORY_CRON_TASK,
  DAILY_SHIPMENTS_CRON_TASK,
  GUEST_DEPOSIT_EXPIRY_CRON_TASK,
  CUSTOMER_AUTH_MAINTENANCE_CRON_TASK,
  RECONCILE_PAID_ORDERS_CRON_TASK,
  CUSTOM_PAYMENT_RECOVERY_CRON_TASK,
  UNIFIED_PAYMENT_RECOVERY_NON_CART_CRON_TASK,
  UNIFIED_PAYMENT_EXPIRY_NON_CART_CRON_TASK,
] as const

const cronEnabled = () => process.env.WEBSITE_WORKER_CRON_DISABLED !== 'true'
const invoiceEnabled = () => graphileInvoice() && process.env.INVOICE_EMAIL_ENABLED === 'true'
const paidEnabled = () => graphilePaid() && process.env.PAID_NOTIFICATIONS_ENABLED === 'true'
const dailyShipmentsEnabled = () => process.env.DAILY_FEISHU_ENABLED === 'true'
const paidOrderProjectionEnabled = () => process.env.PAID_ORDER_PROJECTION_ENABLED === 'true'

function cronItem(task: string, identifier: string, match: string, queueName: string): CronItem {
  return {
    task,
    identifier,
    match,
    options: {
      priority: PRIORITY_LOW,
      queueName,
      jobKey: 'cron:' + identifier,
      jobKeyMode: 'preserve_run_at',
      maxAttempts: 1,
    },
  }
}

export async function withCronLock(db: Pool, lockName: string, work: () => Promise<unknown>): Promise<boolean> {
  if (typeof db?.connect !== 'function') {
    await work()
    return true
  }
  const client = await db.connect()
  let acquired = false
  let discard = false
  const key = 'd4u:worker-cron:' + lockName
  try {
    const { rows } = await client.query<{ ok: boolean }>(
      'SELECT pg_try_advisory_lock(hashtextextended($1, 0)) AS ok',
      [key],
    )
    acquired = rows[0]?.ok === true
    if (!acquired) return false
    await work()
    return true
  } finally {
    if (acquired) {
      try {
        await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [key])
      } catch {
        discard = true
      }
    }
    client.release(discard)
  }
}

async function tableExists(db: Pool, table: string): Promise<boolean> {
  if (typeof db?.query !== 'function') return false
  const { rows } = await db.query<{ installed: boolean }>('SELECT to_regclass($1) IS NOT NULL AS installed', [table])
  return rows[0]?.installed === true
}

function isExpectedDisabledWarning(message: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (/^Order event backfill disabled: ORDER_CENTER_EVENTS_START_AT missing$/.test(message)) {
    return !env.ORDER_CENTER_EVENTS_START_AT?.trim()
  }
  const targetMatch = /^Order event (webhook|amqp) disabled or invalid for (?:production|test)$/.exec(message)
  if (!targetMatch) return false
  if (!env.ORDER_CENTER_EVENTS_START_AT?.trim()) return true
  if (targetMatch[1] === 'webhook') {
    return !env.ORDER_CENTER_WEBHOOK_URL?.trim() && !env.ORDER_CENTER_WEBHOOK_SECRET?.trim()
  }
  return !env.ORDER_CENTER_AMQP_URL?.trim() && !env.ORDER_CENTER_AMQP_QUEUE?.trim()
}

export function sanitizeCronWarning(message: string): string {
  return String(message)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/(?:https?|amqps?|postgres(?:ql)?):\/\/\S+/gi, '[redacted-url]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .trim()
    .slice(0, 200)
}

export function createWorkerCronLogger(env: NodeJS.ProcessEnv = process.env) {
  return {
    warn(message: string) {
      if (isExpectedDisabledWarning(message, env)) return
      const sanitized = sanitizeCronWarning(message)
      log('cron_warning', 'warning', sanitized ? { message: sanitized } : undefined)
    },
  }
}

const workerLogger = {
  warn(message: string) {
    createWorkerCronLogger(process.env).warn(message)
  },
}

function wrapCronTask(db: Pool, identifier: string, work: () => Promise<unknown>) {
  return async () => {
    try {
      await withCronLock(db, identifier, work)
    } catch {
      log('cron_failed:' + identifier, 'error')
      throw new Error('Cron task failed: ' + identifier)
    }
  }
}

export function workerCronItems(): CronItem[] {
  if (!cronEnabled()) return []
  const items: CronItem[] = [
    cronItem(GUEST_DEPOSIT_EXPIRY_CRON_TASK, 'guest_deposit_expiry', '13 * * * *', 'cron_guest_deposit_expiry'),
    cronItem(
      CUSTOMER_AUTH_MAINTENANCE_CRON_TASK,
      'customer_auth_maintenance',
      '* * * * *',
      'cron_customer_auth_maintenance',
    ),
  ]
  if (graphileTracking()) {
    items.push(cronItem(TRACKING_REPAIR_CRON_TASK, 'tracking_outbox_repair', '* * * * *', 'cron_tracking_repair'))
  }
  if (graphileCustom()) {
    items.push(
      cronItem(CUSTOM_OUTBOX_REPAIR_CRON_TASK, 'custom_outbox_repair', '* * * * *', 'cron_custom_outbox_repair'),
    )
  }
  if (graphileOrders()) {
    items.push(
      cronItem(
        ORDER_CENTER_RECONCILE_CRON_TASK,
        'order_center_reconcile',
        '* * * * *',
        'cron_order_center_reconcile',
      ),
    )
  }
  if (invoiceEnabled()) {
    items.push(
      cronItem(
        INVOICE_EMAIL_RECONCILE_CRON_TASK,
        'invoice_email_reconcile',
        '* * * * *',
        'cron_invoice_email_reconcile',
      ),
    )
  }
  if (paidEnabled()) {
    items.push(
      cronItem(
        PAID_NOTIFICATIONS_RECONCILE_CRON_TASK,
        'paid_notifications_reconcile',
        '* * * * *',
        'cron_paid_notifications_reconcile',
      ),
    )
  }
  if (iamEnabled()) {
    items.push(cronItem(STAFF_DIRECTORY_CRON_TASK, 'staff_directory_sync', '* * * * *', 'cron_staff_directory'))
  }
  if (dailyShipmentsEnabled()) {
    items.push(cronItem(DAILY_SHIPMENTS_CRON_TASK, 'daily_shipments_sync', '*/10 * * * *', 'cron_daily_shipments'))
  }
  if (paidOrderProjectionEnabled()) {
    items.push(
      cronItem(RECONCILE_PAID_ORDERS_CRON_TASK, 'reconcile_paid_orders', '* * * * *', 'cron_reconcile_paid_orders'),
    )
  }
  if (workerCustomPaymentRecoveryEnabled()) {
    items.push(
      cronItem(
        CUSTOM_PAYMENT_RECOVERY_CRON_TASK,
        'custom_payment_recovery',
        '* * * * *',
        'cron_custom_payment_recovery',
      ),
    )
  }
  if (workerUnifiedNonCartSweepEnabled()) {
    items.push(
      cronItem(
        UNIFIED_PAYMENT_RECOVERY_NON_CART_CRON_TASK,
        'unified_payment_recovery_non_cart',
        '* * * * *',
        'cron_unified_payment_recovery_non_cart',
      ),
      cronItem(
        UNIFIED_PAYMENT_EXPIRY_NON_CART_CRON_TASK,
        'unified_payment_expiry_non_cart',
        '* * * * *',
        'cron_unified_payment_expiry_non_cart',
      ),
    )
  }
  return items
}

export function websiteCron(): CronItem[] {
  return [...pdsCron(), ...workerCronItems()]
}

export function workerCronTasks(db: Pool, tracking?: ReturnType<typeof trackingDispatcher>): TaskList {
  if (!cronEnabled()) return {}
  const tasks: TaskList = {}

  tasks[GUEST_DEPOSIT_EXPIRY_CRON_TASK] = wrapCronTask(db, 'guest_deposit_expiry', async () => {
    if (!(await tableExists(db, 'public.d4u_custom_payment_card'))) return
    const { expireGuestDeposits }: typeof import('../modules/customization/guest-deposit-expiry') =
      require('../modules/customization/guest-deposit-expiry')
    await expireGuestDeposits(deliveryRuntime(db))
  })

  tasks[CUSTOMER_AUTH_MAINTENANCE_CRON_TASK] = wrapCronTask(db, 'customer_auth_maintenance', async () => {
    if (!(await tableExists(db, 'public.d4u_customer_auth_otp'))) return
    const { runCustomerAuthMaintenance }: typeof import('../modules/customer-account/maintenance') =
      require('../modules/customer-account/maintenance')
    await runCustomerAuthMaintenance(db, { now: new Date(), batchSize: 200, resumeTimers: false })
  })

  if (graphileTracking()) {
    const dispatcher = tracking ?? trackingDispatcher(db, workerReaders(db))
    tasks[TRACKING_REPAIR_CRON_TASK] = wrapCronTask(db, 'tracking_outbox_repair', async () => {
      if (!graphileTracking()) return
      await dispatcher.dispatch(25, true)
    })
  }

  if (graphileCustom()) {
    tasks[CUSTOM_OUTBOX_REPAIR_CRON_TASK] = wrapCronTask(db, 'custom_outbox_repair', async () => {
      if (!graphileCustom()) return
      const { dispatchPendingCustomOutboxEvents }: typeof import('../modules/customization/outbox') =
        require('../modules/customization/outbox')
      await dispatchPendingCustomOutboxEvents(deliveryRuntime(db))
    })
  }

  if (graphileOrders()) {
    tasks[ORDER_CENTER_RECONCILE_CRON_TASK] = wrapCronTask(db, 'order_center_reconcile', async () => {
      if (!graphileOrders()) return
      const rt = deliveryRuntime(db)
      const { reconcileOrderEvents }: typeof import('../modules/customization/order-events') =
        require('../modules/customization/order-events')
      const { dispatchOrderEvents }: typeof import('../modules/customization/order-delivery') =
        require('../modules/customization/order-delivery')
      try {
        await reconcileOrderEvents(rt, workerLogger)
      } finally {
        await dispatchOrderEvents(rt, workerLogger)
      }
    })
  }

  if (invoiceEnabled()) {
    tasks[INVOICE_EMAIL_RECONCILE_CRON_TASK] = wrapCronTask(db, 'invoice_email_reconcile', async () => {
      if (!invoiceEnabled()) return
      const { reconcileInvoiceEmailsWorker }: typeof import('../lib/invoice-email') =
        require('../lib/invoice-email')
      await reconcileInvoiceEmailsWorker(db, workerLogger)
    })
  }

  if (paidEnabled()) {
    tasks[PAID_NOTIFICATIONS_RECONCILE_CRON_TASK] = wrapCronTask(db, 'paid_notifications_reconcile', async () => {
      if (!paidEnabled()) return
      const { reconcilePaidNotificationsWorker }: typeof import('../lib/paid-notifications') =
        require('../lib/paid-notifications')
      await reconcilePaidNotificationsWorker(db, workerLogger)
    })
  }

  if (iamEnabled()) {
    tasks[STAFF_DIRECTORY_CRON_TASK] = wrapCronTask(db, 'staff_directory_sync', async () => {
      if (!iamEnabled()) return
      const { syncDirectory }: typeof import('../modules/staff-iam/directory') =
        require('../modules/staff-iam/directory')
      await syncDirectory(iamConfig())
    })
  }

  if (dailyShipmentsEnabled()) {
    tasks[DAILY_SHIPMENTS_CRON_TASK] = wrapCronTask(db, 'daily_shipments_sync', async () => {
      if (!dailyShipmentsEnabled()) return
      const { startSync }: typeof import('../lib/daily-sync/service') = require('../lib/daily-sync/service')
      await startSync('scheduled')
    })
  }

  if (paidOrderProjectionEnabled()) {
    tasks[RECONCILE_PAID_ORDERS_CRON_TASK] = wrapCronTask(db, 'reconcile_paid_orders', async () => {
      if (!paidOrderProjectionEnabled()) return
      const { reconcilePaidOrders }: typeof import('../modules/customer-account/reconcile-paid-orders') =
        require('../modules/customer-account/reconcile-paid-orders')
      const now = new Date()
      await reconcilePaidOrders(now.getUTCHours() === 18 && now.getUTCMinutes() === 0, undefined, db)
    })
  }

  if (workerCustomPaymentRecoveryEnabled()) {
    tasks[CUSTOM_PAYMENT_RECOVERY_CRON_TASK] = wrapCronTask(db, 'custom_payment_recovery', async () => {
      if (!workerCustomPaymentRecoveryEnabled()) return
      if (!(await tableExists(db, 'public.d4u_custom_payment_intent'))) return
      const runtime = pgCustomizationRuntime({ pool: db })
      const { recoverCapturedIntents }: typeof import('../workflows/customization/intents') =
        require('../workflows/customization/intents')
      const { recoverPendingRefunds }: typeof import('../workflows/customization/refunds') =
        require('../workflows/customization/refunds')
      await recoverCapturedIntents(runtime, {
        skipDraftPromotions: isCustomNativeAnchorEnabled(),
      })
      const pending = await recoverPendingRefunds(runtime)
      if (pending.length) {
        workerLogger.warn(
          'Custom refunds require manual reconciliation: ' + pending.map(row => row.id).join(', '),
        )
      }
    })
  }

  if (workerUnifiedNonCartSweepEnabled()) {
    tasks[UNIFIED_PAYMENT_RECOVERY_NON_CART_CRON_TASK] = wrapCronTask(
      db,
      'unified_payment_recovery_non_cart',
      async () => {
        if (!workerUnifiedNonCartSweepEnabled()) return
        if (!(await tableExists(db, 'public.d4u_payment_intent'))) return
        await runWorkerUnifiedNonCartSweep(db, false)
      },
    )

    tasks[UNIFIED_PAYMENT_EXPIRY_NON_CART_CRON_TASK] = wrapCronTask(
      db,
      'unified_payment_expiry_non_cart',
      async () => {
        if (!workerUnifiedNonCartSweepEnabled()) return
        if (!(await tableExists(db, 'public.d4u_payment_intent'))) return
        await runWorkerUnifiedNonCartSweep(db, true)
      },
    )
  }

  return tasks
}
