import { assertCustomWritable } from '../modules/customization/store'
import { requireCustomOrderAdminMutations } from '../lib/flow-transition-guards'
import { recordShippingOverride, shippingGuard } from '../modules/customization/shipping-guard'
import { createHash } from 'node:crypto'
import type { MedusaContainer } from '@medusajs/framework/types'
import type { OrderAccess } from '../adapters/order-center-query'
import { denyAutomaticRefund } from '../modules/payment-shared/refund-guard'
import { requireUnpaidCancellation, applyNative, validateNative } from '../adapters/order-center-native'
import { ContractValidationError, parseOrderCommand, parseOrderId, type OrderCommand, type OrderCommandReceipt } from '../shared/contracts'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { authoritativeOrder, checkCustomOrder } from '../modules/customization/order-authority'
import { recoverOrderEffect } from '../modules/customization/order-recovery'
import { summary } from '../modules/customization/order-center'
import { conflict, CustomizationError, forbidden, getOrder, newId, staffCapabilities,
  type Actor, type Connection, type CustomizationRuntime, type Row, type Transaction } from '../modules/customization/store'
import { cancelCustomOrder, decideQuote, reviseCustomQuote } from './customization/orders'
import { completeCustomOrder, reviewCustomArtifact, shipCustomOrder } from './customization/fulfillment'
import { recordCustomPayment } from './customization/payments'
import { createPaymentIntent, getIntent, intentView } from './customization/intents'

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value,(_k,v)=>
    !v || typeof v!=='object' || Array.isArray(v) ? v : Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])))).digest('hex')
}
function pending(): never {
  throw new ContractValidationError('ORDER_ACTION_PENDING','Reconcile the original operation')
}

export function nativeFulfillmentAction(action:unknown) {
  return typeof action==='string' && ['verify_address','fulfill','ship','complete','cancel'].includes(action)
}

function authorize(actor: Actor,access: OrderAccess,row: Row,cmd: OrderCommand) {
  if (actor.type==='customer') {
    if (actor.id!==access.customerId || row.customer_id!==actor.id || row.order_kind!=='custom' ||
      !row.valid_owner || !['pay','review_artifact','confirm_quote'].includes(cmd.action)) forbidden()
    return
  }
  if (actor.type!=='staff' || actor.crm || access.customerId!==null || cmd.action==='pay') forbidden()
  // Only ordinary standard orders may use delegated fulfillment. The authoritative
  // projection still checks stock, address, payment, risk and cancellation eligibility.
  if (row.order_kind==='standard' && access.nativeFulfillment && nativeFulfillmentAction(cmd.action)) return
  if (row.order_kind==='custom' ? !access.manage : !access.nativeAdmin || !actor.is_superadmin) forbidden()
  const needsFinance=cmd.action==='record_payment' ||
    (cmd.action==='cancel' && (row.order_kind!=='custom' || row.custom_stage===4))
  if (needsFinance && (!access.finance || !staffCapabilities(actor).can_finance)) forbidden()
}

function validateAmount(row: Row,cmd: OrderCommand) {
  if (!('amount_minor' in cmd)) return
  if (!row.priced || row.currency_code!==cmd.currency_code) conflict('Currency or ledger changed')
  if (cmd.amount_minor>Number(row.total)-Number(row.net)) conflict('Amount exceeds balance')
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

function normalizedShippingAddressJson(address: Extract<OrderCommand, { action: 'set_address' }>['address']) {
  const withCompany = address as Extract<OrderCommand, { action: 'set_address' }>['address'] & {
    company?: string | null
  }
  return {
    first_name: address.first_name,
    last_name: address.last_name,
    company: withCompany.company ?? null,
    address_1: address.address_1,
    address_2: address.address_2 ?? null,
    city: address.city,
    province: address.province ?? null,
    postal_code: address.postal_code,
    country_code: address.country_code,
    phone: address.phone,
  }
}

async function syncCustomShippingAddressMirror(
  db: Connection,
  customId: string,
  address: Extract<OrderCommand, { action: 'set_address' }>['address'],
) {
  const {
    rows: [col],
  } = await db.query<{ has_col: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_attribute
        WHERE attrelid = to_regclass('public.d4u_custom_order')
          AND attname = 'shipping_address_json' AND attnum > 0 AND NOT attisdropped
     ) AS has_col`,
  )
  if (!col?.has_col) return
  await db.query(
    `UPDATE d4u_custom_order
        SET shipping_address_json = $2::jsonb,
            shipping_address_updated_at = clock_timestamp(),
            updated_at = clock_timestamp()
      WHERE id = $1 AND deleted_at IS NULL`,
    [customId, JSON.stringify(normalizedShippingAddressJson(address))],
  )
}

async function local(rt: CustomizationRuntime,tx: Transaction,actor: Actor,row: Row,cmd: OrderCommand,key: string) {
  const id=row.custom_id
  const expected_version=row.custom_version
  switch (cmd.action) {
    case 'verify_address': return row.id
    case 'set_address': {
      const updated = await tx.query(
        `UPDATE d4u_custom_order
            SET shipping_address_json = $3::jsonb,
                shipping_address_updated_at = clock_timestamp(),
                version = version + 1,
                updated_at = clock_timestamp()
          WHERE id = $1 AND version = $2 AND deleted_at IS NULL
          RETURNING id`,
        [id, expected_version, JSON.stringify(normalizedShippingAddressJson(cmd.address))],
      )
      if (updated.rows.length !== 1) conflict('Custom order version changed')
      tx.observeOrder?.(row.id)
      return row.id
    }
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
      await shipCustomOrder(rt,{actor,id,body:{...cmd,expected_version,shipping_carrier:cmd.carrier,tracking_number:cmd.tracking_number}})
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
  rejected?: boolean
}

type ActionOutcome = 'pending' | 'applied' | 'rejected' | 'uncertain'

async function finish(db: Connection,receipt: OrderCommandReceipt,outcome: ActionOutcome=receipt.status) {
  const state=outcome==='pending'?'running':outcome
  const result={...receipt,status:outcome==='applied'?'applied':'pending'} as OrderCommandReceipt
  const params=[receipt.action_id,state,receipt.resource_id??null,result]
  const {rows}=await db.query(`UPDATE d4u_order_action SET state=$2,resource_id=$3,
      result=CASE WHEN $2 IN ('running','uncertain') THEN result||$4::jsonb ELSE $4::jsonb END,
      updated_at=clock_timestamp()
    WHERE id=$1 AND state IN ('running','uncertain') RETURNING state,result`,params)
  // A recovery or the original executor may have published the terminal
  // receipt first. Never return the loser's stale local observation.
  const actual=rows[0]??(await db.query('SELECT state,result FROM d4u_order_action WHERE id=$1',[receipt.action_id])).rows[0]
  if (!actual) pending()
  if (actual.state==='applied') Object.assign(receipt,actual.result)
  else receipt.status='pending'
  return actual.state as string
}

async function reserve(rt: CustomizationRuntime,actor: Actor,access: OrderAccess,id: string,cmd: OrderCommand): Promise<Claim> {
  const owner=[businessEnvironment(),actor.type,actor.id,cmd.idempotency_key]
  const hash=digest([id,cmd])
  return rt.transaction(async tx=>{
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[digest(owner)])
    const prior=(await tx.query(`SELECT * FROM d4u_order_action WHERE business_env=$1 AND actor_type=$2
      AND actor_id=$3 AND request_key=$4 FOR UPDATE`,owner)).rows[0]
    if (prior && prior.request_hash!==hash) conflict('Key already bound')
    if (!prior && cmd.action!=='pay') {
      const linked=await tx.query('SELECT id FROM d4u_custom_order WHERE (medusa_order_id=$1 OR (medusa_order_id IS NULL AND id=$1)) AND deleted_at IS NULL',[id])
      await assertCustomWritable(tx,null,linked.rows.map(o=>o.id))
    }
    // Wait for concurrent reservations to commit before rechecking shipment gates.
    if (cmd.action==='ship') await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['oc:'+id])
    else {
      const lock=await tx.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',['oc:'+id])
      if (!lock.rows[0].acquired) conflict('Order is busy')
    }
    await tx.query('SELECT id FROM d4u_custom_order WHERE medusa_order_id=$1 OR (medusa_order_id IS NULL AND id=$1) ORDER BY id FOR UPDATE',[id])
    const row=await authoritativeOrder(tx,id,access)
    authorize(actor,access,row,cmd)
    if (actor.type==='staff' && row.order_kind==='custom' &&
        ['propose_quote','confirm_quote','void_quote','record_payment','ship','complete','cancel'].includes(cmd.action))
      requireCustomOrderAdminMutations()
    if (prior) {
      if (prior.state==='applied' && prior.result.status!=='pending') return {receipt:prior.result,row,replay:true,external:false}
      if (prior.state==='rejected') conflict('Original operation was rejected')
      const {shippingOverride,...saved}=prior.result
      if (prior.state==='applied' && saved.status==='pending') {
        await tx.query("UPDATE d4u_order_action SET state='running' WHERE id=$1",[prior.id])
      }
      const observed=await recoverOrderEffect(tx,row,prior.id,cmd)
      if (observed) {
        const receipt={...saved,resource_id:observed.resource_id}
        const state=await finish(tx,receipt,observed.status)
        if (state==='applied') {
          await recordShippingOverride(tx,shippingOverride)
          if (cmd.action==='set_address' && row.order_kind==='custom' && row.custom_id && row.has_native_anchor!==false) {
            await syncCustomShippingAddressMirror(tx, row.custom_id, cmd.address)
          }
        }
        return {receipt,row,replay:true,external:false,rejected:state==='rejected'}
      }
      // COMMIT may have succeeded before the process received its reply.
      // Re-project only the exact, already committed cancellation.
      if (cmd.action==='cancel' && row.order_kind==='custom' && row.custom_status==='cancelled' &&
          row.valid_owner && row.native_status==='pending' && prior.resource_id===row.custom_id &&
          prior.order_id===id && prior.action==='cancel' && row.busy_id===prior.id) {
        const fact=await tx.query(`SELECT id FROM d4u_custom_order WHERE id=$1 AND (medusa_order_id=$2 OR (medusa_order_id IS NULL AND id=$2))
          AND status='cancelled' AND cancelled_at IS NOT NULL AND deleted_at IS NULL
          AND cancellation_summary_json->>'cancelled_by'=$3 AND cancellation_summary_json->>'reason'=$4`,
          [row.custom_id,id,actor.id,cmd.reason])
        if (fact.rows.length===1) return {receipt:{...saved,status:'applied'},row,replay:false,external:true}
      }
      pending()
    }
    if (cmd.action==='cancel' && row.order_kind!=='custom') requireUnpaidCancellation(row)
    const projection=summary(row,access)
    if (projection.version!==cmd.version) throw new ContractValidationError('ORDER_VERSION_CONFLICT','Refresh the order')
    if (!projection.allowed_actions.includes(cmd.action)) conflict('Order action blocked')
    validateAmount(row,cmd)
    const custom=row.order_kind==='custom'
    const hasNativeAnchor=row.has_native_anchor!==false
    const native=(cmd.action==='set_address' && (!custom || hasNativeAnchor)) || (!custom && cmd.action!=='verify_address')
    if (native) await validateNative(tx,row,cmd)
    const external=native || cmd.action==='pay' || (cmd.action==='cancel' && (!custom || hasNativeAnchor))
    const key=newId('oca')
    const receipt: OrderCommandReceipt={action_id:key,order_id:id,previous_version:cmd.version,action:cmd.action,status:'applied'}
    if (!native && cmd.action!=='pay')
      receipt.resource_id=await local(boundRuntime(rt,key,tx),tx,actor,row,cmd,key)
    const shippingOverride = native && (cmd.action==='fulfill' || cmd.action==='ship')
      ? await shippingGuard(tx,'native_order',id,cmd,actor.id,cmd.action,key) : undefined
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
        cmd.action==='verify_address'?row.address_digest:null,evidence?digest(evidence):null,external?{...receipt,status:'pending',shippingOverride}:receipt])
    if (cmd.action==='verify_address') tx.observeOrder?.(id)
    return {receipt,row,replay:false,external}
  })
}

export async function executeOrderCommand(rt: CustomizationRuntime,scope: MedusaContainer,actor: Actor,
  access: OrderAccess,orderId: string,input: unknown,ip?: string): Promise<OrderCommandReceipt> {
  // Reject before reserving an action, including a retry of a historical key.
  if ((input as Row | null)?.action==='refund') denyAutomaticRefund()
  const id=parseOrderId(orderId)
  const cmd=parseOrderCommand(input)
  if (!actor.id.trim() || actor.type==='card') forbidden()
  const claim=await reserve(rt,actor,access,id,cmd)
  if (claim.rejected) conflict('Original operation was rejected')
  const {receipt,row,replay,external}=claim
  const key=receipt.action_id
  if (external && !replay) {
    const custom=row.order_kind==='custom'
    const runtime=boundRuntime(rt,key)
    let validating=false
    try {
      if (custom && cmd.action==='cancel') {
        if (row.has_native_anchor!==false) await rt.acl.cancelMedusaOrder(id)
      } else if (custom && cmd.action==='pay') {
        const checkout=await createPaymentIntent(runtime,{actor,id:row.custom_id,ip,body:{
          amount_cents:cmd.amount_minor,currency_code:cmd.currency_code,payment_provider:cmd.payment_provider,
          return_path:cmd.return_path,billing_address:cmd.billing_address,idempotency_key:key,expected_version:row.custom_version}})
        receipt.resource_id=checkout.id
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
      }
    } catch (error) {
      const rejected=custom && cmd.action==='pay' &&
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
      const outcome: ActionOutcome=rejected?'rejected':'uncertain'
      const actual=await finish(rt.reader,receipt,outcome)
      if (actual==='applied' || actual==='running') return receipt
      if (actual==='rejected') {
        if (rejected) throw error
        conflict('Original operation was rejected')
      }
      pending()
    }
    const state = cmd.action==='fulfill' || cmd.action==='ship' ? await rt.transaction(async tx=>{
      const {rows}=await tx.query('SELECT result FROM d4u_order_action WHERE id=$1 FOR UPDATE',[key])
      const outcome=await finish(tx,receipt)
      if (outcome==='applied') await recordShippingOverride(tx,rows[0]?.result?.shippingOverride)
      return outcome
    }) : cmd.action==='set_address' && custom && row.custom_id ? await rt.transaction(async tx=>{
      const outcome=await finish(tx,receipt)
      if (outcome==='applied') await syncCustomShippingAddressMirror(tx, row.custom_id, cmd.address)
      return outcome
    }) : await finish(rt.reader,receipt)
    if (state==='rejected') conflict('Original operation was rejected')
  }
  if (cmd.action==='pay' && receipt.resource_id) {
    const intent=await getIntent(rt.reader,receipt.resource_id)
    if (intent.custom_order_id!==row.custom_id || intent.customer_id!==actor.id) forbidden()
    return {...receipt,checkout:intentView(rt,intent)}
  }
  return receipt
}
