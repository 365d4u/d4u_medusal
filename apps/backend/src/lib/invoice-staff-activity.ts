import {randomUUID} from 'node:crypto'
import {database} from '../modules/payment-shared/security'

// Native Admin status actions do not all persist a changed_by field. Record the
// authenticated request separately; never guess an actor for unrelated DB events.
export function staffInvoiceTarget(method:string,url:string){
 if(!['POST','PUT','PATCH','DELETE'].includes(method))return null
 const match=url.split('?')[0].match(/^\/admin\/(orders|payments|payment-collections)\/([A-Za-z0-9_-]+)(?:\/([A-Za-z0-9_/-]+))?\/?$/)
 return match?{resource:match[1],id:match[2],action:match[3]||'update'}:null
}
export async function recordStaffInvoiceAction(req:any,res:any,next:any){
 const target=staffInvoiceTarget(req.method,req.originalUrl),actor=req.auth_context?.actor_id
 if(!target||req.auth_context?.actor_type!=='user'||!actor)return next()
 const db=database(process.env.DATABASE_URL!)
 const {rows}=await db.query(`SELECT r.payload FROM d4u_content_record r WHERE r.key LIKE 'invoice:%' AND r.deleted_at IS NULL AND
  (($1='orders' AND r.payload->>'order_id'=$2) OR ($1='payment-collections' AND r.payload->>'payment_collection_id'=$2) OR
   ($1='payments' AND r.payload->>'payment_collection_id'=(SELECT payment_collection_id FROM payment WHERE id=$2))) LIMIT 1`,[target.resource,target.id])
 if(!rows.length)return next()
 const record=rows[0].payload
 const state=async()=>{
  const {rows}=await db.query(`SELECT o.status AS order_status,p.status AS payment_status_internal,p.captured_amount,p.refunded_amount FROM "order" o JOIN payment_collection p ON p.id=$2 WHERE o.id=$1`,[record.order_id,record.payment_collection_id])
  return rows[0]||{}
 }
 const before=await state(),requestId=randomUUID()
 // Capture the trusted login name at request time. The database name resolver
 // handles email sessions and legacy Feishu sessions without name claims.
 const name=req.auth_context.auth_provider==='feishu'?req.auth_context.user_metadata?.feishu?.name:null
 const original=res.json.bind(res);let logged=false
 res.json=(body:any)=>{
  if(logged||res.statusCode<200||res.statusCode>=300)return original(body)
  logged=true
  const save=async()=>{
   const after=await state()
   await db.query(`INSERT INTO d4u_invoice_audit(invoice_number,source,operation,actor,actor_name_snapshot,before_value,after_value) VALUES($1,'staff_activity','SUCCEEDED',$2,$3,$4,$5)`,[
    String(record.display_id),actor,typeof name==='string'?name:null,JSON.stringify(before),JSON.stringify({...after,action:target.action,resource:target.resource,request_id:requestId})])
  }
  // Persist before sending the success response. An audit failure must not
  // repeat an already completed capture/refund or change its response.
  save().then(()=>original(body),()=>{req.scope.resolve('logger').error('Staff invoice activity could not be saved; request '+requestId);original(body)})
  return res
 }
 next()
}
