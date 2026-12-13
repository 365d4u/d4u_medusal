import { createHash } from 'node:crypto'
import type { MedusaContainer } from '@medusajs/framework/types'
import type { OrderAccess } from '../adapters/order-center-query'
import { applyNative, validateNative } from '../adapters/order-center-native'
import { ContractValidationError, parseOrderCommand, parseOrderId, type OrderCommand, type OrderCommandReceipt } from '../shared/contracts'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { assertRefundLimit, authoritativeOrder, checkCustomOrder } from '../modules/customization/order-authority'
import { recoverOrderEffect } from '../modules/customization/order-recovery'
import { summary } from '../modules/customization/order-center'
import { conflict, CustomizationError, forbidden, getOrder, newId, staffCapabilities,
  type Actor, type Connection, type CustomizationRuntime, type Row, type Transaction } from '../modules/customization/store'
import { cancelCustomOrder, decideQuote, reviseCustomQuote } from './customization/orders'
import { completeCustomOrder, reviewCustomArtifact, shipCustomOrder } from './customization/fulfillment'
import { recordCustomPayment } from './customization/payments'
import { createPaymentIntent, getIntent, intentView } from './customization/intents'
import { refundOrder } from './customization/refunds'

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value,(_k,v)=>
    !v || typeof v!=='object' || Array.isArray(v) ? v : Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])))).digest('hex')
}
function pending(): never {
  throw new ContractValidationError('ORDER_ACTION_PENDING','Reconcile the original operation')
}

function authorize(actor: Actor,access: OrderAccess,row: Row,cmd: OrderCommand) {
  if (actor.type==='customer') {
    if (actor.id!==access.customerId || row.customer_id!==actor.id || row.order_kind!=='custom' ||
      !row.valid_owner || !['pay','review_artifact','confirm_quote'].includes(cmd.action)) forbidden()
    return
  }
  if (actor.type!=='staff' || actor.crm || access.customerId!==null || cmd.action==='pay') forbidden()
  if (row.order_kind==='custom' ? !access.manage : !access.nativeAdmin || !actor.is_superadmin) forbidden()
  const needsFinance=['refund','record_payment'].includes(cmd.action) ||
    (cmd.action==='cancel' && (row.order_kind!=='custom' || row.custom_stage===4))
  if (needsFinance && (!access.finance || !staffCapabilities(actor).can_finance)) forbidden()
}

function validateAmount(row: Row,cmd: OrderCommand) {
  if (!('amount_minor' in cmd)) return
  if (!row.priced || row.currency_code!==cmd.currency_code) conflict('Currency or ledger changed')
  if (cmd.action!=='refund') {
    if (cmd.amount_minor>Number(row.total)-Number(row.net)) conflict('Amount exceeds balance')
    return
  }
  assertRefundLimit(row,cmd.amount_minor)
  const allocation=row.allocations?.find((a:Row)=>a.allocation_id===cmd.allocation_id)
  if (!allocation || cmd.amount_minor>Number(allocation.captured_minor)-Number(allocation.refunded_minor)-Number(allocation.reserved_minor))
    conflict('Refund exceeds original allocation')
}

// All local writes use the already locked transaction. Gateway workflows keep
// their own reservation/settlement transactions, and ignore only their own claim.
function boundRuntime(rt: CustomizationRuntime,key: string,locked?: Transaction): CustomizationRuntime {
  const bind=(tx: Transaction): Transaction=>({...tx,query:tx.query.bind(tx),
    checkOrder:(o,a,n,i)=>checkCustomOrder(tx,o,a,n,i,key)})
  return {...rt,
    reader:locked ? {query:locked.query.bind(locked),snapshot:run=>run(locked)} : rt.reader,
    transaction:run=>locked ? run(bind(locked)) : rt.transaction(tx=>run(bind(tx)))}
}

async function local(rt: CustomizationRuntime,tx: Transaction,actor: Actor,row: Row,cmd: OrderCommand,key: string) {
  const id=row.custom_id
  const expected_version=row.custom_version
  switch (cmd.action) {
    case 'verify_address': return row.id
    case 'confirm_quote':
    case 'void_quote': return decideQuote(tx,await getOrder(tx,id,true),actor,cmd)
    case 'propose_quote': {
      const result=await reviseCustomQuote(rt,{actor,id,body:{expected_version,revision_reason:cmd.reason,
        new_product_total_cents:cmd.product_minor,new_shipping_fee_cents:cmd.shipping_minor,customer_acknowledged:false}})
      return result.revision.revision_id
    }
    case 'review_artifact':
      await reviewCustomArtifact(rt,{actor,id,artifactId:cmd.artifact_id,body:{decision:cmd.decision,review_note:cmd.evidence}})
      return cmd.artifact_id
    case 'record_payment': {
      const result=await recordCustomPayment(rt,{actor,id,body:{expected_version,amount_cents:cmd.amount_minor,
        currency_code:cmd.currency_code,provider_transaction_id:cmd.reference,note:cmd.reason,
        payment_provider:'manual_recorded',idempotency_key:key}})
      return result.tranche_id
    }
    case 'ship':
      if (cmd.fulfillment_id) conflict('Custom shipments use a single physical unit')
      await shipCustomOrder(rt,{actor,id,body:{expected_version,shipping_carrier:cmd.carrier,tracking_number:cmd.tracking_number}})
      return id
    case 'complete':
      if (cmd.fulfillment_id) conflict('Custom orders have no native fulfillment')
      await completeCustomOrder(rt,{actor,id,body:{expected_version}})
      return id
    case 'cancel':
      // Only the native cancellation crosses the transaction boundary.
      await cancelCustomOrder({...rt,acl:{...rt.acl,cancelMedusaOrder:async()=>{}}},{actor,id,body:{expected_version,reason:cmd.reason}})
      return id
    default: conflict('Unsupported operation')
  }
}

interface Claim {
  receipt: OrderCommandReceipt
  row: Row
  replay: boolean
  external: boolean
}
async function finish(db: Connection,receipt: OrderCommandReceipt,state='applied') {
  await db.query(`UPDATE d4u_order_action SET state=$2,resource_id=$3,result=$4,updated_at=clock_timestamp()
    WHERE id=$1 AND state IN ('running','uncertain')`,[receipt.action_id,state,receipt.resource_id??null,state==='applied'?receipt:{...receipt,status:'pending'}])
}

async function reserve(rt: CustomizationRuntime,actor: Actor,access: OrderAccess,id: string,cmd: OrderCommand): Promise<Claim> {
  const owner=[businessEnvironment(),actor.type,actor.id,cmd.idempotency_key]
  const hash=digest([id,cmd])
  return rt.transaction(async tx=>{
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[digest(owner)])
    const prior=(await tx.query(`SELECT * FROM d4u_order_action WHERE business_env=$1 AND actor_type=$2
      AND actor_id=$3 AND request_key=$4 FOR UPDATE`,owner)).rows[0]
    if (prior && prior.request_hash!==hash) conflict('Key already bound')
    const lock=await tx.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',['oc:'+id])
    if (!lock.rows[0].acquired) conflict('Order is busy')
    await tx.query('SELECT id FROM d4u_custom_order WHERE medusa_order_id=$1 ORDER BY id FOR UPDATE',[id])
    const row=await authoritativeOrder(tx,id,access)
    authorize(actor,access,row,cmd)
    if (prior) {
      if (prior.state==='applied') return {receipt:prior.result,row,replay:true,external:false}
      if (prior.state==='rejected') conflict('Original operation was rejected')
      const observed=await recoverOrderEffect(tx,row,prior.id,cmd)
      if (observed) {
        const receipt={...prior.result,...observed}
        await finish(tx,receipt)
        return {receipt,row,replay:true,external:false}
      }
      // Custom cancellation is a conditional native projection of a committed fact.
      if (prior.state==='uncertain' && cmd.action==='cancel' && row.custom_status==='cancelled' && row.valid_owner) {
        await tx.query("UPDATE d4u_order_action SET state='running' WHERE id=$1",[prior.id])
        return {receipt:{...prior.result,status:'applied'},row,replay:false,external:true}
      }
      pending()
    }
    const projection=summary(row,access)
    if (projection.version!==cmd.version) throw new ContractValidationError('ORDER_VERSION_CONFLICT','Refresh the order')
    if (!projection.allowed_actions.includes(cmd.action)) conflict('Order action blocked')
    validateAmount(row,cmd)
    const custom=row.order_kind==='custom'
    const native=cmd.action==='set_address' || (!custom && cmd.action!=='verify_address')
    if (native) await validateNative(tx,row,cmd)
    const external=native || ['pay','refund','cancel'].includes(cmd.action)
    const key=newId('oca')
    const receipt: OrderCommandReceipt={action_id:key,order_id:id,previous_version:cmd.version,action:cmd.action,status:'applied'}
    if (!native && !['pay','refund'].includes(cmd.action))
      receipt.resource_id=await local(boundRuntime(rt,key,tx),tx,actor,row,cmd,key)
    if (native && ['fulfill','ship','complete'].includes(cmd.action)) {
      const reference=cmd.action==='fulfill' ? cmd.package_id : 'fulfillment_id' in cmd ? cmd.fulfillment_id : null
      const task=await tx.query(`INSERT INTO d4u_order_task(order_id,kind,reference,cause)
        VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING reference`,[id,cmd.action,reference,key])
      if (!task.rows.length) conflict('Package already claimed')
    }
    const evidence='reason' in cmd ? cmd.reason : 'evidence' in cmd ? cmd.evidence : undefined
    await tx.query(`INSERT INTO d4u_order_action(business_env,actor_type,actor_id,request_key,id,order_id,request_hash,
      action,previous_version,state,resource_id,address_digest,evidence_hash,result)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [...owner,key,id,hash,cmd.action,cmd.version,external?'running':'applied',receipt.resource_id??null,
        cmd.action==='verify_address'?row.address_digest:null,evidence?digest(evidence):null,external?{...receipt,status:'pending'}:receipt])
    return {receipt,row,replay:false,external}
  })
}

export async function executeOrderCommand(rt: CustomizationRuntime,scope: MedusaContainer,actor: Actor,
  access: OrderAccess,orderId: string,input: unknown,ip?: string): Promise<OrderCommandReceipt> {
  const id=parseOrderId(orderId)
  const cmd=parseOrderCommand(input)
  if (!actor.id.trim() || actor.type==='card') forbidden()
  const {receipt,row,replay,external}=await reserve(rt,actor,access,id,cmd)
  const key=receipt.action_id
  if (external && !replay) {
    const custom=row.order_kind==='custom'
    const runtime=boundRuntime(rt,key)
    let validating=false
    try {
      if (custom && cmd.action==='cancel') {
        await rt.acl.cancelMedusaOrder(id)
      } else if (custom && cmd.action==='pay') {
        const checkout=await createPaymentIntent(runtime,{actor,id:row.custom_id,ip,body:{
          amount_cents:cmd.amount_minor,currency_code:cmd.currency_code,payment_provider:cmd.payment_provider,
          return_path:cmd.return_path,billing_address:cmd.billing_address,idempotency_key:key,expected_version:row.custom_version}})
        receipt.resource_id=checkout.id
      } else if (custom && cmd.action==='refund') {
        const refund=await refundOrder(runtime,{actor,id:row.custom_id,body:{tranche_id:cmd.allocation_id,amount_cents:cmd.amount_minor,
          reason:cmd.reason,offline_reference:cmd.offline_reference,idempotency_key:key}})
        receipt.resource_id=refund.id
        if (refund.status==='pending') receipt.status='pending'
        if (refund.status==='failed') conflict('Refund failed')
      } else {
        validating=true
        const current=await authoritativeOrder(rt.reader,id,access)
        if (current.busy_id!==key || current.address_digest!==row.address_digest ||
          current.native_version!==row.native_version || current.custom_version!==row.custom_version)
          conflict('Order changed during execution')
        current.busy_id=null
        const projection=summary(current,access)
        if (projection.version!==cmd.version || !projection.allowed_actions.includes(cmd.action)) conflict('Order action blocked')
        validateAmount(current,cmd)
        await validateNative(rt.reader,current,cmd)
        validating=false
        receipt.resource_id=await applyNative(scope,current,cmd,actor.id,key)
        if (cmd.action==='refund') {
          const observed=await recoverOrderEffect(rt.reader,current,key,cmd)
          if (!observed) pending()
          receipt.status=observed.status
        }
      }
    } catch (error) {
      const rejected=custom && ['pay','refund'].includes(cmd.action) &&
        (error instanceof CustomizationError || error instanceof ContractValidationError) && error.httpStatus<500
      if (validating) {
        // The native workflow was never called. Release only our unissued
        // package reservation and keep the rejected request in the audit.
        await rt.transaction(async tx=>{
          await tx.query('DELETE FROM d4u_order_task WHERE order_id=$1 AND cause=$2',[id,key])
          await finish(tx,receipt,'rejected')
        })
        throw error
      }
      await finish(rt.reader,receipt,rejected?'rejected':'uncertain')
      if (rejected) throw error
      pending()
    }
    await finish(rt.reader,receipt)
  }
  if (cmd.action==='pay' && receipt.resource_id) {
    const intent=await getIntent(rt.reader,receipt.resource_id)
    if (intent.custom_order_id!==row.custom_id || intent.customer_id!==actor.id) forbidden()
    return {...receipt,checkout:intentView(rt,intent)}
  }
  return receipt
}
