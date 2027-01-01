import type { MedusaContainer } from '@medusajs/framework/types'
import { Modules } from '@medusajs/framework/utils'
import { capturePaymentWorkflow } from '@medusajs/medusa/core-flows'
import type { Pool } from 'pg'
import { invoiceOrder, invoiceView, invoiceOrderSnapshot, invoiceRecord, invoiceRecordByToken, invoiceStatus } from '../../../lib/invoices'
import {
  buildD4uInvoiceOrderSnapshot,
  d4uInvoicePaymentState,
  d4uInvoiceReceiptPayment,
  findD4uInvoiceById,
  isD4uInvoiceRecord,
  recordInvoiceAudit,
  type D4uInvoiceRecord,
  type D4uInvoiceRow,
} from '../../../lib/invoice-pg'
import { invoiceReceiptPayment } from '../../../lib/invoice-receipt'
import { checkoutPaymentSettings } from '../../../lib/store-management'
import { capturedPurchases } from '../../../lib/tracking/native'
import { capturedSessions } from '../../payment-shared/payment-contact'
import { oceanPaidTimes } from '../../payment-shared/ocean-payment-time'
import { resolveWooInvoice } from '../../../lib/woo-invoice-links'
import { parseUnifiedInvoiceDisplayId, unifiedInvoiceSummarySchema, assertCardPaymentContact, type UnifiedCreate, type UnifiedResolve } from '../../../shared/contracts'
import { accountDatabase } from '../../customer-account/database'
import {
  allocationRoot,
  allocations,
  digest,
  eligibleTarget,
  lockFacts,
  lockOrders,
  refreshPaid,
} from '../../customer-account/order-payment-links'
import { resolveRootCustomer } from '../../customer-account/customer-root'
import { installmentItems } from '../../oceanpayment/installments'
import { businessEnvironment } from '../../payment-shared/environment'
import { invoiceKey, lockTarget } from '../../payment-shared/target'
import { minorUnits } from '../../payment-shared/money-amount'
import { sha256 } from '../../payment-shared/security'
import { invoiceSettledFact, postingFact } from '../payment-fact'
import { postLocally, retireCartSessions } from '../posting'
import { absent, changed, provider, type FulfillmentAdapter, type Intent, type Quote } from '../types'

function summary(view:any,sharePath:boolean) {
  return unifiedInvoiceSummarySchema.parse({
    ...view,created_at:new Date(view.created_at).toISOString(),
    items:view.items.map((item:any)=>({...item,quantity:Number(item.quantity),unit_price:Number(item.unit_price)})),
    ocean_sandbox:view.payment_config?.ocean_sandbox===true,
    payment_path:sharePath?view.payment_path:undefined,
  })
}

export class InvoiceAdapter implements FulfillmentAdapter {
  constructor(private scope:MedusaContainer,private pool:Pool) {}

  private async quoteD4uInvoice(record:D4uInvoiceRecord,preview=false,sharePath=false):Promise<Quote & {
    status:string; nativeTargetOrderId:string|null
  }> {
    const live = await findD4uInvoiceById(this.pool, record.id)
    if (!live || String(live.display_id) !== String(record.display_id)) changed()
    const cents = live.amount_cents
    if (!Number.isSafeInteger(cents) || cents <= 0) changed()
    if (!preview && live.captured_cents > 0 &&
        (live.captured_cents !== cents || live.refunded_cents > 0)) changed()
    const state = await d4uInvoicePaymentState(this.pool, live, preview)
    const status = state.status
    const paymentSettings = preview ? await checkoutPaymentSettings() : undefined
    const snapshot = await buildD4uInvoiceOrderSnapshot(this.pool, live, {
      includeProtection: preview,
      paymentSettings,
    })
    const invoice = preview ? summary(invoiceView(live, snapshot), sharePath) : undefined
    if (invoice && status === 'paid') {
      const rp = d4uInvoiceReceiptPayment(live)
      if (rp) invoice.receipt_payment = unifiedInvoiceSummarySchema.shape.receipt_payment.parse(rp)
      invoice.tracking_purchases = capturedPurchases(snapshot as any, 'invoice')
    }
    const display = String(live.display_id)
    const paymentVersion = Number(live.payment_version ?? 0)
    const legacyWoo = live.created_by === 'api:woo-bill' && /^1\d{5}$/.test(display)
    const revision = sha256(JSON.stringify([display, cents, live.currency_code, paymentVersion,
      live.contact_version ?? 0, live.target_order_id ?? null]))
    return {
      type: 'invoice',
      invoice,
      status,
      nativeTargetOrderId: live.target_order_id ?? null,
      id: live.payment_target_id,
      display,
      revision,
      cents,
      currency: live.currency_code,
      customer: live.owner_id,
      owner: live.email || null,
      resources: [invoiceKey(live.payment_target_id)],
      items: installmentItems(snapshot),
      paid: !['unpaid', 'failed'].includes(status),
      plan: {
        storage: 'd4u_invoice',
        invoiceId: live.id,
        collection: 'd4u_inv:' + live.id,
        paymentVersion,
        targetOrderId: live.target_order_id ?? null,
        exempt: live.no_ocean_limit === true,
        ...(legacyWoo ? { legacyWoo: true } : {}),
      },
    }
  }

  private async quote(record:any,preview=false,sharePath=false):Promise<Quote & {
    status:string; nativeTargetOrderId:string|null
  }> {
    if (isD4uInvoiceRecord(record)) {
      return this.quoteD4uInvoice(record, preview, sharePath)
    }
    const order=preview?await invoiceOrder(this.scope,record):await invoiceOrderSnapshot(this.scope,record,this.pool)
    const collection=order.payment_collections.find(c=>c.id===record.payment_collection_id)
    const cents=Number(minorUnits(record.amount))
    if (order.metadata?.is_invoice!==true || String(record.display_id)!==String(order.display_id) ||
        order.currency_code!==record.currency_code || minorUnits(order.total)!==BigInt(cents) ||
        !collection || minorUnits(collection.amount)!==BigInt(cents) || collection.currency_code!==order.currency_code) changed()
    // The legacy page's return flag is only a browser hint. Retain server receipts.
    const sanitized={...record,installment_return_session_id:null,klarna_return_session_id:null}
    const status=invoiceStatus(sanitized,order)
    // A partial payment is also a conflict for an intent covering the full bill.
    if (!preview && order.payment_collections.some(c=>Number(c.captured_amount)>0 &&
        (c.id!==collection.id || minorUnits(c.captured_amount)!==BigInt(cents) || Number(c.refunded_amount)>0))) changed()
    const invoice=preview?summary(invoiceView(sanitized,order),sharePath):undefined
    if (invoice && status==='paid') {
      const times=await oceanPaidTimes(this.pool,capturedSessions(order))
      invoice.receipt_payment=unifiedInvoiceSummarySchema.shape.receipt_payment.parse(
        invoiceReceiptPayment(order.payment_collections,record.amount,times))
      invoice.tracking_purchases=capturedPurchases(order,'invoice')
    }
    const paymentVersion=Number(record.payment_version??0)
    const legacyWoo=record.created_by==='api:woo-bill' && /^1\d{5}$/.test(String(record.display_id))
    const revision=sha256(JSON.stringify([String(record.display_id),cents,record.currency_code,paymentVersion,
      record.contact_version??0,record.target_order_id??null]))
    return {type:'invoice',invoice,status,nativeTargetOrderId:order.metadata.target_order_id??null,
      id:order.id,display:String(record.display_id),revision,cents,currency:record.currency_code,
      customer:order.customer_id,owner:order.email,resources:[invoiceKey(order.id)],items:installmentItems(order),
      paid:!['unpaid','failed'].includes(status),plan:{collection:collection.id,paymentVersion,
        targetOrderId:record.target_order_id??null,exempt:order.metadata.no_ocean_limit===true,
        ...(legacyWoo?{legacyWoo:true}:{})}}
  }
  async resolve({target,contact}:UnifiedResolve,create?:UnifiedCreate):Promise<Quote> {
    if (target.kind!=='invoice' && target.kind!=='legacy_invoice') absent()
    const legacy=target.kind==='legacy_invoice'
    const key=legacy?target.key:target.token
    const embeddedId=parseUnifiedInvoiceDisplayId(key)
    if (legacy && embeddedId!==null && String(embeddedId)!==target.number) absent()
    const sharePath=legacy && !key.startsWith('irt_')
    const woo=await resolveWooInvoice(this.scope,legacy && embeddedId===null?target.number:undefined,
      key,create?'payment':'unified-view')
    const payer=contact && assertCardPaymentContact({...contact,same_address:!contact.billing_address,contact_version:1},
      create?provider(create.channel):'paypal_ppcp')
    if (woo?.view) {
      const v=woo.view,cents=Number(minorUnits(v.amount)),display=String(v.display_id)
      return {type:'invoice',invoice:summary(v,sharePath),id:v.id,display,cents,currency:v.currency_code,plan:{},resources:[invoiceKey(v.id)],
        paid:v.status!=='unpaid',contact:payer,revision:sha256(JSON.stringify([display,cents,v.currency_code,0,0,null]))}
    }
    const record=woo?.record??(legacy?await invoiceRecord(target.number,target.key):await invoiceRecordByToken(target.token))
    if (record.created_by==='api:woo-bill' && process.env.WOO_INVOICE_LINKS_ENABLED!=='true' &&
        !key.startsWith('irt_')) absent()
    const q=await this.quote(record,!create,sharePath)
    if (q.invoice && !q.paid && woo?.prefill) {
      q.invoice.email ||= woo.prefill.email
      q.invoice.shipping_address ??= woo.prefill.shipping_address
      q.invoice.billing_address ??= woo.prefill.billing_address
    }
    return {...q,contact:payer}
  }
  private async check(i:Intent,stage:'before_capture'|'posting') {
    const rec = await invoiceRecord(i.target_display_ref)
    const q=await this.quote(rec)
    if (q.id!==i.target_id || q.display!==i.target_display_ref || q.plan.collection!==i.plan_json.collection ||
        q.cents!==Number(i.amount_cents) || q.currency!==i.currency_code || (q.customer??null)!==i.customer_id ||
        (q.owner??null)!==i.owner_email || q.plan.paymentVersion!==i.plan_json.paymentVersion) changed()
    // The full revision protects checkout. After debit a note edit must not
    // invalidate the frozen payer, amount or allocation. For older plans the
    // original target is also recorded on the native order at invoice creation.
    const target='targetOrderId' in i.plan_json ? i.plan_json.targetOrderId : q.nativeTargetOrderId
    if (q.revision!==i.target_revision && (stage==='before_capture' || q.plan.targetOrderId!==target)) changed()
    if (isD4uInvoiceRecord(rec)) {
      if (q.paid && !(stage==='posting' && q.status==='paid' && rec.paid_intent_id===i.id &&
          (await invoiceSettledFact(this.pool, i.id))?.source_session===i.intent_no)) changed()
      return
    }
    // A crash can occur after the local capture but before marking the intent
    // settled. Only this exact posting may recover an already-paid invoice.
    if (q.paid && !(stage==='posting' && q.status==='paid' && i.posting_session_id &&
        (await postingFact(this.pool,i.posting_session_id,i.target_id))?.source_session===i.intent_no)) changed()
  }
  retireSessions(sessions:import('../../customization/store').Row[]) {return retireCartSessions(this.scope,sessions)}
  validate(i:Intent) {
    return this.check(i,'before_capture')
  }

  private async fulfillD4uInvoice(i: Intent, record: D4uInvoiceRecord) {
    const env = businessEnvironment()
    const result = await accountDatabase(this.pool).run(work => work.transaction(async tx => {
      await lockTarget(tx, [invoiceKey(record.payment_target_id)])
      const { rows: [liveIntent] } = await tx.query<Intent>(
        `SELECT * FROM d4u_payment_intent WHERE id = $1 AND business_env = $2 FOR UPDATE`,
        [i.id, env],
      )
      if (!liveIntent || liveIntent.status !== 'captured_pending_fulfillment' ||
          liveIntent.recovery_lease_token !== i.recovery_lease_token ||
          !liveIntent.provider_payment_id) {
        changed()
      }

      const { rows: [inv] } = await tx.query<D4uInvoiceRow>(
        `SELECT * FROM public.d4u_invoice WHERE id = $1 AND business_env = $2 AND deleted_at IS NULL FOR UPDATE`,
        [record.id, env],
      )
      if (!inv || inv.payment_target_id !== liveIntent.target_id ||
          String(inv.display_id) !== liveIntent.target_display_ref ||
          BigInt(inv.amount_cents) !== BigInt(liveIntent.amount_cents) ||
          inv.currency_code !== liveIntent.currency_code ||
          Number(inv.payment_version) !== Number(liveIntent.plan_json?.paymentVersion ?? 0)) {
        changed()
      }

      const gatewayFamily = liveIntent.channel === 'paypal' ? 'paypal' : 'ocean'
      const { rows: evRows } = await tx.query(
        `SELECT id, psp_transaction_id, gateway_family, amount_minor, currency_code, allocation_status
           FROM d4u_payment_gateway_evidence
          WHERE business_env = $1 AND session_id = $2 AND psp_transaction_id = $3
            AND target_type = 'invoice' AND target_ref = $4 AND gateway_family = $5
            AND allocation_status = 'allocated' AND amount_minor = $6 AND currency_code = $7`,
        [env, liveIntent.intent_no, liveIntent.provider_payment_id, inv.payment_target_id,
          gatewayFamily, liveIntent.amount_cents, liveIntent.currency_code],
      )
      if (evRows.length !== 1) changed()

      const { rows: contactRows } = await tx.query(
        `SELECT contact_json, payment_version, collection_id
           FROM d4u_payment_contact
          WHERE business_env = $1 AND session_id = $2 AND target_type = 'invoice'
            AND target_id = $3 AND provider_id = $4`,
        [env, liveIntent.intent_no, inv.payment_target_id, liveIntent.provider_id],
      )
      if (contactRows.length !== 1) changed()
      const contact = contactRows[0].contact_json as Record<string, any>
      if (!contact?.email || !contact?.shipping_address || !contact?.billing_address) changed()

      // Idempotent crash recovery if d4u_invoice was already updated by this exact intent.
      if (inv.status === 'paid' && inv.paid_intent_id === liveIntent.id) {
        return { orderId: inv.id, display: String(inv.display_id) }
      }
      if (inv.status !== 'unpaid' || BigInt(inv.captured_cents) !== 0n || inv.paid_intent_id !== null) {
        changed()
      }

      const paidAt = liveIntent.captured_at ?? new Date()
      const paidTimeBasis = liveIntent.channel === 'paypal' ? 'payment_captured_at' : 'receipt_received_at'
      const heldAt = liveIntent.authorized_at ?? null
      const paidPaypalOrderId = liveIntent.channel === 'paypal' ? (liveIntent.provider_session_id ?? null) : null
      const paidGatewayOrderNo = liveIntent.gateway_order_no ?? null

      await tx.query(
        `UPDATE public.d4u_invoice
            SET status = 'paid',
                captured_cents = $2,
                paid_intent_id = $3,
                paid_at = $4,
                paid_time_basis = $5,
                held_at = $6,
                paid_provider_id = $7,
                paid_channel = $8,
                paid_transaction_id = $9,
                paid_paypal_order_id = $10,
                paid_gateway_order_no = $11,
                payer_email = $12,
                shipping_address_json = $13::jsonb,
                billing_address_json = $14::jsonb,
                version = version + 1,
                updated_at = now()
          WHERE id = $1 AND status = 'unpaid' AND captured_cents = 0`,
        [
          inv.id,
          String(inv.amount_cents),
          liveIntent.id,
          paidAt,
          paidTimeBasis,
          heldAt,
          liveIntent.provider_id,
          liveIntent.channel,
          liveIntent.provider_payment_id,
          paidPaypalOrderId,
          paidGatewayOrderNo,
          String(contact.email).trim().toLowerCase(),
          JSON.stringify(contact.shipping_address),
          JSON.stringify(contact.billing_address),
        ],
      )

      // Atomically project d4u_order_payment_link & refreshPaid in the same PG transaction.
      const { rows: [linkTable] } = await tx.query<{ ready: boolean }>(
        "SELECT to_regclass('public.d4u_order_payment_link') IS NOT NULL AS ready",
      )
      if (linkTable?.ready) {
        const cap = {
          family: gatewayFamily,
          tx: liveIntent.provider_payment_id,
          kind: 'invoice' as const,
          ref: inv.id,
          amount: String(inv.amount_cents),
          at: paidAt,
        }
        const factKeys = ['K:' + digest([cap.family, cap.tx]), 'invoice:' + inv.id]
        if (inv.target_order_id) factKeys.push('order:' + inv.target_order_id)
        await lockFacts(tx, factKeys)
        const ledger = await allocations(tx, cap)
        const existingCap = ledger.existing('cap')
        let targetKey = existingCap[0]?.target_key ?? 'unallocated'
        if (!existingCap.length && inv.target_order_id) {
          const { rows: [orderRow] } = await tx.query('SELECT * FROM d4u_order WHERE id = $1 FOR UPDATE', [inv.target_order_id])
          const ownerRoot = inv.owner_customer_id
            ? (await resolveRootCustomer(tx, { medusa_customer_id: inv.owner_customer_id }))?.root_customer_no
            : null
          const familyRoot = orderRow && eligibleTarget(orderRow) ? await allocationRoot(tx, orderRow) : null
          if (familyRoot && (!ownerRoot || familyRoot === ownerRoot)) {
            targetKey = 'order:' + orderRow.id
          }
        }
        const targetOrderIds = targetKey.startsWith('order:') ? [targetKey.slice(6)] : []
        const orders = targetOrderIds.length ? await lockOrders(tx, targetOrderIds) : []
        const before = new Map(orders.map(o => [o.id, ledger.balance('order:' + o.id)]))
        await ledger.capture([{ target: targetKey, cents: BigInt(inv.amount_cents) }])
        await ledger.verify()
        if (orders.length) {
          const changes = new Map<string, bigint>()
          for (const o of orders) {
            changes.set(o.id, ledger.balance('order:' + o.id) - before.get(o.id)!)
          }
          await refreshPaid(tx, orders, changes)
        }
      }

      await recordInvoiceAudit(tx, {
        invoiceId: inv.id,
        invoiceNumber: inv.display_id,
        source: 'd4u_invoice',
        operation: 'PAYMENT_CAPTURED',
        actor: 'payment_link',
        beforeValue: {
          id: inv.id,
          display_id: Number(inv.display_id),
          status: inv.status,
          captured_cents: 0,
        },
        afterValue: {
          id: inv.id,
          display_id: Number(inv.display_id),
          status: 'paid',
          captured_cents: Number(inv.amount_cents),
          paid_intent_id: liveIntent.id,
          paid_at: paidAt instanceof Date ? paidAt.toISOString() : String(paidAt),
          paid_time_basis: paidTimeBasis,
          paid_provider_id: liveIntent.provider_id,
          paid_channel: liveIntent.channel,
          paid_transaction_id: liveIntent.provider_payment_id,
          paid_paypal_order_id: paidPaypalOrderId,
          paid_gateway_order_no: paidGatewayOrderNo,
          payer_email: String(contact.email).trim().toLowerCase(),
        },
        eventKey: 'invoice-paid:' + liveIntent.id,
      })

      return { orderId: inv.id, display: String(inv.display_id) }
    }))

    // Notify SSE listeners after commit.
    await this.pool.query("SELECT pg_notify('d4u_invoice_payment', $1)", [result.orderId]).catch(() => {})
    return result
  }

  async fulfill(i:Intent) {
    const rec = await invoiceRecord(i.target_display_ref)
    await this.check(i,'posting')
    if (isD4uInvoiceRecord(rec)) {
      return this.fulfillD4uInvoice(i, rec)
    }
    const collection=i.plan_json.collection
    await postLocally(this.scope,this.pool,i,collection,async session=>{
      if (await postingFact(this.pool,session,i.target_id)) return
      const service=this.scope.resolve(Modules.PAYMENT)
      const payment=await service.authorizePaymentSession(session,{})
      if (!payment) throw new Error('Invoice authorization incomplete')
      if (!payment.captured_at) await capturePaymentWorkflow(this.scope).run({input:{payment_id:payment.id}})
      if (!await postingFact(this.pool,session,i.target_id)) throw new Error('Invoice posting incomplete')
    })
    return {orderId:i.target_id,display:i.target_display_ref}
  }
}
