import {useEffect,useMemo,useState} from 'react'
import {Outlet,useSearchParams} from 'react-router-dom'
import {Frame,label} from './management-ui'
const date=(v:any)=>v?new Date(v).toLocaleString('en-GB',{timeZone:'Asia/Shanghai'}):'—'
const money=(n:any,c:string)=>`${(c||'USD').toUpperCase()} ${Number(n||0).toFixed(2)}`
const method=(s:string)=>s?.includes('apple')?'Apple Pay':s?.includes('ocean')?'Credit card':s?.includes('paypal')||s?.includes('ppcp')?'PayPal':s||'—'
async function api(query:string){const r=await fetch('/admin/order-management?'+query,{credentials:'include',cache:'no-store'}),d=await r.json();if(!r.ok)throw Error(d.message||'Unable to load orders');return d}
function Address({title,value}:any){return <div className="card"><h2>{title}</h2>{value?<><p>{value.first_name} {value.last_name}</p>{['company','address_1','address_2','city'].map(k=><p key={k}>{value[k]}</p>)}<p>{value.province||value.state} {value.postal_code||value.postcode}</p><p>{value.country_code||value.country}</p><p>{value.phone}</p></>:<p>Not provided</p>}</div>}

const notificationChannels:Record<string,string>={
 customer_email:'Customer payment confirmation',
 email:'Internal payment confirmation',
 queue:'Payment queue',
 customer:'Invoice payment link email',
 admin_copy:'Internal invoice copy',
}

function notificationStatus(channel:string,state:string){
 if(state==='sent'&&channel==='queue')return 'Published'
 if(state==='retry')return 'Retry scheduled'
 if(state==='pending')return 'Queued'
 return label(state)
}

function historyTitle(event:any){
 if(event.source==='payment_notification'||event.source==='invoice_email'){
  const channel=event.after_value?.channel||event.before_value?.channel
  const title=notificationChannels[channel]||label(event.source)
  return `${title} · ${notificationStatus(channel,event.after_value?.state||event.operation.toLowerCase())}`
 }
 return label(event.source||event.operation||'Order note')
}

type PaymentEmail={channel:string,state:string,recipient:string|null,last_error:string|null}
function PaymentEmails({notifications,paid}:{notifications?:PaymentEmail[],paid:boolean}){
 const emails=notifications?.filter(n=>n.channel==='customer_email'||n.channel==='email')||[]
 if(!emails.length&&!paid)return null
 return <section className="card">
  <h2>Payment emails</h2>
  {emails.length?emails.map(email=><div key={email.channel}>
   <p><strong>{notificationChannels[email.channel]}</strong> · {notificationStatus(email.channel,email.state)}{email.recipient&&<> · {email.recipient}</>}</p>
   {email.last_error&&<p className="muted">{email.last_error==='MISSING_OR_INVALID_PAYER_EMAIL'?'Missing or invalid payer email':email.last_error}</p>}
  </div>):<p>No payment email records.</p>}
 </section>
}
function Detail({data,onBack}:any){const o=data.order;return <><button onClick={onBack}>← Back to orders</button><div className="toolbar"><h2>Order #{o.display_id}</h2><a className="action" href={'/admin/order-management/pdf?id='+encodeURIComponent(o.id)}>Download PDF</a>{!data.legacy&&<a className="action" href={'/app/orders/'+o.id}>Edit order / payment actions</a>}{data.invoice&&<a className="action" href={data.invoice.payment_url} target="_blank" rel="noreferrer">View payment page</a>}</div><div className="grid"><div className="card"><h2>General</h2><p>Status: {data.invoice?.status||o.status}</p><p>Created: {date(o.created_at)}</p><p>Paid: {date(data.invoice?.paid_at||data.payments?.find((p:any)=>p.captured_at)?.captured_at)}</p><p>Email: {o.email||'Not provided'}</p><p>Total: {money(o.total,o.currency_code)}</p>{o.metadata?.delivery_no&&<p>Delivery: {o.metadata.delivery_no}</p>}{data.legacy&&<p className="muted">Imported WordPress order. Financial actions use the original store.</p>}</div><Address title="Billing" value={o.billing_address}/><Address title="Shipping" value={o.shipping_address}/></div><div className="card"><h2>Items</h2><table><thead><tr><th>Item</th><th>Quantity</th><th>Unit price</th><th>Total</th></tr></thead><tbody>{o.items?.map((i:any,n:number)=><tr key={n}><td>{i.title}</td><td>{i.quantity}</td><td>{money(i.unit_price,o.currency_code)}</td><td>{money(i.unit_price*i.quantity,o.currency_code)}</td></tr>)}</tbody></table><p style={{textAlign:'right'}}>Order total: {money(o.total,o.currency_code)}</p><p style={{whiteSpace:'pre-wrap'}}>{data.invoice?.customer_note||data.note}</p></div><div className="card"><h2>Payments</h2>{data.payments?.length?data.payments.map((p:any,i:number)=><section key={i}><h3>{method(p.provider_id)}</h3><div className="grid">{Object.entries(p).filter(([k,v])=>v!==null&&!['captures','receipt'].includes(k)).map(([k,v])=><p key={k}><strong>{label(k)}:</strong> {String(v)}</p>)}</div>{p.receipt&&<details><summary>Gateway receipt</summary>{Object.entries(p.receipt).map(([k,v])=><p key={k}>{label(k)}: {typeof v==='object'?JSON.stringify(v):String(v??'')}</p>)}</details>}</section>):<p>No captured payment.</p>}{data.attempts?.length>0&&<details><summary>Payment attempts ({data.attempts.length})</summary>{data.attempts.map((p:any)=><div className="card" key={p.id}><p>{method(p.provider_id)} · {p.status} · {date(p.created_at)}</p><p>{p.id}</p>{p.receipt&&<p>{p.receipt.details}</p>}</div>)}</details>}{data.refunds?.length>0&&<details><summary>Refunds</summary>{data.refunds.map((r:any)=><p key={r.id}>{money(r.amount,o.currency_code)} · {date(r.created_at)} · {r.note}</p>)}</details>}</div>{data.invoice&&<PaymentEmails notifications={data.notifications} paid={Boolean(data.invoice.paid_at)}/>}<div className="card"><h2>Activity & change history</h2>{data.history?.events?.map((e:any)=><details key={e.id}><summary>{date(e.occurred_at)} · {e.actor_name||e.actor||'System'} · {historyTitle(e)}</summary>{e.content?<p>{e.content}</p>:<div className="grid"><div><h3>Before</h3><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(e.before_value,null,2)}</pre></div><div><h3>After</h3><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(e.after_value,null,2)}</pre></div></div>}</details>)}{data.invoice&&<a className="action" href={'/invoices/new/#invoice/'+o.display_id}>Full invoice history and notifications</a>}</div><a className="action" href={'/app/email-log'}>Email log</a></>}
export default function Orders(){
 const [params,setParams]=useSearchParams(),id=params.get('id'),[data,setData]=useState<any>({orders:[],counts:{},methods:[]}),[detail,setDetail]=useState<any>(),[selected,setSelected]=useState<string[]>([]),[error,setError]=useState('')
 const filter=useMemo(()=>Object.fromEntries(Object.entries({q:'',status:'',source:'',method:'',from:'',to:'',date_field:'created',sort:'created'}).map(([key,value])=>[key,params.get(key)||value])),[params]),offset=Math.max(0,Number(params.get('offset'))||0)
 const navigate=(patch:Record<string,string|null>)=>setParams(previous=>{const next=new URLSearchParams(previous);for(const [key,value] of Object.entries(patch))value===null?next.delete(key):next.set(key,value);return next})
 const setOffset=(value:number)=>{navigate({offset:String(value)});setSelected([])}
 useEffect(()=>{let active=true;setError('');api(id?'id='+encodeURIComponent(id):new URLSearchParams({...filter,offset:String(offset)}).toString()).then(d=>{if(active)id?setDetail(d):setData(d)}).catch(e=>active&&setError(e.message));return()=>{active=false}},[id,filter,offset])
 function change(k:string,v:string){navigate({[k]:v||null,offset:null,id:null});setSelected([])}
 return <><Frame title="Orders"><p className="error" role="status">{error}</p>{id?(detail?.order?.id===id?<Detail data={detail} onBack={()=>navigate({id:null})}/>:<p>Loading order…</p>):<><div className="toolbar">{['','pending','paid','refunded','partially_refunded','failed','draft','canceled'].map(s=><button className={filter.status===s?'primary':''} key={s} onClick={()=>change('status',s)}>{s?label(s):'All'} ({s?data.counts[s]||0:Object.values(data.counts).reduce((n:number,v:any)=>n+Number(v),0) as number})</button>)}</div><div className="toolbar"><input placeholder="Order, email, transaction, cdNo or delivery" value={filter.q} onChange={e=>change('q',e.target.value)}/><select aria-label="Source" value={filter.source} onChange={e=>change('source',e.target.value)}><option value="">All sources</option><option value="medusa">New orders</option><option value="wordpress">WooCommerce</option></select><select aria-label="Payment method" value={filter.method} onChange={e=>change('method',e.target.value)}><option value="">All payment methods</option>{data.methods.map((m:string)=><option key={m} value={m}>{method(m)} ({m})</option>)}</select><select value={filter.date_field} onChange={e=>change('date_field',e.target.value)}><option value="created">Created date</option><option value="paid">Payment date</option></select><input aria-label="From date" type="date" value={filter.from} onChange={e=>change('from',e.target.value)}/><input aria-label="To date" type="date" value={filter.to} onChange={e=>change('to',e.target.value)}/><select aria-label="Sort" value={filter.sort} onChange={e=>change('sort',e.target.value)}><option value="paid">Sort: Payment time</option><option value="created">Sort: Created</option><option value="number">Sort: Order number</option><option value="amount">Sort: Amount</option></select></div><div className="toolbar"><a className="action" href="/app/billing">Create invoice</a>{selected.length>0&&<a className="action" href={'/admin/order-management/pdf?ids='+encodeURIComponent(selected.join(','))}>Export selected PDFs ({selected.length})</a>}<span>{data.count||0} orders · Beijing time (UTC+8)</span></div><div className="scroll"><table><thead><tr>{['','Order','cdNo','Created','Status','Pay time','Payment method','Transaction ID','Delivery No','Total','Export status','Origin'].map((v,i)=><th key={i}>{v}</th>)}</tr></thead><tbody>{data.orders.map((o:any)=><tr key={o.id}><td><input type="checkbox" aria-label={'Select '+o.number} checked={selected.includes(o.id)} disabled={!selected.includes(o.id)&&selected.length>=20} onChange={e=>setSelected(e.target.checked?[...selected,o.id]:selected.filter(v=>v!==o.id))}/></td><td><button onClick={()=>navigate({id:o.id})}>#{o.number}</button><p>{o.email}</p></td><td>{o.cd_no||'—'}</td><td>{date(o.created_at)}</td><td>{label(o.status)}</td><td>{date(o.paid_at)}</td><td>{method(o.method)}</td><td>{o.transaction_id||'—'}</td><td>{o.delivery_no||'—'}</td><td>{money(o.amount,o.currency_code)}</td><td>{o.export_status||'—'}</td><td>{o.origin}</td></tr>)}</tbody></table></div><div className="toolbar"><button disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-25))}>Previous</button><span>Page {Math.floor(offset/25)+1}</span><button disabled={offset+25>=data.count} onClick={()=>setOffset(offset+25)}>Next</button></div></>}</Frame><Outlet/></>
}

