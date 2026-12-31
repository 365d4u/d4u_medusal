import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { z } from '@medusajs/framework/zod'
import { denyTransition, FlowTransitionError, requireCustomOrderAdminMutations } from './flow-transition-guards'
import { recordManualRefund } from '../modules/customer-account/manual-refunds'
import { searchProducts } from '../modules/customer-account/order-products'
import { accountDatabase } from '../modules/customer-account/database'
import { AccountError } from '../modules/customer-account/errors'
import { singleDetails,submitStage,batchStatus,previewBatch } from '../modules/customer-account/stage-batch'
import { publicStageLink, stageLink } from '../modules/customer-account/stage-links'
import { retryMail } from '../modules/customer-account/stage-mail'
import { sendProgressNotice, retryProgressNotice, issueProgressNoticeLink } from '../modules/customer-account/progress-notices'
import { createUnifiedOrder, getUnifiedOrderDetail, listUnifiedOrders,
  updateUnifiedOrderMilestones, updateUnifiedOrderPricing } from '../modules/customer-account/order-master'
import { billAccess, selectedBills } from './payment-bills-query'
import { projectPaidOrder } from '../modules/customer-account/paid-order-projection'
import { staffIam } from '../modules/staff-iam/http'
import { pool } from '../modules/staff-iam/store'
import { studioStages, unifiedFulfillmentModes, unifiedOrderOrigins, unifiedOrderStatuses } from '../shared/contracts'
import { allowsStaffRequest, type StaffGrant } from './staff-access'
import { markAuditCommitted, staffAuditIdentity } from './staff-audit'
import { deleteOrderStageMedia, commitOrderStageMedia, createOrderStageMediaVersion, presignOrderStageMediaUpload,
  updateOrderStageMediaVisibility, updateOrderStageMediaVersionVisibility } from '../modules/customer-account/order-stage-media-actions'

const field = z.string().trim().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/)
const customer = field.regex(/^CUS\d+$/i)
const mode = z.enum(unifiedFulfillmentModes)
const cents = z.union([z.number().int().nonnegative().safe(),z.string().regex(/^\d{1,19}$/)])
const version = z.number().int().positive().max(2147483647)
const timestamp = z.string().datetime({offset:true}).refine(value=>Number.isFinite(Date.parse(value))).optional()
const page = z.string().regex(/^\d+$/).transform(Number)
const search = z.object({
  q:field.optional(),order_no:field.optional(),legacy_order_no:field.optional(),
  customer_no:customer.optional(),customer_profile_id:customer.optional(),
  email:field.email().optional(),status:field.optional(),
  origin:z.enum(unifiedOrderOrigins).optional(),fulfillment_mode:mode.optional(),
  limit:page.pipe(z.number().min(1).max(100)).optional(),
  offset:page.pipe(z.number().max(2147483647)).optional(),
}).strict()

const pricing = z.object({product_total_cents:cents.nullable(),shipping_fee_cents:cents}).strict()
const create = pricing.extend({customer_no:customer,title:field,product_id:z.string().trim().max(256).nullish(),variant_id:field.nullish(),fulfillment_mode:mode,threshold_policy_code:field.optional()})
const revise = pricing.partial().extend({version})
const milestones = z.object({
  version,current_stage:z.enum(studioStages).optional(),status:z.enum(unifiedOrderStatuses).optional(),
  sketch_at:timestamp,cad_at:timestamp,production_at:timestamp,ready_at:timestamp,shipping_at:timestamp,delivered_at:timestamp,
  shipping_carrier:field.nullish(),tracking_number:field.nullish(),
  tracking_url:z.string().max(2048).url().regex(/^https:\/\//i).nullish(),
  confirm_under_threshold:z.boolean().optional(),
}).strict()

const claimRequest = z.object({
  source:z.literal('medusa_invoice'), ref:z.string().regex(/^[1-9]\d{0,15}$/), reason:field,
  items:z.array(z.object({order_id:field,version,amount_cents:z.string().regex(/^[1-9]\d{0,18}$/)}).strict()).min(1).max(100)
}).strict()

type MediaAction = 'media-version'|'media-version-visibility'|'media-presign'|'media-commit'|'media-visibility'|'media-delete'
type NoticeAction = 'stage-preview'|'stage-submit'|'stage-status'|'stage-link'|'stage-retry'|'notices'|'send-notice'|'retry-notice'|'notice-link'
export function unifiedOrders(action:MediaAction|NoticeAction|'manual-refunds'|'products'|'claim'|'list'|'detail'|'create'|'pricing'|'milestones') {
  return async (req:AuthenticatedMedusaRequest & {staff_grant?:StaffGrant},res:MedusaResponse)=>{
    res.setHeader('Cache-Control','private, no-store')
    try {
      const iam = staffIam(req)
      if (!iam || iam.context!==req.auth_context) throw new AccountError(401,'IAM_LOGIN_REQUIRED')
      if (!allowsStaffRequest(req.staff_grant??null,req.method,req.originalUrl))
        throw new AccountError(403,'ORDER_ACCESS_DENIED')
      // Manual creation always issues a CD number, including the standard product form.
      if (action==='claim' || action==='manual-refunds' || action==='create') requireCustomOrderAdminMutations()
      if (action==='claim') {
        if (process.env.PAID_ORDER_PROJECTION_ENABLED!=='true') throw new AccountError(503,'CLAIMS_DISABLED')
        z.object({}).strict().parse(req.query)
        const input=claimRequest.parse(req.body)
        const key=field.parse(req.headers['idempotency-key'])
        const [bill]=await selectedBills(await billAccess(req),[{source:input.source,ref:input.ref}])
        if (bill.risk!=='clear' || !['paid','partially_refunded'].includes(bill.status))
          throw new AccountError(409,'CLAIM_UNAVAILABLE')
        return res.status(200).json(await projectPaidOrder('invoice',input.ref,{
          claim:{...input,key,actor:iam.context.actor_id}
        }))
      }
      const result = await accountDatabase(pool()).run(async work=>{
        if (action==='products') {
          const {q,limit}=z.object({q:field.optional(),limit:page.pipe(z.number().min(1).max(50)).optional()}).strict().parse(req.query)
          return searchProducts(work,q??'',limit??20)
        }
        if (action!=='list') z.object({}).strict().parse(req.query)
        if(action==='stage-preview') return previewBatch(work,req.body)
        if(action==='stage-status') return batchStatus(work,z.uuid().parse(req.params.batchId))
        if(action==='stage-link' || action==='stage-retry') {
          z.strictObject({}).parse(req.body??{})
          if(action==='stage-link') return publicStageLink(await work.transaction(tx=>stageLink(tx,z.uuid().parse(req.params.batchId),'issue')))
          return work.transaction(tx=>retryMail(tx,z.uuid().parse(req.params.emailOutboxId)))
        }
        if(action==='stage-submit' || (action==='send-notice' && (Object.hasOwn(req.body??{},'send_email') ||
            Object.hasOwn(req.body??{},'send_live_chat')))) return submitStage(work,req.body,{
          operator_user_id:iam.context.actor_id,operator_name:staffAuditIdentity(req).actor_name,
        },action==='send-notice'?field.parse(req.params.id):undefined)
        if (action==='send-notice') return sendProgressNotice(work,field.parse(req.params.id),req.body,{
          operator_user_id:iam.context.actor_id,operator_name:staffAuditIdentity(req).actor_name,
        })
        if (action==='retry-notice' || action==='notice-link') {
          z.object({}).strict().parse(req.body??{})
          const id=field.parse(req.params.id),deliveryId=z.string().uuid().parse(req.params.deliveryId)
          if (action==='retry-notice') return work.transaction(db=>retryProgressNotice(db,id,deliveryId))
          return issueProgressNoticeLink(work,id,deliveryId)
        }
        if (action==='media-version' || action==='media-version-visibility' || action==='media-presign' || action==='media-commit' || action==='media-visibility' || action==='media-delete') {
          const id = field.parse(req.params.id)
          const actor = {actor_id:iam.context.actor_id,identity:staffAuditIdentity(req),started:performance.now()}
          if (action==='media-version') return createOrderStageMediaVersion(work,id,req.body,actor)
          if (action==='media-version-visibility') return updateOrderStageMediaVersionVisibility(work,id,req.body,actor)
          if (action==='media-presign') return presignOrderStageMediaUpload(work,id,req.body,actor)
          if (action==='media-commit') return commitOrderStageMedia(work,id,req.body,actor)
          if (action==='media-delete') return deleteOrderStageMedia(work,id,field.parse(req.params.mediaId),actor)
          return updateOrderStageMediaVisibility(work,id,field.parse(req.params.mediaId),req.body,actor)
        }
        if (action==='manual-refunds') return recordManualRefund(work,field.parse(req.params.id),iam.context.actor_id,req.body)
        if (action==='create') return {order:await createUnifiedOrder(work,create.parse(req.body),req.scope)}
        if (action==='pricing') return {order:await updateUnifiedOrderPricing(work,{
          ...revise.parse(req.body),id:field.parse(req.params.id),actor_id:iam.context.actor_id})}
        if (action==='milestones') return {order:await updateUnifiedOrderMilestones(work,{
          ...milestones.parse(req.body),id:field.parse(req.params.id)},{scope:req.scope,actorId:iam.context.actor_id})}
        return work.transaction(async db=>{
          await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
          if (action==='list') return listUnifiedOrders(db,search.parse(req.query))
          if (action==='notices') return singleDetails(db,field.parse(req.params.id))
          const order=await getUnifiedOrderDetail(db,field.parse(req.params.id))
          return {order,latest_progress_status:order.latest_progress_status}
        })
      })
      if (action.startsWith('media-')) markAuditCommitted(req)
      return res.status(action==='create'?201:200).json(result)
    } catch (error) {
      if (error instanceof FlowTransitionError) return denyTransition(req,res,error.reason)
      if (error instanceof AccountError) return res.status(error.status).json(
        error.details ? {code:error.code,...error.details} : {code:error.code})
      if (error instanceof z.ZodError) return res.status(400).json({code:'INVALID_ORDER_REQUEST'})
      return res.status(503).json({code:'ORDER_MASTER_UNAVAILABLE'})
    }
  }
}
