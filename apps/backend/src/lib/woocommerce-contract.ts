import { installmentProvider } from '../modules/oceanpayment/installments'
import { createHash, timingSafeEqual } from 'node:crypto'
import { invoiceSharePath } from './invoice-links'
import { centsToMajorNumber, parseMajorToCents } from './invoice-pg'

export class WooError extends Error {
  constructor(public code:string, message:string, public status=400){super(message)}
}
export const wooError=(code:string,message:string,status=400)=>new WooError(code,message,status)
export const wooStatuses=['pending','processing','on-hold','completed','cancelled','refunded','failed','checkout-draft']
const scalar=(v:any)=>typeof v==='string'||typeof v==='number'?String(v):''
const text=(v:any)=>scalar(v).replace(/<[^>]*>/g,'').replace(/\r\n?/g,'\n').trim()
export const positiveId=(v:any)=>/^\d+$/.test(String(v))&&Number.isSafeInteger(Number(v))&&Number(v)>0
export const money=(v:any)=>Number.isFinite(Number(v))?Number(v).toFixed(2):'0.00'
export const wpFlag=(v:any)=>v===true||v===1||v==='1'||v==='yes'||v==='true'
export function orderSource(meta:any={},fallback=''){
  return wpFlag(meta.is_respond_order)?'Respond':wpFlag(meta.is_crm_order)?'CRM':String(meta._wc_order_attribution_source_type??fallback)
}
export function metaObject(rows:any){return Object.fromEntries((Array.isArray(rows)?rows:[]).filter(r=>r&&typeof r.key==='string').map(r=>[r.key,r.value]))}
export function wpDate(value:any){
  if(!value)return null
  const raw=String(value),d=value instanceof Date?value:new Date(/[zZ]$|[+-]\d\d:\d\d$/.test(raw)?raw:raw.replace(' ','T')+'Z')
  return Number.isFinite(d.getTime())?d.toISOString().slice(0,19):null
}
export function localDate(value:any,zone:string){
  const utc=wpDate(value);if(!utc)return null
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(utc+'Z'))
  const p=Object.fromEntries(parts.map(v=>[v.type,v.value]));return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`
}
export function queryDate(value:any,zone:string){
  if(value===undefined)return null
  const s=scalar(value)
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})?$/.test(s)||!Number.isFinite(Date.parse(s)))throw wooError('rest_invalid_param','Invalid date parameter.')
  if(/Z|[+-]\d{2}:\d{2}$/.test(s))return new Date(s).toISOString()
  const target=Date.parse(s+'Z');let utc=target
  for(let i=0;i<3;i++)utc=target-(Date.parse(localDate(new Date(utc),zone)!+'Z')-utc)
  if(localDate(new Date(utc),zone)!==s.slice(0,19))throw wooError('rest_invalid_param','Invalid local date parameter.')
  return new Date(utc).toISOString()
}
export function listOptions(q:any,zone='UTC'){
  const integer=(key:string,fallback:number,max:number)=>{const v=q[key]??fallback;if(!/^\d+$/.test(String(v))||Number(v)<1||!Number.isSafeInteger(Number(v))||Number(v)>max)throw wooError('rest_invalid_param',`Invalid ${key}.`);return Number(v)}
  const page=integer('page',1,10000000),per_page=integer('per_page',10,100)
  const status=String(q.status??'any'),order=String(q.order??'desc'),orderby=String(q.orderby??'date')
  if(status!=='any'&&status!=='paid'&&!wooStatuses.includes(status)||!['asc','desc'].includes(order)||!['date','id','modified'].includes(orderby))throw wooError('rest_invalid_param','Invalid status, order or orderby.')
  return {page,per_page,status,order,orderby,after:queryDate(q.after,zone),before:queryDate(q.before,zone)}
}
export function statusIds(value:any){
  const rows=Array.isArray(value)?value:typeof value==='string'?value.split(','):[]
  if(!rows.length)throw wooError('invalid_order_ids','order_ids parameter is required and must not be empty.')
  if(rows.length>1000)throw wooError('rest_invalid_param','At most 1000 order IDs are accepted.')
  // Match PHP intval for numeric string prefixes; ignore non-positive values.
  return [...new Set(rows.map(v=>Math.trunc(typeof v==='number'?v:parseFloat(scalar(v)))).filter(v=>Number.isSafeInteger(v)&&v>0).map(String))]
}
export function createInput(input:any){
  const name=text(input?.name).replace(/\s+/g,' '),note=text(input?.note)
  const raw=scalar(input?.amount).trim()
  let amountCents = 0
  if (/^[0-9]+(?:\.[0-9]{1,2})?$/.test(raw)) {
    try { amountCents = parseMajorToCents(raw) } catch { amountCents = 0 }
  }
  const amount = amountCents > 0 ? centsToMajorNumber(amountCents) : 0
  const respond_id=text(input?.respond_id),crm_id=text(input?.crm_id)
  if(!name||name==='0')throw wooError('invalid_name','name is required')
  if(!Number.isFinite(amount)||amount<=0)throw wooError('invalid_amount','Use a positive amount with at most two decimal places.')
  if(Boolean(respond_id)===Boolean(crm_id))throw wooError('invalid_source_id','Exactly one of respond_id or crm_id is required')
  if(name.length>200||note.length>2000||respond_id.length>200||crm_id.length>200||amountCents>100000000)throw wooError('rest_invalid_param','Input exceeds the supported invoice limits.')
  const source=respond_id?'Respond':'CRM'
  return {name,note,amount,amount_cents:amountCents,source,metadata:{woo_compat:true,is_respond_order:respond_id?1:0,is_crm_order:crm_id?1:0,...(respond_id?{_respond:respond_id}:{_crm:crm_id}),_wc_order_attribution_source_type:'admin'}}
}
const digest=(v:string)=>createHash('sha256').update(v).digest()
export function authenticateWoo(headers:any,q:any,env:NodeJS.ProcessEnv=process.env){
  let keys:any[]=[]
  try{keys=env.WOO_COMPAT_API_KEYS?JSON.parse(env.WOO_COMPAT_API_KEYS):[]}catch{throw wooError('woocommerce_rest_authentication_error','Order API credentials are not configured.',503)}
  if(!Array.isArray(keys))throw wooError('woocommerce_rest_authentication_error','Order API credentials are not configured.',503)
  if(env.WOO_COMPAT_CONSUMER_KEY&&env.WOO_COMPAT_CONSUMER_SECRET)keys.push({consumer_key:env.WOO_COMPAT_CONSUMER_KEY,consumer_secret:env.WOO_COMPAT_CONSUMER_SECRET})
  if(!Array.isArray(keys)||!keys.length||keys.some(k=>typeof k?.consumer_key!=='string'||!k.consumer_key||typeof k?.consumer_secret!=='string'||!k.consumer_secret))throw wooError('woocommerce_rest_authentication_error','Order API credentials are not configured.',503)
  let key=scalar(q.consumer_key),secret=scalar(q.consumer_secret)
  if(headers.authorization!==undefined){
    const match=/^Basic ([A-Za-z0-9+/]+=*)$/i.exec(String(headers.authorization))
    const decoded=match?Buffer.from(match[1],'base64').toString('utf8'):'';const colon=decoded.indexOf(':')
    if(colon<1)throw wooError('woocommerce_rest_authentication_error','Invalid credentials.',401)
    key=decoded.slice(0,colon);secret=decoded.slice(colon+1)
  }
  let allowed=false
  for(const k of keys){const sameKey=timingSafeEqual(digest(key),digest(k.consumer_key)),sameSecret=timingSafeEqual(digest(secret),digest(k.consumer_secret));allowed=(sameKey&&sameSecret)||allowed}
  if(!allowed)throw wooError('woocommerce_rest_authentication_error','Invalid credentials.',401)
}

export function address(value:any={},email=''){
  const a=value||{}
  return {first_name:a.first_name||'',last_name:a.last_name||'',company:a.company||'',address_1:a.address_1||'',address_2:a.address_2||'',city:a.city||'',state:a.state||a.province||'',postcode:a.postcode||a.postal_code||'',country:String(a.country||a.country_code||'').toUpperCase(),email:a.email||email,phone:a.phone||''}
}
export function orderBase(id:number){
  return {id,parent_id:0,number:String(id),order_key:'',created_via:'',version:'',status:'pending',currency:'USD',prices_include_tax:false,date_created:null,date_created_gmt:null,date_modified:null,date_modified_gmt:null,discount_total:'0.00',discount_tax:'0.00',shipping_total:'0.00',shipping_tax:'0.00',cart_tax:'0.00',total:'0.00',total_tax:'0.00',customer_id:0,billing:address(),shipping:address(),payment_method:'',payment_method_title:'',transaction_id:'',customer_ip_address:'',customer_user_agent:'',customer_note:'',date_paid:null,date_paid_gmt:null,date_completed:null,date_completed_gmt:null,cart_hash:'',meta_data:[],line_items:[],tax_lines:[],shipping_lines:[],fee_lines:[],coupon_lines:[],refunds:[],payment_url:'',is_editable:false,needs_payment:false,needs_processing:false} as any
}
export function legacyOrder(raw:any,zone='UTC'){
  if(raw.woo_rest)return {...raw.woo_rest,id:Number(raw.id),number:String(raw.woo_rest.number||raw.id)}
  const result=orderBase(Number(raw.id)),meta=Array.isArray(raw.meta_data)?[...raw.meta_data]:[]
  const metadata={...metaObject(meta)}
  if(raw.origin&&!metadata._wc_order_attribution_source_type)meta.push({key:'_wc_order_attribution_source_type',value:raw.origin})
  Object.assign(result,{status:String(raw.status||'pending').replace(/^wc-/,''),currency:String(raw.currency||'USD').toUpperCase(),total:money(raw.total_amount),total_tax:money(raw.tax_amount),customer_id:Number(raw.legacy_customer_id||0),order_key:raw.order_key||'',transaction_id:raw.transaction_id||'',payment_method:raw.payment_method||'',payment_method_title:raw.payment_method_title||'',customer_note:raw.customer_note||'',meta_data:meta})
  for(const [out,value] of [['created',raw.date_created_gmt],['modified',raw.date_updated_gmt],['paid',raw.payment_date],['completed',raw.date_completed_gmt]]){result['date_'+out+'_gmt']=wpDate(value);result['date_'+out]=localDate(value,zone)}
  result.billing=address(raw.addresses?.find((a:any)=>a.address_type==='billing'),raw.billing_email)
  result.shipping=address(raw.addresses?.find((a:any)=>a.address_type==='shipping'))
  for(const item of raw.items||[]){
    const m=item.metadata||{},row={id:Number(item.id),name:item.name||'',total:money(m._line_total??m._fee_amount??m.cost),total_tax:money(m._line_tax),meta_data:Object.entries(m).filter(([k])=>!k.startsWith('_')).map(([key,value])=>({key,value}))}
    if(item.type==='line_item')result.line_items.push({...row,product_id:Number(m._product_id||0),variation_id:Number(m._variation_id||0),quantity:Number(m._qty||1),subtotal:money(m._line_subtotal??m._line_total)})
    if(item.type==='fee')result.fee_lines.push({...row,tax_status:'none',tax_class:''})
    if(item.type==='shipping')result.shipping_lines.push({...row,method_title:item.name,method_id:m.method_id||'',instance_id:m.instance_id||''})
  }
  // Incomplete archives are deliberately read-only: no fabricated payment link.
  return result
}
export function nativeOrder(order:any,summary:any,invoice:any,payments:any[],key:string,baseUrl:string,zone='UTC'){
  const result=orderBase(Number(order.display_id)),meta=order.metadata||{}
  const payment=payments.find(p=>p.captured_at)||payments.find(p=>!p.canceled_at)||payments[0]
  const provider=payment?.provider_id||(summary.status==='paid'?summary.installment_approved_provider:'')||'',data=payment?.data||{}
  const plan=installmentProvider(provider)
  const method=provider==='pp_paypal_paypal'?'ppcp-gateway':provider==='pp_oceanpayment_oceanpayment'?'oceancreditcardonepage':provider==='pp_oceanpayment-applepay_oceanpayment'?'oceanapplepay':plan?.woo||''
  const publicMeta=['is_respond_order','_respond','is_crm_order','_crm','_wc_order_attribution_source_type','source_type','cdNo','cd_no'].filter(k=>meta[k]!==undefined).map(key=>({key,value:meta[key]}))
  if(provider==='pp_paypal_paypal'&&data.binding?.order_id)publicMeta.push({key:'_ppcp_paypal_order_id',value:data.binding.order_id})
  Object.assign(result,{status:summary.status,currency:String(order.currency_code).toUpperCase(),total:money(order.total??summary.amount),total_tax:money(order.tax_total),discount_total:money(order.discount_total),shipping_total:money(order.shipping_total),order_key:invoice?key:'',created_via:meta.woo_compat?'rest-api':meta.is_invoice?'admin':'checkout',billing:address(order.billing_address,order.email),shipping:address(order.shipping_address),customer_note:invoice?.customer_note||meta.checkout_note||'',payment_method:method,payment_method_title:plan?.label||(method==='ppcp-gateway'?'PayPal':method==='oceanapplepay'?'Apple Pay':method?'Credit Card':''),transaction_id:data.capture_id||data.ocean_payment_id||(plan && payment?.captured_at && data.binding?.trade_id)||'',meta_data:publicMeta})
  for(const [out,value] of [['created',order.created_at],['modified',order.updated_at],['paid',summary.paid_at],['completed',summary.status==='completed'?order.updated_at:null]]){result['date_'+out+'_gmt']=wpDate(value);result['date_'+out]=localDate(value,zone)}
  const lines=(order.items||[]).map((i:any,index:number)=>({id:index+1,name:i.title||'',product_id:0,variation_id:0,quantity:Number(i.quantity),subtotal:money(Number(i.unit_price)*Number(i.quantity)),total:money(i.total??Number(i.unit_price)*Number(i.quantity)),total_tax:money(i.tax_total),sku:i.variant_sku||'',price:Number(i.unit_price),meta_data:[]}))
  if (meta.woo_mobile_staff_id && Array.isArray(meta.woo_mobile_fees)) {
    result.currency_symbol = '$'
    result.created_via = 'rest-api'
    const fees = [...meta.woo_mobile_fees]
    result.fee_lines = lines.map(({id, name, total, total_tax}) => {
      const index = fees.findIndex(fee => fee.name === name && money(fee.total) === total)
      const source = index >= 0 ? fees.splice(index, 1)[0] : undefined
      return {id: source?.id ?? id, name, total, total_tax, tax_class: '', tax_status: source?.tax_status ?? 'none', taxes: [], meta_data: []}
    })
  } else if(meta.woo_compat)result.fee_lines=lines.map(({id,name,total,total_tax})=>({id,name,total,total_tax,tax_class:'',tax_status:'none',meta_data:[]}));else result.line_items=lines
  result.refunds=payments.flatMap(p=>(p.refunds||[]).map(r=>({id:r.id,reason:r.note||'',total:(-Math.abs(Number(r.amount))).toFixed(2)})))
  result.needs_payment=['pending','failed','on-hold'].includes(result.status)
  result.needs_processing=['paid','processing'].includes(result.status)
  if(invoice)result.payment_url=baseUrl.replace(/\/+$/,'')+invoiceSharePath(invoice)
  return result
}
