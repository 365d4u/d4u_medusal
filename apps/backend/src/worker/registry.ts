import {stageTask,dispatchStageMail} from '../modules/customer-account/stage-mail'
import { dispatchLiveChatOutbound, outboundTask } from '../modules/customer-account/live-chat-outbound'
import { CUSTOM_TASK, ORDER_TASK, customId, deliveryId, deliveryRuntime, graphileCustom, graphileOrders } from '../modules/customization/outbox-queue'
import { graphileInvoice, INVOICE_TASK } from '../lib/invoice-email-queue'
import { graphilePaid, paidId, PAID_TASK } from '../lib/paid-notifications-queue'
import { pdsTasks } from '../lib/pds-media/tasks'
import type { TaskList } from 'graphile-worker' with { 'resolution-mode': 'import' }
import type { Pool } from 'pg'
import { trackingDispatcher } from '../lib/tracking/dispatcher'
import { workerReaders } from '../lib/tracking/worker-readers'
import { graphileTracking, TRACKING_TASK } from '../lib/tracking/queue'
import { workerCronTasks } from './cron'
import { task as reviewTask, type Media } from '../lib/review-media/queue'
import { optimizeReview } from '../lib/review-media/optimize'
import { buildSitePreview } from './tasks/site-build-preview'

// Comms is hot-configured in PostgreSQL. Register independently of the legacy
// engine switches so existing task-specific runners keep their original scope.
export function commsTasks(db:Pool):TaskList {
  const tasks:TaskList = {}
  tasks['comms.send_sms'] = async (payload:unknown,{job})=>{
    try {
      const {sendSmsJob}:typeof import('../lib/comms/sms/service')=require('../lib/comms/sms/service')
      await sendSmsJob(db,payload,job.attempts>=job.max_attempts)
    } catch { throw new Error('SMS delivery failed') }
  }
  return tasks
}

export function websiteTasks(db: Pool, tracking?: ReturnType<typeof trackingDispatcher>): TaskList {
  const tasks: TaskList = pdsTasks(db)
  tasks['site.build_preview'] = async payload => {
    try { await buildSitePreview(db, payload) }
    catch { throw new Error('Site preview persistence failed') }
  }
  tasks[reviewTask] = async payload => {
    try { await optimizeReview(db, payload as Media) }
    catch { throw Error('Review media optimization failed') }
  }
  tasks[stageTask]=async payload=>{
    try { await dispatchStageMail(db,payload) } catch { throw Error('Stage mail dispatch failed') }
  }
  // Leave jobs pending on instances which have not received the dedicated secret.
  if (process.env.MEDUSA_INTERNAL_WEBHOOK_SECRET && process.env.LIVE_CHAT_API_BASE_URL) {
    tasks[outboundTask] = async (payload,{job})=>{
      try { await dispatchLiveChatOutbound(db,payload,job.attempts>=job.max_attempts) }
      catch { throw Error('Live chat dispatch failed') }
    }
  }
  const trackingInstance = graphileTracking() ? (tracking ?? trackingDispatcher(db,workerReaders(db))) : undefined
  // An accidentally started legacy instance must not acknowledge tracking jobs.
  if (trackingInstance) {
    tasks[TRACKING_TASK] = async (payload: unknown,{job})=>{
      const id = (payload as {outbox_event_id?:unknown} | null)?.outbox_event_id
      if (typeof id!=='string' || !id) throw new Error('Invalid tracking job')
      try {
        await trackingInstance.deliverJob(id,job.attempts,job.max_attempts)
      } catch {
        // Graphile persists thrown messages in last_error. Do not forward
        // driver diagnostics, adapter responses, identifiers or credentials.
        throw new Error('Tracking delivery failed')
      }
    }
  }
  if (graphileInvoice() && process.env.INVOICE_EMAIL_ENABLED==='true') {
    tasks[INVOICE_TASK] = async (payload:unknown)=>{
      const id = (payload as {record_id?:unknown}|null)?.record_id
      if (typeof id!=='string' || !/^invmail_[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid invoice job')
      try {
        const {consumeInvoiceEmail}: typeof import('../lib/invoice-email') = require('../lib/invoice-email')
        await consumeInvoiceEmail(db,id)
      } catch {
        throw new Error('Invoice delivery failed')
      }
    }
  }
  if (graphilePaid() && process.env.PAID_NOTIFICATIONS_ENABLED==='true') {
    tasks[PAID_TASK] = async (payload:unknown)=>{
      const id = (payload as {record_id?:unknown}|null)?.record_id
      if (typeof id!=='string' || !paidId.test(id)) throw new Error('Invalid paid notification job')
      try {
        const {consumePaidNotification}: typeof import('../lib/paid-notifications') = require('../lib/paid-notifications')
        await consumePaidNotification(db,id)
      } catch {
        throw new Error('Paid notification delivery failed')
      }
    }
  }
  if (graphileCustom()) {
    tasks[CUSTOM_TASK] = async (payload:unknown)=>{
      const id=(payload as {event_id?:unknown}|null)?.event_id
      if (typeof id!=='string' || !customId.test(id) || Object.keys(payload as object).length!==1)
        throw new Error('Invalid custom outbox job')
      try {
        const {consumeCustomEvent}:typeof import('../modules/customization/outbox')=require('../modules/customization/outbox')
        await consumeCustomEvent(deliveryRuntime(db),id)
      } catch {
        throw new Error('Custom outbox delivery failed')
      }
    }
  }
  if (graphileOrders()) {
    tasks[ORDER_TASK] = async (payload:unknown)=>{
      const id=(payload as {delivery_id?:unknown}|null)?.delivery_id
      if (typeof id!=='string' || !deliveryId.test(id) || Object.keys(payload as object).length!==1)
        throw new Error('Invalid order delivery job')
      try {
        const {consumeOrderDelivery}:typeof import('../modules/customization/order-delivery')=require('../modules/customization/order-delivery')
        await consumeOrderDelivery(deliveryRuntime(db),id)
      } catch {
        throw new Error('Order delivery failed')
      }
    }
  }
  Object.assign(tasks, workerCronTasks(db, trackingInstance))
  return tasks
}
