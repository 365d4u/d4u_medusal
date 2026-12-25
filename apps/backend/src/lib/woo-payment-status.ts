export function legacyPaymentStatus(o:any) {
  if(o.status==='wc-refunded')return 'refunded'
  if(o.status==='wc-cancelled')return 'canceled'
  if(['wc-processing','wc-completed','wc-paid'].includes(o.status)||o.payment_date||o.legacy_capture_id)return 'paid'
  if(o.currency!=='USD'||!(Number(o.total_amount)>0)||Number(o.total_amount)>1000000||
     (o.status==='wc-pending' && o.transaction_id)||o.legacy_payment_hold)return 'on_hold'
  return o.status==='wc-pending'||o.status==='wc-failed'?'unpaid':'on_hold'
}
