import path from 'node:path'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {escape,money} from './views.mjs'
import {invoiceDeclined,renderInvoicePayment,renderInvoiceStatus,renderInvoiceThankYou} from './pages.mjs'

export function mountInvoiceRoutes(app,{root,medusa,medusaResponse,cookie,setCookie}){
 app.use(['/api/staff','/api/invoices'],(req,res,next)=>{res.set('Cache-Control','private, no-store');next()})
 const staff=(req,route,options={})=>{
  const adminMode=req.headers['x-staff-context']==='admin'
  const feishu=!adminMode&&cookie(req,'d4u_feishu')
  if(feishu){
   if(route==='/admin/users/me')return medusa('/store/staff/session',{token:feishu})
   if(route.includes('/payment-policy'))throw Object.assign(new Error('Only administrators can change the payment limit.'),{status:403})
   return medusa(route.replace(/^\/admin\/invoices/,'/store/staff/invoices'),{...options,token:feishu})
  }
  // Embedded Admin uses its native session exclusively. An independent Invoice
  // session must never override a restricted Admin session in the same browser.
  const token=adminMode?null:cookie(req,'d4u_staff')
  if(!adminMode&&!token)throw Object.assign(new Error('Invoice staff sign-in is required.'),{status:401})
  return medusa(route,{...options,token,headers:{...options.headers,...(!token?{Cookie:req.headers.cookie||''}:{})}})
 }
 const invoiceKey=req=>String(req.params.key||req.query.key||req.body?.key||'')
 const invoiceApi=(req,suffix='',options={})=>medusa('/store/invoices/'+encodeURIComponent(req.params.number)+suffix,{...options,headers:{'x-invoice-key':invoiceKey(req)}})
 app.get('/invoices/new/',(req,res)=>{
  res.removeHeader('X-Frame-Options');res.set('Content-Security-Policy',"frame-ancestors 'self' https://*.feishu.cn https://*.feishu.net https://*.larksuite.com");res.set('Cache-Control','no-store');res.sendFile(path.join(root,'templates/invoice-builder.html'))
 })
 app.post('/api/staff/login',async(req,res)=>{
  const {token}=await medusa('/auth/user/emailpass',{method:'POST',body:{email:String(req.body.email||'').trim().toLowerCase(),password:String(req.body.password||'')}})
  await medusa('/admin/users/me',{token})
  setCookie(res,'d4u_feishu','',0)
  setCookie(res,'d4u_staff',token,8*3600,process.env.COOKIE_SECURE==='true'?'None':'Lax');res.json({success:true})
 })
 app.post('/api/staff/logout',(req,res)=>{setCookie(res,'d4u_staff','',0);setCookie(res,'d4u_feishu','',0);res.json({success:true})})
 app.get('/api/staff/session',async(req,res)=>{
  const {user}=await staff(req,'/admin/users/me')
  const independent=req.headers['x-staff-context']!=='admin'&&cookie(req,'d4u_feishu')
  const grant=independent?null:(await staff(req,'/admin/staff-access/me')).grant
  const canView=independent||grant?.enabled&&(grant.super_admin||grant.pages.includes('invoices'))
  if(!canView)return res.status(403).json({message:'Invoice access has not been assigned.'})
  res.json({user:{email:user.email,first_name:user.first_name,name:user.name,feishu:user.feishu,can_create_invoices:!!(independent||grant?.super_admin||grant?.create_invoices),can_manage_payment_limit:!!(!independent&&(grant?.super_admin||grant?.manage_payment_limit))}})
 })
 app.get('/api/staff/invoices',async(req,res)=>res.json(await staff(req,'/admin/invoices?'+new URLSearchParams({limit:'20',offset:String(Number(req.query.offset)||0),search:String(req.query.search||''),date:String(req.query.date||''),paid_only:String(req.query.paid_only||'false')}))))
 app.get('/api/staff/invoices/:number',async(req,res)=>res.json(await staff(req,'/admin/invoices/'+encodeURIComponent(req.params.number))))
 app.post('/api/staff/invoices/:number',async(req,res)=>res.json(await staff(req,'/admin/invoices/'+encodeURIComponent(req.params.number),{method:'POST',body:req.body})))
 app.get('/api/staff/invoices/:number/history',async(req,res)=>res.json(await staff(req,'/admin/invoices/'+encodeURIComponent(req.params.number)+'/history'+(req.query.before?'?before='+encodeURIComponent(String(req.query.before)):''))))
 app.post('/api/staff/invoices',async(req,res)=>res.status(201).json(await staff(req,'/admin/invoices',{method:'POST',body:req.body,headers:{'idempotency-key':String(req.body.request_id||'')}})))
 app.post('/api/staff/invoices/:number/payment-policy',async(req,res)=>res.json(await staff(req,'/admin/invoices/'+encodeURIComponent(req.params.number)+'/payment-policy',{method:'POST',body:req.body})))
 app.get('/api/invoices/:number',async(req,res)=>{res.set('Cache-Control','no-store');res.json(await invoiceApi(req))})
 app.get('/api/invoices/:number/events',async(req,res)=>{
  if(req.method!=='GET')return res.sendStatus(405)
  const controller=new AbortController()
  const cancel=()=>controller.abort()
  const handshake=setTimeout(cancel,15000)
  res.once('close',cancel)
  try{
   const upstream=await medusaResponse('/store/invoices/'+encodeURIComponent(req.params.number)+'/events',{
    headers:{'x-invoice-key':invoiceKey(req),Accept:'text/event-stream'},signal:controller.signal,
   })
   clearTimeout(handshake)
   if(!upstream.ok||!upstream.body||!upstream.headers.get('content-type')?.startsWith('text/event-stream')){
    await upstream.body?.cancel()
    return res.sendStatus(upstream.status===404?404:503)
   }
   res.set({'Content-Type':'text/event-stream','Cache-Control':'private, no-store, no-transform','X-Accel-Buffering':'no','Referrer-Policy':'no-referrer'})
   res.flushHeaders()
   await pipeline(Readable.fromWeb(upstream.body),res)
  }catch(error){
   if(!res.destroyed&&!res.headersSent)throw error
   if(!res.destroyed)res.destroy()
  }finally{
   clearTimeout(handshake)
   res.off('close',cancel)
  }
 })
 app.post('/api/invoices/:number/method',async(req,res)=>res.json(await invoiceApi(req,'/method',{method:'POST',body:req.body})))
 app.post('/api/invoices/:number/payment',async(req,res)=>res.json(await invoiceApi(req,'/payment',{method:'POST',body:{...req.body,ip_address:req.ip}})))
 app.post('/api/invoices/:number/complete',async(req,res)=>res.json(await invoiceApi(req,'/complete',{method:'POST',body:{}})))
 app.get(['/payit/:number/:key','/checkout/order-pay/:number/','/payit/:number/:key/thank-you'],async(req,res)=>{
  res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'})
  const {invoice}=await invoiceApi(req)
  const isThankYou=req.path.replace(/\/$/,'').endsWith('/thank-you')
  const returning=!isThankYou&&req.query.payment_return==='1'
  if(invoice.payment_path.startsWith('/payit/')&&invoice.status==='paid'&&(isThankYou||returning)){
   const thankYouPath=invoice.payment_path+'/thank-you'
   if(req.path===thankYouPath)return res.send(renderInvoiceThankYou(invoice))
   return res.redirect(302,thankYouPath)
  }
  const waiting=returning&&invoice.status==='unpaid'
  if(req.path!==invoice.payment_path||(returning&&!waiting)){
   return res.redirect(302,invoice.payment_path+(waiting?'?payment_return=1':''))
  }
  const key=invoiceKey(req)
  const pageData=payload=>JSON.stringify(payload).replace(/</g,'\\u003c')
  if(!['unpaid','failed'].includes(invoice.status)){
   const {display_id,status,payment_path,payment_reason}=invoice
   const data=status==='on_hold'?pageData({invoice:{display_id,status,payment_path,payment_reason},key}):undefined
   return res.send(renderInvoiceStatus(invoice,data))
  }
  const rows=invoice.items.map((i,index)=>`<tr class="invoice-line"><th colspan="2" scope="row"><table class="innerTable" style="width:100%"><tbody><tr><td style="padding:0;width:65%"><span class="${invoice.customer_note?'cusfeeNameBold':'cusfeeName'}">${i.thumbnail?`<img src="${escape(i.thumbnail)}" alt="" style="width:70px;height:70px;object-fit:cover;vertical-align:middle;margin-right:14px">`:''}${escape(i.title)}</span>${index===0&&invoice.customer_note?`<div class="cus_note" style="font-size:12px;font-weight:normal;white-space:pre-wrap;overflow-wrap:anywhere">${escape(invoice.customer_note)}</div>`:''}</td><td><span class="cusFeeQty">${i.quantity}</span></td></tr></tbody></table></th><td class="product-total"><span class="woocommerce-Price-amount amount cusFeePriceVal"><bdi>${money(i.unit_price*i.quantity,invoice.currency_code)}</bdi></span></td></tr>`).join('')
  const summary={number:invoice.display_id,rows,total:money(invoice.amount,invoice.currency_code)}
  const data=pageData({invoice,ocean_sandbox:invoice.payment_config?.ocean_sandbox!==false,applepay_enabled:invoice.payment_config?.applepay_enabled===true,key,returning:waiting,declined:invoiceDeclined})
  res.send(renderInvoicePayment({...summary,data,failed:invoice.status==='failed'}))
 })
}
