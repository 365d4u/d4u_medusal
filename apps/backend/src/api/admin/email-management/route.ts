import type {MedusaRequest,MedusaResponse} from '@medusajs/framework/http'
import {emailTemplates,listEmailLog,validateTemplates,renderMailTemplate,EMAIL_DEFAULTS} from '../../../lib/email-management'
import {bad,editContent} from '../../../lib/store-management'
import {customerPaidEmail} from '../../../lib/customer-paid-email'
export async function GET(req:MedusaRequest,res:MedusaResponse){res.setHeader('Cache-Control','private, no-store');res.json(req.query.templates==='true'?await emailTemplates():await listEmailLog(req.query))}
export async function POST(req:MedusaRequest,res:MedusaResponse){
 const body=req.body as any
 if(body.preview){if(!EMAIL_DEFAULTS[body.preview.id])throw bad('Unknown template.');validateTemplates({templates:Object.entries(EMAIL_DEFAULTS).map(([id,t]:any)=>id===body.preview.id?{...body.preview,enabled:t.enabled}:{id,...t})});const content=body.preview.id==='customer_processing_order'?customerPaidEmail({display_id:200000,email:'customer@example.invalid',currency_code:'usd',total:100,items:[{title:'Custom Piece',quantity:1,unit_price:100}],billing_address:{first_name:'Example',last_name:'Buyer',address_1:'123 Example Street',city:'New York',country_code:'us'}},'ppcp-gateway').html:'<p>Example order content · USD 100.00</p>';return res.json(renderMailTemplate(body.preview,{ORDER_ID:'200000',EMAIL:'customer@example.invalid',AMOUNT:'USD 100.00',PRICE:'$100.00',PRODUCT:'Custom Piece',PAY_URL:process.env.STOREFRONT_URL,SITE_URL:process.env.STOREFRONT_URL,NOTE:'Example invoice note'},content))}
 const templates=validateTemplates(body)
 res.json(await editContent('settings:email-templates',(req as any).auth_context.actor_id,old=>{if(Number(body.revision)!==Number(old?.revision||0))throw bad('Templates changed. Reload before saving.');return {revision:Number(old?.revision||0)+1,templates}}))
}
