import { MedusaError } from '@medusajs/framework/utils'
import { CheckoutInitialization, checkoutInitialization } from '../paypal/initialization'
import { PayPalOrderRequestError } from '../paypal/client'
import { installmentApproved, isOceanCustomerCancellation, oceanFinality } from '../payment-shared/ocean-finality'
import { randomBytes, randomUUID } from 'node:crypto'
import { decimal, equal, seal, sha256, storefrontReturnToken, storefrontReturnUrls, storefrontTokenPattern } from '../payment-shared/security'
import { closePendingInstallment, installmentProvider, planCredentials } from '../oceanpayment/installments'
import { configuredPaymentOptions } from '../../lib/payment-connections'
import { cancelOceanCheckout, cancelOceanOrder } from '../oceanpayment/cancel-checkout'
import { open } from '../customer-account/cipher'
import type { AccountWork } from '../customer-account/database'
import type { Connection, Row } from '../customization/store'
import type { CheckoutAction, CheckoutState, StorefrontCheckoutAttemptInput, StorefrontCheckoutAttemptView } from '../../shared/contracts'
import { cartOwnerConflict } from '../../lib/storefront-cart-access'
import { cartRevision, type CheckoutNative } from './cart'
import { CheckoutError, withCartLock } from './database'
import { requirePaymentDetails } from './payment-details'
import { lockHeldSaleProducts, lostSaleHold, reserveSales, settleCapturedHolds, verificationGraceMs } from './holds'

const table = 'd4u_storefront_checkout_attempt'
export interface CheckoutCaller { channels: string[]; actor?: string; capability?: string; ip: string }
const random = () => randomBytes(32).toString('base64url')
const tokenPattern = /^[A-Za-z0-9_-]{43,128}$/
export function requireCapability(row: Row | undefined, token?: string): asserts row is Row {
  if (!row || !token || !tokenPattern.test(token) || !equal(sha256(token),row.capability_hash))
    throw new CheckoutError(404,'ATTEMPT_NOT_FOUND')
}
export async function byRef(db: Connection, ref: string, caller: CheckoutCaller) {
  const {rows:[row]} = await db.query(`SELECT a.* FROM ${table} a JOIN cart c ON c.id=a.cart_id AND c.deleted_at IS NULL
    WHERE a.attempt_ref=$1 AND a.deleted_at IS NULL AND c.sales_channel_id=ANY($2::text[])`,[ref,caller.channels])
  requireCapability(row,caller.capability)
  return row
}

async function sessionEvidence(db: Connection, row: Row) {
  if (!row.payment_session_id) return
  const {rows:[evidence]} = await db.query(`SELECT s.id,s.deleted_at,s.provider_id,s.status,s.data,s.payment_collection_id,
    a.state='captured_order_pending' OR s.status='captured' OR s.data->>'capture_id' IS NOT NULL
      OR EXISTS(SELECT 1 FROM payment p WHERE p.payment_session_id=a.payment_session_id
      AND (p.captured_at IS NOT NULL OR p.data->>'capture_id' IS NOT NULL) AND p.deleted_at IS NULL) AS captured,
    r.payload AS ocean_receipt FROM ${table} a LEFT JOIN payment_session s ON s.id=a.payment_session_id
    LEFT JOIN d4u_content_record r ON r.key='ocean-receipt:'||a.payment_session_id AND r.deleted_at IS NULL
    WHERE a.id=$1 AND a.payment_session_id=$2`,[row.id,row.payment_session_id])
  if (!evidence) return
  // Medusa may have removed the session while recalculating the cart. Keep
  // local payment evidence and use only the original sealed PayPal order.
  if (!evidence.id && row.provider_id==='pp_paypal_paypal') return {...evidence,id:row.payment_session_id,deleted_at:true}
  if (!evidence.id) return
  if (evidence.provider_id !== row.provider_id || evidence.payment_collection_id !== row.payment_collection_id)
    throw new CheckoutError(409,'PAYMENT_SESSION_CHANGED')
  return evidence
}

type Observation = {state: CheckoutState; customerCancelled?: boolean; order?: StorefrontCheckoutAttemptView['order']; approved?: boolean; processing?: boolean; unapproved?: boolean; safeToRetry?: boolean; installmentApproved?: boolean}
const rejected = (state: string) => state === 'declined' || state === 'cancelled'
const needsOriginalCart = (state: CheckoutState) => state === 'initiating' || state === 'awaiting_provider'
const safeToRetry = (result: Observation) => rejected(result.state) || (result.state==='expired' && result.safeToRetry===true)
const settledOrApproved = (result: Observation) =>
  result.state === 'completed' || result.state === 'captured_order_pending' ||
  result.approved === true || result.processing === true || result.installmentApproved === true
const oceanState = (session?: Row) => oceanFinality('notification',session?.ocean_receipt,session?.data?.binding)
const captured = (session?: Row) => session?.captured || oceanState(session) === 'captured'

const oceanCard = (provider: string) => provider==='pp_oceanpayment_oceanpayment' || provider==='pp_oceanpayment-applepay_oceanpayment'

async function tryCloseRemoteCheckout(db: Connection, row: Row, secret: string, closePending=true): Promise<boolean> {
  const plan = installmentProvider(row.provider_id)
  const method = plan?.method ?? (row.provider_id==='pp_oceanpayment-applepay_oceanpayment' ? 'ApplePay' :
    row.provider_id==='pp_oceanpayment_oceanpayment' ? 'Credit Card' : undefined)
  if (!method) return false
  const session = await sessionEvidence(db, row)
  const binding = session?.data?.binding
  if (!session || session.deleted_at || session.status !== 'pending' || session.captured ||
      !binding || !equal(String(session.data.seal || ''), seal(binding, secret)) ||
      binding.session_id !== row.payment_session_id || binding.attempt_ref !== row.attempt_ref ||
      binding.method !== method || binding.amount !== decimal(row.amount_major) ||
      binding.currency !== row.currency_code.toUpperCase() ||
      (plan && typeof binding.trade_id !== 'string')) {
    return false
  }
  try {
    if (!closePending) {
      // A status read may verify a signed miss, never close a pending trade.
      if (plan || session.ocean_receipt) return false
      const apple = method==='ApplePay'
      const options = await configuredPaymentOptions(apple ? 'applepay' : 'ocean', {
        database_url:process.env.DATABASE_URL!, session_secret:secret, runtime_config:true,
        account:'', terminal:'', secure_code:'', applepay_terminal:'', applepay_secure_code:'', environment:'',
      },session.data)
      return await cancelOceanOrder({account:options.account,terminal:apple && options.applepay_terminal || options.terminal,
        code:apple && options.applepay_secure_code || options.secure_code},binding.order_number ?? binding.session_id,
        binding.currency,binding.amount,options.environment==='production',{closePending:false})
    }
    if (plan) {
      return await closePendingInstallment(planCredentials(plan), binding.order_number ?? binding.session_id, binding.trade_id)
    }
    return await cancelOceanCheckout(session.data, secret, session.ocean_receipt)
  } catch (error) {
    console.warn(JSON.stringify({
      event: 'storefront_checkout_remote_cancel_error',
      provider_id: row.provider_id,
      error_name: error instanceof Error ? error.name : 'UnknownError',
    }))
    return false
  }
}

async function hasGatewayEvidence(db: Connection, row: Row) {
  return !!row.payment_session_id && (await db.query(
    'SELECT 1 FROM d4u_payment_gateway_evidence WHERE session_id=$1 LIMIT 1',[row.payment_session_id])).rows.length>0
}

async function observed(db: Connection, native: CheckoutNative, row: Row, lookup?: {secret:string; closePending:boolean}): Promise<Observation> {
  const order = await native.order(row.cart_id)
  const session = await sessionEvidence(db,row)
  if (order && (captured(session) || !rejected(row.state))) {
    if (row.order_id === order.id || captured(session)) return {state:'completed',order}
    const owner = await db.query(`SELECT 1 FROM ${table} WHERE cart_id=$1 AND order_id=$2 AND id<>$3
      AND state='completed' AND deleted_at IS NULL LIMIT 1`,[row.cart_id,order.id,row.id])
    if (!owner.rows.length && oceanState(session) !== 'declined') return {state:'completed',order}
  }
  if (row.state === 'captured_order_pending' || captured(session)) return {state:'captured_order_pending'}
  if (row.state==='completed') return {state:'verifying'}
  if (row.state === 'cancelled') return {state:'cancelled'}
  // The webhook may already have persisted a terminal decline before the browser returns.
  if (row.state === 'declined' || oceanState(session) === 'declined')
    return {state:'declined', customerCancelled:isOceanCustomerCancellation(session?.ocean_receipt)}
  // Unlike PayPal's approval, this never initiates capture from the browser.
  if (session && !session.deleted_at && session.status==='pending' &&
      session.data?.binding?.attempt_ref===row.attempt_ref &&
      installmentApproved(session.id,row.provider_id,session.data.binding,session.ocean_receipt))
    return {state:'verifying',installmentApproved:true}
  const expires = new Date(row.expires_at).getTime()
  const expired = row.state === 'expired' || expires <= Date.now()
  const uncertain: Observation = {state:row.state === 'expired' || expires + verificationGraceMs <= Date.now() ? 'expired' : 'verifying'}
  let approved = false, unapproved = false
  if (row.provider_id === 'pp_paypal_paypal') {
    const saved = row.gateway_binding
    const data = saved?.binding?.order_id && !session?.data?.binding?.order_id ? saved : session?.data
    const binding = data?.binding
    const unavailable = () => new CheckoutError(503,'PAYPAL_EVIDENCE_UNAVAILABLE')
    if (expired) {
      if (row.recovery_status==='manual_resolution_required' || row.order_id ||
          await hasGatewayEvidence(db,row))
        return {state:'captured_order_pending'}
      if (session?.status==='authorized') return {state:'verifying',processing:true}
      if (!binding?.order_id) {
        // A session id is reserved before the provider issues an order.
        // Never infer absence from a lost binding after dispatch or capture.
        if (saved?.clearing || row.action_ciphertext || session?.data?.approval_url || session?.data?.order_id ||
            saved?.order_id || row.state==='verifying' || row.failure_code==='SESSION_INITIALIZATION_FAILED') throw unavailable()
        return {state:'expired',safeToRetry:true,unapproved:true}
      }
      // paypalEvidence validates the seal and config revision before GET.
      // Bind even a 404 (which has no purchase unit) to this original attempt.
      if (!session || binding.session_id!==row.payment_session_id || binding.attempt_ref!==row.attempt_ref ||
          binding.amount!==decimal(row.amount_major) || binding.currency!==row.currency_code.toUpperCase() ||
          (saved?.binding?.order_id && saved.seal!==data.seal)) throw unavailable()
    }
    if (binding && session) {
      let evidence: Awaited<ReturnType<CheckoutNative['paypalEvidence']>>
      try {
        evidence = await native.paypalEvidence(data,session.id)
      } catch (error) {
        if (!expired) return uncertain
        if (error instanceof PayPalOrderRequestError && error.status===404 && error.gatewayErrorName==='RESOURCE_NOT_FOUND' &&
            !saved?.clearing && row.state!=='verifying') return {state:'expired',safeToRetry:true,unapproved:true}
        throw unavailable()
      }
      // A detached capture may already be allocated even though the native
      // session can no longer authorize it. Recovery posts the original debit.
      if (evidence === 'captured' || (expired && evidence === 'processing' && await hasGatewayEvidence(db,row)))
        return {state:'captured_order_pending'}
      if (evidence === 'declined' || evidence === 'cancelled') return {state:evidence}
      if (evidence === 'processing' || evidence === 'completed') return {state:'verifying',processing:true}
      if (evidence === 'unknown') {
        if (expired) throw unavailable()
        return uncertain
      }
      approved = evidence === 'approved'
      unapproved = evidence === 'pending'
      if (approved && row.state === 'awaiting_provider' && expired && expires + verificationGraceMs > Date.now())
        return {state:'verifying',approved:true}
      if (approved && row.state === 'verifying' && uncertain.state !== 'expired')
        return {...uncertain,approved:true}
      // APPROVED can still describe an interrupted capture whose remote result
      // has not arrived. Expiry alone cannot retire that payment authority.
      if (expired) return {state:'expired',safeToRetry:unapproved && row.state!=='verifying',approved,unapproved}
    }
  }
  if (lookup && expired && oceanCard(row.provider_id) && session) {
    if (row.recovery_status!=='pending' || await hasGatewayEvidence(db,row)) return {state:'captured_order_pending'}
    if (await tryCloseRemoteCheckout(db,row,lookup.secret,lookup.closePending)) return {state:'cancelled'}
    return uncertain
  }
  if (row.payment_session_id && (!session || session.deleted_at || !session.data?.binding)) return uncertain
  if (expired) return {state:'expired',safeToRetry:!row.payment_session_id}
  if (row.action_ciphertext && session?.data?.binding) return {state:'awaiting_provider',approved,unapproved}
  return {state:'initiating',approved,unapproved}
}

function view(row: Row, result: Awaited<ReturnType<typeof observed>>, secret: string): StorefrontCheckoutAttemptView {
  const {state,order} = result
  return {attempt_ref:row.attempt_ref,
    state:state==='declined' && result.customerCancelled ? 'cancelled' : state,
    safe_to_retry:safeToRetry(result),
    ...(result.installmentApproved && state==='verifying' && (row.provider_id==='pp_oceanpayment-afterpay_oceanpayment'
      ? {afterpay_approved:true as const} : {klarna_approved:true as const})),
    provider_id:row.provider_id,cart_id:row.cart_id,cart_revision:row.cart_revision,
    amount:row.amount_major,currency_code:row.currency_code,expires_at:new Date(row.expires_at).toISOString(),
    ...(order && {order}),...(state==='awaiting_provider' && row.action_ciphertext && {
      action:open<CheckoutAction>(secret,'storefront-action:'+row.attempt_ref,row.action_ciphertext)}),
    ...(['initiating','verifying','captured_order_pending'].includes(state) && {retry_after_seconds:3}),
    ...(row.failure_code && !order && {failure_code:row.failure_code})}
}

export async function readAttempt(db: Connection, native: CheckoutNative, ref: string, caller: CheckoutCaller, secret: string) {
  return readStatus(db,native,await byRef(db,ref,caller),secret)
}

// A lost create response leaves the browser with its pre-issued capability but no ref.
// Check only the newest attempt. Never fall back to an older payment or rotate authority.
export async function readPreparedAttempt(db: Connection, native: CheckoutNative, cartId: string, caller: CheckoutCaller, secret: string) {
  if (!caller.capability || !tokenPattern.test(caller.capability)) throw new CheckoutError(404,'ATTEMPT_NOT_FOUND')
  const {rows:[row]} = await db.query(`SELECT a.* FROM ${table} a JOIN cart c ON c.id=a.cart_id AND c.deleted_at IS NULL
    WHERE a.cart_id=$1 AND a.deleted_at IS NULL AND c.sales_channel_id=ANY($2::text[])
    ORDER BY a.created_at DESC,a.id DESC LIMIT 1`,[cartId,caller.channels])
  requireCapability(row,caller.capability)
  return readStatus(db,native,row,secret)
}

async function readStatus(db: Connection, native: CheckoutNative, row: Row, secret: string) {
  if (row.recovery_status==='manual_resolution_required') return view(row,{state:'captured_order_pending'},secret)
  const result = await observed(db,native,row,{secret,closePending:false})
  if (needsOriginalCart(result.state) && cartRevision(await native.cart(row.cart_id)) !== row.cart_revision)
    return view({...row,failure_code:'CART_CHANGED'},{state:'verifying'},secret)
  return replayView(row,result,secret)
}

// A second tab or a status read can recover the original trade, but must
// never dispatch an embedded card form or Apple Pay a second time.
function replayView(row: Row, result: Observation, secret: string) {
  const singleUse = row.provider_id === 'pp_oceanpayment_oceanpayment' ||
    row.provider_id === 'pp_oceanpayment-applepay_oceanpayment'
  return view(singleUse ? {...row,action_ciphertext:null} : row,result,secret)
}

async function persist(work: AccountWork, native: CheckoutNative, row: Row, result: Awaited<ReturnType<typeof observed>>, failure?: string, unissuedSession?: string) {
  await work.transaction(async db=>{
    if (result.state === 'completed' || result.state === 'captured_order_pending') await lockHeldSaleProducts(db,row.attempt_ref)
    const {rows:[current]} = await db.query(`SELECT state,recovery_status,failure_code FROM ${table} WHERE id=$1 FOR UPDATE`,[row.id])
    if (current.recovery_status==='manual_resolution_required') {
      result.state='captured_order_pending'
      delete result.order
      return
    }
    // A missing session alone is not proof: Medusa also deletes it on an
    // ambiguous POST timeout. Require positive evidence from this invocation.
    if (unissuedSession && row.provider_id==='pp_paypal_paypal' && result.state==='verifying' &&
        current.state==='initiating' && current.recovery_status==='pending') {
      const orphan = await db.query(`SELECT 1 FROM ${table} WHERE id=$1 AND (payment_session_id=$2 OR payment_session_id IS NULL)
        AND gateway_binding IS NULL AND action_ciphertext IS NULL AND order_id IS NULL AND deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM payment_session WHERE id=$2)
        AND NOT EXISTS (SELECT 1 FROM payment WHERE payment_session_id=$2)
        AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence WHERE session_id=$2)`,[row.id,unissuedSession])
      if (orphan.rows.length) result.state='declined'
    }
    if ((row.provider_id==='pp_paypal_paypal' || oceanCard(row.provider_id)) && !rejected(row.state) && safeToRetry(result) &&
        (row.state==='expired' || new Date(row.expires_at).getTime()<=Date.now())) {
      // A receipt can arrive during GET. Never retire over a newer debit.
      const session = await sessionEvidence(db,row)
      if (captured(session) || await hasGatewayEvidence(db,row)) {
        result.state='captured_order_pending'
        return
      }
      if (session?.status==='authorized' || (current.state==='verifying' && row.state!=='verifying'))
        throw new CheckoutError(409,'CANCELLATION_UNCONFIRMED')
    }
    if (result.state==='cancelled' && current.state==='verifying' && row.state!=='verifying')
      throw new CheckoutError(409,'CANCELLATION_UNCONFIRMED')
    if (current.state === 'completed' && !result.order) {
      result.order = await native.order(row.cart_id)
      if (result.order) result.state = 'completed'
      else if (result.state !== 'captured_order_pending') result.state = 'verifying'
    } else if (rejected(current.state)) {
      if (result.state !== 'captured_order_pending' && !(result.order && captured(await sessionEvidence(db,row)))) {
        result.state = current.state
        delete result.order
      }
    } else if (current.state === 'captured_order_pending' && !result.order) result.state = current.state
    else if (current.state === 'expired' && !result.installmentApproved &&
             !['captured_order_pending','completed','declined','cancelled'].includes(result.state)) result.state=current.state
    const {state,order} = result
    if (state!=='completed' && state!=='captured_order_pending') {
      // A replay has no new failure of its own. Keep an uncertain initial
      // dispatch marked even if a later complete sees a missing session.
      if (current.failure_code==='SESSION_INITIALIZATION_FAILED') failure=current.failure_code
      else failure ??= current.failure_code ?? undefined
    }
    if (state==='completed' || state==='captured_order_pending') {
      const allocated = await settleCapturedHolds(db,row.id)
      if (!allocated && state==='captured_order_pending') failure = lostSaleHold
    } else if (rejected(state) || state==='expired') {
      await db.query(`UPDATE d4u_catalog_sale_hold SET status=$2,updated_at=now()
        WHERE attempt_id=$1 AND status='held' AND deleted_at IS NULL`,[row.id,state==='expired'?'expired':'released'])
    }
    await db.query(`UPDATE ${table} SET state=$2,order_id=coalesce($3,order_id),failure_code=$4,updated_at=now(),
      recovery_status=CASE WHEN $2='completed' THEN 'completed' ELSE recovery_status END,
      recovery_lease_token=CASE WHEN $2<>'completed' THEN recovery_lease_token END,
      recovery_lease_until=CASE WHEN $2<>'completed' THEN recovery_lease_until END,
      next_recovery_at=CASE WHEN $2<>'completed' THEN next_recovery_at END,
      action_ciphertext=CASE WHEN $2 IN ('awaiting_provider','initiating','verifying') THEN action_ciphertext END WHERE id=$1`,
      [row.id,state,order?.id ?? null,failure ?? null])
  })
  row.state = result.state
  row.failure_code = failure
}

async function initialize(db: AccountWork, native: CheckoutNative, cart: Row, row: Row, caller: CheckoutCaller, secret: string) {
  let failed = false
  let cartChanged = false
  const trace = new CheckoutInitialization(row.attempt_ref)
  try {
    await checkoutInitialization.run(trace,()=>native.initiate(cart,row,caller.ip,secret))
  } catch (error) {
    failed = true
    cartChanged = (error instanceof CheckoutError && error.code==='CART_CHANGED') ||
      (error instanceof MedusaError && error.message==='CART_CHANGED')
    trace.log(row.provider_id,error)
  }
  const saved = (await db.query(`SELECT * FROM ${table} WHERE id=$1`,[row.id])).rows[0]
  const result = await observed(db,native,saved)
  // No capture has started during initiation. A missed initial lookup must not
  // turn a valid unpaid redirect into an un-cancellable verifying attempt.
  if (!failed && saved.provider_id==='pp_paypal_paypal' && saved.action_ciphertext && result.state==='verifying' && !result.processing)
    result.state='awaiting_provider'
  if (failed && !saved.action_ciphertext && !saved.payment_session_id && result.state === 'initiating')
    result.state = saved.gateway_binding || saved.order_id || trace.session ? 'verifying' : 'declined'
  // Never let a late workflow error override an uncertain or captured payment.
  const failure = cartChanged && safeToRetry(result) ? 'CART_CHANGED' : failed ? 'SESSION_INITIALIZATION_FAILED' : undefined
  await persist(db,native,saved,result,failure,failed ? trace.unissuedSession : undefined)
  if (cartChanged && safeToRetry(result)) throw new CheckoutError(409,'CART_CHANGED')
  return view(saved,result,secret)
}

export async function createAttempt(db: AccountWork, native: CheckoutNative, input: StorefrontCheckoutAttemptInput,
  key: string, caller: CheckoutCaller, secret: string) {
  if (!key || !/^[A-Za-z0-9._:-]{1,200}$/.test(key)) throw new CheckoutError(400,'IDEMPOTENCY_KEY_REQUIRED')
  const cart = await native.cart(input.cart_id)
  if (!caller.channels.includes(cart.sales_channel_id)) throw new CheckoutError(404,'CART_NOT_FOUND')
  if (caller.capability !== undefined && !tokenPattern.test(caller.capability)) throw new CheckoutError(400,'INVALID_CAPABILITY')
  if (cart.customer?.has_account === true && !caller.actor) throw new CheckoutError(401,'AUTHENTICATION_REQUIRED')
  if (cartOwnerConflict(cart,caller.actor)) throw new CheckoutError(403,'CART_OWNERSHIP_CONFLICT')
  // Even replay can consult PayPal or re-initialize a pending session.
  requirePaymentDetails(cart)
  const revision = cartRevision(cart)
  const fingerprint = sha256(JSON.stringify([cart.id,input.cart_revision,input.provider_id,'next_storefront',caller.actor ?? null]))
  const {rows} = await db.query(`SELECT * FROM ${table} WHERE cart_id=$1 AND deleted_at IS NULL ORDER BY created_at DESC,id DESC`,[cart.id])
  const same = rows.find(a=>a.idempotency_key===key || a.idempotency_aliases?.includes(key))
  if (same && same.fingerprint_hash !== fingerprint) throw new CheckoutError(409,'IDEMPOTENCY_CONFLICT')
  for (const prior of same ? [same] : rows) {
    // Ambiguous expiry of an already-issued external payment is never proof it cannot settle.
    const owner = !!caller.actor && cart.customer?.has_account === true && cart.customer_id === caller.actor && prior.customer_id === caller.actor
    const authorized=owner || (!!caller.capability && equal(sha256(caller.capability),prior.capability_hash))
    const result = await observed(db,native,prior,{secret,closePending:!same && authorized})
    if (result.state==='captured_order_pending' && prior.provider_id==='pp_paypal_paypal' && authorized)
      return view(prior,result,secret)
    const reusable = prior.fingerprint_hash === fingerprint
    const closed = safeToRetry(result)
    if (!same && closed) {
      // Fence late approvals and avoid rechecking every superseded PayPal
      // redirect on all subsequent submissions. persist rechecks under lock.
      if (result.state==='expired' && prior.provider_id==='pp_paypal_paypal') result.state='cancelled'
      await persist(db,native,prior,result)
      if (safeToRetry(result)) continue
    }
    if (!same && input.cart_revision !== revision && result.state !== 'completed')
      throw new CheckoutError(409,'CART_CHANGED',revision)
    if (!owner && !same && ['verifying','captured_order_pending'].includes(result.state)) throw new CheckoutError(409,'CHECKOUT_ALREADY_IN_PROGRESS')
    if (!owner && !same && !reusable && result.state!=='completed') throw new CheckoutError(409,'CHECKOUT_ALREADY_IN_PROGRESS')
    if (!owner && !caller.capability && same && prior.cart_revision === revision && result.state!=='completed') {
      // Keep the legacy action-free acknowledgement on an unchanged cart.
      return view({...prior,action_ciphertext:null},result,secret)
    }
    if (!owner) requireCapability(prior,caller.capability)
    // createAttempt runs under the same cart advisory lock as complete. The
    // UPDATE takes the attempt row lock and never stores the capability itself.
    if (owner && caller.capability) await db.query(`UPDATE ${table} SET capability_hash=$2,updated_at=now() WHERE id=$1`,
      [prior.id,sha256(caller.capability)])
    if (needsOriginalCart(result.state) && revision !== prior.cart_revision) {
      // Keep the authorized original attempt available to readStatus, but
      // do not resume it or report a pending charge for a stale cart.
      throw new CheckoutError(409,'CART_CHANGED',revision)
    }
    if (!same && reusable) await db.query(`UPDATE ${table} SET idempotency_aliases=idempotency_aliases || jsonb_build_array($2::text)
      WHERE id=$1`,[prior.id,key])
    if (result.state === 'initiating' && !prior.payment_session_id) {
      if (!reusable) return view(prior,result,secret)
      await native.validate(cart)
      await native.policy(cart,prior.provider_id,caller.ip)
      return initialize(db,native,cart,prior,caller,secret)
    }
    await persist(db,native,prior,result)
    return replayView(prior,result,secret)
  }
  const order = await native.order(cart.id)
  if (order && !(caller.actor && cart.customer_id === caller.actor)) throw new CheckoutError(403,'CHECKOUT_CAPABILITY_REQUIRED')
  if (cart.completed_at && !order) throw new CheckoutError(409,'ORDER_RECONCILIATION_REQUIRED')
  if (!order && input.cart_revision !== revision) throw new CheckoutError(409,'CART_CHANGED',revision)
  const token = caller.capability ?? random()
  if (!tokenPattern.test(token)) throw new CheckoutError(400,'INVALID_CAPABILITY')
  const ref = 'chk_'+random()
  let collection: string | null = null
  if (!order) {
    storefrontReturnUrls(ref)
    await native.validate(cart)
    await native.policy(cart,input.provider_id,caller.ip)
    collection = await native.collection(cart)
    if (cart.payment_collection?.payment_sessions?.some(session=>!rows.some(prior=>prior.payment_session_id === session.id)))
      throw new CheckoutError(409,'PAYMENT_SESSION_ALREADY_EXISTS')
  }
  const row = await db.transaction(async tx=>{
    const expires = new Date(Date.now()+15*60_000)
    const {rows:[a]} = await tx.query(`INSERT INTO ${table}(id,attempt_ref,capability_hash,idempotency_key,fingerprint_hash,cart_id,cart_revision,
      customer_id,provider_id,return_profile,payment_collection_id,amount_major,currency_code,state,order_id,expires_at,return_token_hash)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'next_storefront',$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
      [randomUUID(),ref,sha256(token),key,fingerprint,cart.id,revision,caller.actor ?? null,input.provider_id,collection,
        decimal(order?.total ?? cart.total),cart.currency_code,order?'completed':'initiating',order?.id ?? null,expires,sha256(storefrontReturnToken(ref,secret))])
    if (!order) await reserveSales(tx,cart,a.id,expires)
    return a
  })
  if (order) return {...view(row,{state:'completed',order},secret),capability_token:token}
  return {...await initialize(db,native,cart,row,caller,secret),capability_token:token}
}

// Called by the shopper's cancel/switch action under the cart lock.
export async function cancelCheckoutAttempt(db: AccountWork, native: CheckoutNative, ref: string, caller: CheckoutCaller, secret: string) {
  return cancelRow(db,native,await byRef(db,ref,caller),secret)
}

async function cancelRow(db: AccountWork, native: CheckoutNative, row: Row, secret: string, observation?: Observation) {
  const plan = installmentProvider(row.provider_id)
  const paypal = row.provider_id==='pp_paypal_paypal'
  const method = plan?.method ?? (row.provider_id==='pp_oceanpayment-applepay_oceanpayment' ? 'ApplePay' :
    row.provider_id==='pp_oceanpayment_oceanpayment' ? 'Credit Card' : undefined)
  const unavailable = () => new CheckoutError(409,'CANCELLATION_UNCONFIRMED')
  if ((!method && !paypal) || row.recovery_status==='manual_resolution_required') throw unavailable()
  const before = observation ?? await observed(db,native,row)
  if (rejected(before.state) || before.state==='completed' || before.state==='captured_order_pending') return view(row,before,secret)
  if (before.approved || before.processing || before.installmentApproved || row.state === 'verifying') throw unavailable()
  const remoteClosed = paypal ? before.unapproved : await tryCloseRemoteCheckout(db, row, secret)
  const result = paypal ? before : await observed(db,native,row)
  if (settledOrApproved(result)) {
    await persist(db, native, row, result)
    return view(row, result, secret)
  }
  if (!remoteClosed && !safeToRetry(result) && oceanCard(row.provider_id) &&
      (row.state==='expired' || new Date(row.expires_at).getTime()<=Date.now())) throw unavailable()
  if (!remoteClosed && !safeToRetry(result)) console.warn(JSON.stringify({
    event:'storefront_checkout_cancel_unconfirmed_retired',provider_id:row.provider_id,prior_state:result.state,
  }))
  if (!rejected(result.state)) result.state = 'cancelled'
  await persist(db,native,row,result,'CUSTOMER_CANCELLED')
  return view(row,result,secret)
}

export const cancelInstallmentAttempt = cancelCheckoutAttempt

export async function completeAttempt(db: AccountWork, native: CheckoutNative, ref: string, caller: CheckoutCaller, secret: string) {
  return completeRow(db,native,await byRef(db,ref,caller),secret)
}

// All callers hold the cart advisory lock and authenticate the specific attempt first.
async function completeRow(db: AccountWork, native: CheckoutNative, row: Row, secret: string, observation?: Observation) {
  if (row.recovery_status==='manual_resolution_required') return view(row,{state:'captured_order_pending'},secret)
  let result = observation ?? await observed(db,native,row)
  if (['completed','declined','cancelled','expired'].includes(result.state)) {
    await persist(db,native,row,result)
    return view(row,result,secret)
  }
  const cart = await native.cart(row.cart_id)
  const session = cart.payment_collection?.payment_sessions ?? []
  if (cart.payment_collection?.id !== row.payment_collection_id || session.length !== 1 ||
      session[0].id !== row.payment_session_id || session[0].provider_id !== row.provider_id) {
    if (observation && result.state!=='captured_order_pending') throw new CheckoutError(409,'PAYMENT_SESSION_CHANGED')
    if (result.state !== 'captured_order_pending') result = {state:'verifying'}
    await persist(db,native,row,result,'PAYMENT_SESSION_CHANGED')
    return view(row,result,secret)
  }
  if (cartRevision(cart) !== row.cart_revision) {
    if (result.state==='captured_order_pending') {
      await persist(db,native,row,result,'CART_CHANGED')
      return view(row,result,secret)
    }
    throw new CheckoutError(409,'CART_CHANGED',cartRevision(cart))
  }
  // Only an approved PayPal order can start a capture. Ocean settles through
  // its verified receipt. Leave the payment action usable until then.
  if (result.state==='captured_order_pending') {
    await persist(db,native,row,result)
    if (row.failure_code === lostSaleHold || result.state !== 'captured_order_pending') return view(row,result,secret)
  } else if (result.approved) {
    if (!['awaiting_provider','verifying'].includes(row.state) || cart.completed_at ||
        decimal(cart.total)!==decimal(row.amount_major) || cart.currency_code!==row.currency_code ||
        (await db.query(`SELECT 1 FROM ${table} WHERE cart_id=$1 AND deleted_at IS NULL AND id<>$2
          AND (state IN ('completed','captured_order_pending') OR order_id IS NOT NULL OR created_at>$3) LIMIT 1`,
        [row.cart_id,row.id,row.created_at])).rows.length) throw new CheckoutError(409,'PAYMENT_SESSION_CHANGED')
    await native.validate(cart)
    const expires = new Date(row.expires_at).getTime()
    if (expires <= Date.now()) {
      // An interrupted capture already has a fixed grace period. Do not start another
      // one after the original deadline, or extend that deadline on repeated returns.
      if (row.state !== 'awaiting_provider' || expires + verificationGraceMs <= Date.now())
        return view(row,{state:'verifying'},secret)
      await db.transaction(async tx=>{
        await reserveSales(tx,cart,row.id,new Date(expires + verificationGraceMs),true,true)
        const changed = await tx.query(`UPDATE ${table} SET state='verifying',updated_at=now()
          WHERE id=$1 AND state='awaiting_provider' AND recovery_status='pending' AND deleted_at IS NULL
          AND expires_at + ${verificationGraceMs} * interval '1 millisecond' > now() RETURNING id`,[row.id])
        if (!changed.rows.length) throw new CheckoutError(409,'PAYMENT_SESSION_CHANGED')
      })
    }
  } else {
    if (result.state==='verifying' && row.state==='awaiting_provider' && !result.installmentApproved && !result.processing)
      return view(row,result,secret)
    await persist(db,native,row,result)
    return view(row,result,secret)
  }
  try { await native.finish(row.cart_id) } catch { /* The gateway may have captured before native compensation. */ }
  row = (await db.query(`SELECT * FROM ${table} WHERE id=$1 AND deleted_at IS NULL`,[row.id])).rows[0]
  result = await observed(db,native,row)
  await persist(db,native,row,result)
  return view(row,result,secret)
}

function returnSummary(view: StorefrontCheckoutAttemptView) {
  const {state,amount,currency_code,klarna_approved,afterpay_approved,retry_after_seconds,order} = view
  return {state,amount,currency_code,safe_to_retry:view.safe_to_retry,
    ...(klarna_approved && {klarna_approved}),...(afterpay_approved && {afterpay_approved}),
    ...(retry_after_seconds && {retry_after_seconds}),
    ...(order && {order:{display_id:order.display_id,total:order.total,currency_code:order.currency_code,status:order.status}})}
}

async function boundPayPal(db: Connection, row: Row, secret: string) {
  const session = await sessionEvidence(db,row)
  const binding = session?.data?.binding
  if (!session || session.deleted_at || ['canceled','error'].includes(session.status) || !binding ||
      binding.session_id!==row.payment_session_id || binding.attempt_ref!==row.attempt_ref ||
      binding.amount!==decimal(row.amount_major) || binding.currency!==row.currency_code.toUpperCase() ||
      !equal(String(session.data.seal || ''),seal(binding,secret))) throw new CheckoutError(409,'PAYMENT_SESSION_CHANGED')
  return binding
}

export async function confirmStorefrontReturn(db: Connection, native: CheckoutNative, body: any, channels: string[], secret: string) {
  if (!body || typeof body.rt!=='string' || !storefrontTokenPattern.test(body.rt) ||
      Object.keys(body).some(k=>!['rt','provider_token','cancelled'].includes(k)) ||
      (body.cancelled!==undefined && typeof body.cancelled!=='boolean') ||
      (body.provider_token!==undefined && (typeof body.provider_token!=='string' || !/^[A-Za-z0-9_-]{1,128}$/.test(body.provider_token))))
    throw new CheckoutError(400,'INVALID_INPUT')
  const lookup = async (conn: Connection) => {
    const {rows:[row]} = await conn.query(`SELECT a.* FROM ${table} a JOIN cart c ON c.id=a.cart_id
      WHERE a.return_token_hash=$1 AND c.sales_channel_id=ANY($2::text[]) AND a.deleted_at IS NULL AND c.deleted_at IS NULL`,
      [sha256(body.rt),channels])
    if (!row) throw new CheckoutError(404,'ATTEMPT_NOT_FOUND')
    return row
  }
  const first = await lookup(db)
  return withCartLock(first.cart_id,async work=>{
    const row = await lookup(work)
    if (row.cart_id!==first.cart_id || row.id!==first.id) throw new CheckoutError(404,'ATTEMPT_NOT_FOUND')
    if (row.recovery_status==='manual_resolution_required') return returnSummary(view(row,{state:'captured_order_pending'},secret))
    const paypal = row.provider_id==='pp_paypal_paypal'
    const canFinish = paypal && body.provider_token && !body.cancelled &&
      ['awaiting_provider','verifying','captured_order_pending'].includes(row.state)
    if (canFinish) {
      const binding = await boundPayPal(work,row,secret)
      if (binding.order_id!==body.provider_token) throw new CheckoutError(422,'INVALID_PAYMENT_REFERENCE')
    }
    const result = await observed(work,native,row)
    if (body.cancelled && !settledOrApproved(result) && !rejected(result.state) && row.state!=='verifying')
      return returnSummary(await cancelRow(work,native,row,secret,result))
    if (canFinish && ((result.approved && result.state!=='expired') || result.state==='captured_order_pending'))
      return returnSummary(await completeRow(work,native,row,secret,result))
    if (result.approved && result.state!=='expired') result.state='verifying'
    if (result.state==='expired' && !paypal && !oceanCard(row.provider_id) && row.state!=='verifying') result.safeToRetry=true
    return returnSummary(view({...row,action_ciphertext:null},result,secret))
  })
}

// Webhooks and expiry never borrow the shopper's capability. Re-read under the
// same cart lock used by switch, complete and cart mutations.
export async function recoverPayPalAttempt(native: CheckoutNative, cartId: string, sessionId: string, orderId?: string) {
  return withCartLock(cartId,async db=>{
    const {rows:[row]} = await db.query(`SELECT * FROM ${table} WHERE cart_id=$1 AND payment_session_id=$2
      AND provider_id='pp_paypal_paypal' AND deleted_at IS NULL AND recovery_status='pending'`,[cartId,sessionId])
    if (!row || !['awaiting_provider','verifying','captured_order_pending'].includes(row.state)) {
      console.warn(JSON.stringify({event:'storefront_paypal_recovery_skipped',reason:'inactive'}))
      return
    }
    const secret = process.env.COOKIE_SECRET!
    const binding = await boundPayPal(db,row,secret)
    if (orderId!==undefined && binding.order_id!==orderId) throw new CheckoutError(409,'PAYMENT_SESSION_CHANGED')
    const result = await observed(db,native,row)
    if (!orderId && result.state==='expired' && result.unapproved) {
      await persist(db,native,row,result)
      return
    }
    if (!settledOrApproved(result)) {
      if (!orderId && rejected(result.state)) return persist(db,native,row,result)
      throw new CheckoutError(503,'PAYPAL_EVIDENCE_UNAVAILABLE')
    }
    try {
      const view = await completeRow(db,native,row,secret,result)
      if (!['completed','captured_order_pending','expired'].includes(view.state))
        throw new CheckoutError(503,'PAYPAL_COMPLETION_PENDING')
    } catch (error) {
      if (!(error instanceof CheckoutError) || !['CART_CHANGED','PAYMENT_SESSION_CHANGED'].includes(error.code)) throw error
      console.warn(JSON.stringify({event:'storefront_paypal_recovery_skipped',reason:error.code}))
    }
  })
}
