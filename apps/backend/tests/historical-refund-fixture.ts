import { getOrder, insert, newId, update, type CustomizationRuntime } from '../src/modules/customization/store'
import { refundProviderFamily } from '../src/modules/customization/refund-provider'

export const disabledRefund = { httpStatus:403, code:'AUTOMATIC_PSP_REFUND_DISABLED' }

// Pre-cutover facts for projection, migration and recovery tests only.
// No production command can create or complete these reservations.
export async function historicalRefund(rt: CustomizationRuntime, amount: number, input: {
  order?: string, tranche?: string, intent?: string, key?: string, status?: 'pending'|'succeeded'|'failed',
  authorization?: Record<string,unknown>, actor?: string
}) {
  return rt.transaction(async tx => {
    const status = input.status ?? 'succeeded'
    const provider = input.tranche ? (await tx.query('SELECT provider FROM d4u_custom_payment_tranche WHERE id=$1',
      [input.tranche])).rows[0].provider : 'paypal_ppcp'
    const r = await insert(tx,'refund',{id:newId('rf'),refund_no:newId('d4u_rf'),
      custom_order_id:input.order ?? null,tranche_id:input.tranche ?? null,payment_intent_id:input.intent ?? null,
      amount_cents:amount,raw_amount_cents:JSON.stringify({value:String(amount),precision:20}),currency_code:'usd',
      provider,provider_family:refundProviderFamily(provider),idempotency_key:input.key ?? newId('key'),
      provider_refund_id:status==='succeeded' ? newId('external') : null,reason:'Adjustment',
      actor_staff_id:input.actor ?? 'finance',status,completed_at:status==='succeeded'?new Date().toISOString():null,
      metadata_json:{authorization:input.authorization}})
    if (status==='succeeded' && input.order) {
      const order=await getOrder(tx,input.order,true)
      await update(tx,'order',input.order,{refunded_total_cents:order.refunded_total_cents+amount})
    }
    return r
  })
}
