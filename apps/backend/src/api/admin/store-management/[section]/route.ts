import {hasFinanceAccess} from '../../../../lib/staff-access'
import {startSync,syncStatus} from '../../../../lib/daily-sync/service'
import type {MedusaRequest,MedusaResponse} from '@medusajs/framework/http'
import {MedusaError,Modules} from '@medusajs/framework/utils'
import {randomUUID} from 'node:crypto'
import {paymentConnections,redactConnections,savePaymentConnections} from '../../../../lib/payment-connections'
import {isSemiFullPaymentOnly} from '../../../../lib/catalog-pricing'
import {normalizeHomepage} from '../../../../lib/homepage-banners'
import {readHomepageSettings} from '../../../../lib/homepage-settings'
import {ContactChannelsError,readAdminContactChannels,saveContactChannels,saveHomepageSettings,websiteVersion} from '../../../../lib/contact-channels'
import {bad,contentRecord,editContent,managementDb,paymentMethodAvailability,paymentSettings,resolveReviewProductContext,validatePaymentSettings,validateReview,validateCommentThreads,reviewImport,reviewOptions,validateReviewOptions,validateWebsiteContent,WEBSITE_CONTENT} from '../../../../lib/store-management'
import {probeMediaDimensions} from '../../../../lib/media-dimensions'
import {scheduleReviewVideos} from '../../../../lib/review-media/queue'
import {productMediaPatch} from '../../../../lib/product-media-dimensions'
import {adminProductVideo,assertDistinctProductVideos} from '../../../../lib/admin-product-video'
const actor=(req:any)=>req.auth_context.actor_id
async function settingsResponse(res:MedusaResponse,work:()=>Promise<unknown>){
 res.setHeader('Cache-Control','no-store')
 try{
  return res.json(await work())
 }catch(error){
  if(error instanceof ContactChannelsError)
   return res.status(error.status).json({code:error.code,message:error.message,revision:error.revision})
  throw error
 }
}
const baselineVideo=(value:unknown)=>typeof value==='string'?value.trim():''
function canSync(req:MedusaRequest) {
 const grant=(req as any).staff_grant
 return grant?.enabled && (grant.super_admin || grant.pages.includes('store-settings-edit'))
}
export async function GET(req:MedusaRequest,res:MedusaResponse){
 const section=req.params.section
 if(section==='daily-sync'){
  if(!canSync(req))return res.status(403).json({code:'FORBIDDEN'})
  return settingsResponse(res,syncStatus)
 }
 if(section==='contact-channels')return settingsResponse(res,readAdminContactChannels)
 res.setHeader('Cache-Control','private, no-store')
 if(section==='payments'){
  const [settings,connections]=await Promise.all([paymentSettings(),paymentConnections()])
  return res.json({settings,environment:process.env.BUSINESS_ENVIRONMENT,availability:paymentMethodAvailability(connections)})
 }
 if(section==='payment-connections')return res.json({connections:redactConnections(await paymentConnections()),can_edit:await hasFinanceAccess(req),webhooks:{paypal:(process.env.PUBLIC_BACKEND_URL||'').replace(/\/$/,'')+'/hooks/payment/paypal_paypal',ocean:(process.env.PUBLIC_BACKEND_URL||'').replace(/\/$/,'')+'/webhooks/oceanpayment'},storefront_url:process.env.STOREFRONT_URL||''})
 if(section==='website'){
  const records=await Promise.all(WEBSITE_CONTENT.map(async key=>{
   const stored=await contentRecord(key)
   const value=key==='homepage_settings'?normalizeHomepage(readHomepageSettings(stored)):stored||{}
   const version=websiteVersion(stored)
   return {key,value,version,...(key==='homepage_settings'?{revision:version,server_now:new Date().toISOString()}:{})}
  }))
  return res.json({records})
 }
 if(['reviews','product-reviews'].includes(section)){
  if(req.query.settings==='true')return res.json({settings:await reviewOptions(section==='product-reviews')})
  const data=await contentRecord(section)||{reviews:[]},status=String(req.query.status||''),q=String(req.query.q||'').toLowerCase(),product=String(req.query.product_id||'')
  let reviews=data.reviews.filter((r:any)=>(!status||(r.status||'approved')===status)&&(!q||[r.id,r.reviewer_name,r.content,r.title].join(' ').toLowerCase().includes(q))&&(!product||String(r.product_id)===product))
  reviews.sort((a:any,b:any)=>String(b.review_date).localeCompare(String(a.review_date)))
  const limit=Math.min(100,Math.max(1,Number(req.query.limit)||25)),offset=Math.max(0,Number(req.query.offset)||0),count=reviews.length
  const page=req.query.export==='true'?reviews:reviews.slice(offset,offset+limit)
  const [privateRows, productContext] = await Promise.all([
   managementDb().query(`SELECT payload FROM d4u_content_record WHERE key=ANY($1::text[]) AND deleted_at IS NULL`,[page.map((r:any)=>'review-private:'+section+':'+r.id)]),
   resolveReviewProductContext(page.map((r:any)=>r.product_id)),
  ])
  const emails=new Map(privateRows.rows.map(r=>[String(r.payload.review_id),r.payload.email]))
  const kind=section==='product-reviews'?'product-comments':'store-reviews'
  return res.json({kind,reviews:page.map((r:any)=>{
   const productInfo=r.product_id?productContext.get(String(r.product_id).trim()):undefined
   return {...r,review_kind:kind,status:r.status||'approved',email:emails.get(String(r.id))||'',...(productInfo||{})}
  }),count,revision:data.revision||0,limit,offset})
 }
 if(section==='product-attributes'){
  const productId=String(req.query.id ?? '')
  let p: any
  if(req.scope?.resolve){
   p=await req.scope.resolve(Modules.PRODUCT).retrieveProduct(productId,{select:['id','title','metadata']})
  }else{
   const {rows:[row]}=await managementDb().query('SELECT id,title,metadata FROM product WHERE id=$1 AND deleted_at IS NULL',[productId])
   if(!row)throw new MedusaError(MedusaError.Types.NOT_FOUND,'Product not found.')
   p=row
  }
  const legacy:any=p.metadata?.legacy||{}
  const fullPaymentOnly=isSemiFullPaymentOnly(legacy)
  return res.json({product:p,attributes:{...legacy,catalog_cover_video:p.metadata?.catalog_cover_video ?? null,
   cover_video_width:p.metadata?.catalog_cover_video_width ?? null,cover_video_height:p.metadata?.catalog_cover_video_height ?? null,
   full_payment_only:fullPaymentOnly,semi_full_payment_only:fullPaymentOnly}})
 }
 return res.status(404).json({message:'Page not found'})
}
export async function POST(req:MedusaRequest,res:MedusaResponse){
 const section=req.params.section,body=req.body as any
 if(section==='daily-sync'){
  res.setHeader('Cache-Control','private, no-store')
  if(!canSync(req) || !actor(req))return res.status(403).json({code:'FORBIDDEN'})
  if(body?.mode!=='manual' && body?.mode!=='retry')return res.status(400).json({code:'INVALID_MODE'})
  const state=await startSync(body.mode,actor(req))
  return res.status(state==='started'?202:state==='busy'?409:503).json({state})
 }
 if(section==='contact-channels')return settingsResponse(res,()=>saveContactChannels(body,actor(req)))
 if(['payments','payment-policy','payment-connections'].includes(section) && !await hasFinanceAccess(req))
   return res.status(403).json({code:'FORBIDDEN'})
 if(section==='payment-connections'){
  res.setHeader('Cache-Control','private, no-store')
  return res.json({connections:await savePaymentConnections(body,actor(req))})
 }
 if(section==='payments'||section==='payment-policy'){
  const settings=validatePaymentSettings(body)
  const [saved,connections]=await Promise.all([
   editContent('settings:payments',actor(req),old=>{if(Number(body.revision)!==Number(old?.revision||0))throw bad('Settings changed. Refresh before saving.');return {...settings,revision:Number(old?.revision||0)+1}}),
   paymentConnections(),
  ])
  return res.json({settings:saved,availability:paymentMethodAvailability(connections)})
 }
 if(section==='website'){
  if(!WEBSITE_CONTENT.includes(body.key))throw bad('Unsupported website section.')
  if(body.key==='homepage_settings')return settingsResponse(res,async()=>{
   const value=await saveHomepageSettings(body.value,body.revision,actor(req))
   return {value,revision:websiteVersion(value),server_now:new Date().toISOString()}
  })
  const value=validateWebsiteContent(body.value)
  const result=await editContent(body.key,actor(req),old=>{
   if(body.revision!==websiteVersion(old))throw bad('This section changed. Reload it first.')
   return value
  })
  return res.json({value:result})
 }
 if(['reviews','product-reviews'].includes(section)){
  const grant=(req as any).staff_grant
  if(!grant?.super_admin && (!grant?.enabled || !grant.pages.includes(section)))
   return res.status(403).json({code:'FORBIDDEN'})
  if(body.action==='settings'){
   const settings=validateReviewOptions(body.settings)
   return res.json({settings:await editContent('settings:'+section,actor(req),old=>{if(Number(body.settings.revision)!==Number(old?.revision||0))throw bad('Settings changed. Reload first.');return {...settings,revision:Number(old?.revision||0)+1}})})
  }
  const input=body.action==='import'?reviewImport(body,section==='product-reviews'):[body.review]
  if(input.some((r:any)=>!r||typeof r!=='object'))throw bad('Invalid review.')
  if(section==='product-reviews'&&input.some((r:any)=>!r?.product_id))throw bad('Product reviews require a product ID.');
  const prior=await contentRecord(section)
  const priorById=new Map<string,any>((Array.isArray(prior?.reviews)?prior.reviews:[]).map((r:any)=>[String(r.id),r]))
  const validated=input.map((r:any)=>{
   const id=String(r.id||randomUUID()), previous=priorById.get(id)?.media
   const validated=validateReview(r,section==='product-reviews',Array.isArray(previous)?previous:[])
   if(section==='reviews' && r.store_reply!==undefined){
    if(typeof r.store_reply!=='string' || r.store_reply.length>5000)throw bad('Invalid store reply.')
    return {...validated,id,store_reply:r.store_reply.trim()}
   }
   return {...validated,id}
  })
  const emails=input.map((r:any)=>r.email===undefined?undefined:String(r.email).trim().toLowerCase())
  if(emails.some((email:any)=>email!==undefined&&email!==''&&(email.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(email))))throw bad('Invalid reviewer email.')
  if(section==='product-reviews'){
   const ids=[...new Set(validated.map(r=>r.product_id))],rows=await managementDb().query(`SELECT id,metadata FROM product WHERE deleted_at IS NULL AND (id=ANY($1::text[]) OR metadata->>'legacy_id'=ANY($1::text[]) OR metadata->'legacy'->>'id'=ANY($1::text[]))`,[ids])
   const mapping=new Map<string,string>();for(const p of rows.rows)for(const id of [p.id,p.metadata?.legacy_id,p.metadata?.legacy?.id].filter(Boolean))mapping.set(String(id),String(p.metadata?.legacy?.id||p.id))
   for(const r of validated){const canonical=mapping.get(r.product_id);if(canonical)r.product_id=canonical;else if(!prior?.reviews?.some((p:any)=>p.id===r.id&&p.product_id===r.product_id))throw bad('Product not found. Choose an existing product.')}
  }
  if(new Set(validated.map(r=>r.id)).size!==validated.length)throw bad('Duplicate review IDs in import.')
  const result=await editContent(section,actor(req),async(old,client)=>{
   if(Number(body.revision)!==Number(old?.revision||0))throw bad('Reviews changed. Refresh before saving.')
   const reviews=[...(old?.reviews||[])]
   for(const r of validated){const i=reviews.findIndex(x=>String(x.id)===r.id);if(i<0)reviews.unshift(r);else reviews[i]={...reviews[i],...r}}
   if(section==='product-reviews')validateCommentThreads(reviews)
   // Moderation must not overwrite a submitted identity, including guests with a null customer_id.
   for(let i=0;i<validated.length;i++)if(emails[i]!==undefined)await client.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO UPDATE SET payload=EXCLUDED.payload,updated_at=now()
     WHERE d4u_content_record.payload->>'customer_id' IS NULL
       AND d4u_content_record.payload->>'submission_mode' IS DISTINCT FROM 'guest'`,['review_private_'+randomUUID(),'review-private:'+section+':'+validated[i].id,JSON.stringify({review_id:validated[i].id,email:emails[i]})])
   return {...old,reviews,revision:Number(old?.revision||0)+1,total:reviews.length}
  })
  if(section==='reviews')scheduleReviewVideos(managementDb(),validated.flatMap(r=>r.media))
  return res.json({success:true,revision:result.revision})
 }
 if(section==='product-attributes'){
  const input=body.attributes||{},patch:any={}
  for(const key of ['specifications','short_description','personal_summary','checkout_summary','cd_no']){if(typeof input[key]!=='string'||input[key].length>20000)throw bad('Invalid '+key);patch[key]=input[key]}
  for(const key of ['is_semi','is_ready_to_ship','semi_deposit','show_on_checkout']){if(typeof input[key]!=='boolean')throw bad('Invalid '+key);patch[key]=input[key]}
  const fullPaymentOnly=typeof input.full_payment_only==='boolean'?input.full_payment_only:typeof input.semi_full_payment_only==='boolean'?input.semi_full_payment_only:null
  if(fullPaymentOnly===null)throw bad('Invalid full_payment_only')
  patch.full_payment_only=fullPaymentOnly
  patch.semi_full_payment_only=fullPaymentOnly
  if(!Number.isFinite(Number(input.sort)))throw bad('Invalid sort order.');patch.sort=Number(input.sort)
  // Older consoles omit this field. Keep any existing Fresh Drops priority on their saves.
  if(input.fresh_drops_weight!==undefined){
   if(!Number.isSafeInteger(input.fresh_drops_weight)||input.fresh_drops_weight<0)throw bad('Fresh Drops weight must be a non-negative integer.')
   patch.fresh_drops_weight=input.fresh_drops_weight
  }
  if(input.expected_catalog_cover_video!==undefined&&input.expected_catalog_cover_video!==null&&typeof input.expected_catalog_cover_video!=='string')throw bad('Invalid expected_catalog_cover_video')
  if(input.expected_video!==undefined&&input.expected_video!==null&&typeof input.expected_video!=='string')throw bad('Invalid expected_video')
  const cover=input.catalog_cover_video===undefined ? undefined : adminProductVideo(input.catalog_cover_video)
  // Probe before the row lock. Re-evaluate URL identity against the locked row.
  let baseline
  if(cover || input.video){
   const client=await managementDb().connect()
   try{baseline=(await client.query('SELECT metadata FROM product WHERE id=$1 AND deleted_at IS NULL',[body.id])).rows[0]}
   finally{client.release()}
  }
  const slots={catalog_cover_video:cover,video:input.video,cover_video_width:input.cover_video_width,
   cover_video_height:input.cover_video_height,catalog_cover_video_width:input.catalog_cover_video_width,
   catalog_cover_video_height:input.catalog_cover_video_height,video_width:input.video_width,video_height:input.video_height,
   detail_video_width:input.detail_video_width,detail_video_height:input.detail_video_height}
  const probes=new Map<string,ReturnType<typeof probeMediaDimensions>>()
  await productMediaPatch(slots,baseline,url=>{
   const result=probeMediaDimensions(url)
   probes.set(url,result)
   return result
  })
  try{
   await editContent('product-attribute-history:'+body.id,actor(req),async(history,client)=>{
    const {rows}=await client.query('SELECT metadata FROM product WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[body.id])
    if(!rows.length)throw new MedusaError(MedusaError.Types.NOT_FOUND,'Product not found.')
    // Editing a cover must not force a re-upload of an unchanged imported detail video.
    const current=rows[0].metadata
    if(input.expected_catalog_cover_video!==undefined&&baselineVideo(input.expected_catalog_cover_video)!==baselineVideo(current?.catalog_cover_video)){
     throw new MedusaError(MedusaError.Types.CONFLICT,'Home & catalog cover video was updated by another session. Refresh to load the latest version before saving.','PRODUCT_VIDEO_CONFLICT')
    }
    if(input.expected_video!==undefined&&baselineVideo(input.expected_video)!==baselineVideo(current?.legacy?.video)){
     throw new MedusaError(MedusaError.Types.CONFLICT,'Product detail showcase video was updated by another session. Refresh to load the latest version before saving.','PRODUCT_VIDEO_CONFLICT')
    }
    const nextPatch:Record<string,unknown>={...patch}
    if(input.video!==undefined){
     const retained=typeof input.video==='string'&&input.video===current?.legacy?.video&&/^https?:\/\//.test(input.video)
     nextPatch.video=retained ? input.video : adminProductVideo(input.video) ?? ''
    }
    const effectiveCover=cover===undefined ? current?.catalog_cover_video ?? null : cover
    const effectiveDetail=input.video===undefined ? (current?.legacy?.video || current?.video || '') : nextPatch.video
    assertDistinctProductVideos(effectiveCover,effectiveDetail)
    const dimensions=await productMediaPatch(slots,{metadata:current},async url=>probes.get(url) ?? null)
    Object.assign(nextPatch,dimensions.legacy)
    // Omitted covers survive older clients and partial saves. Only an explicit clear removes the top-level key.
    await client.query(`UPDATE product SET metadata=jsonb_set(
      CASE WHEN jsonb_typeof(metadata) = 'object' THEN metadata ELSE '{}'::jsonb END, '{legacy}',
      CASE WHEN jsonb_typeof(metadata->'legacy') = 'object' THEN metadata->'legacy' ELSE '{}'::jsonb END || $2::jsonb)
      - $3::text[] || $4::jsonb,
      updated_at=now() WHERE id=$1`,
     [body.id,JSON.stringify(nextPatch),cover===null ? ['catalog_cover_video'] : [],JSON.stringify({...dimensions.root,...(cover ? {catalog_cover_video:cover} : {})})])
    return {revision:(history?.revision||0)+1,attributes:{...nextPatch,video:effectiveDetail,
     catalog_cover_video:effectiveCover}}
   })
  }catch(error){
   if(error instanceof MedusaError && error.type===MedusaError.Types.CONFLICT && typeof res.status==='function'){
    return res.status(409).json({code:error.code||'PRODUCT_VIDEO_CONFLICT',message:error.message})
   }
   throw error
  }
  let product: any
  if(req.scope?.resolve){
   product=await req.scope.resolve(Modules.PRODUCT).retrieveProduct(body.id,{relations:['options','options.values','tags']})
  }else{
   const db=managementDb()
   const {rows:[base]}=await db.query('SELECT * FROM product WHERE id=$1 AND deleted_at IS NULL',[body.id])
   if(!base)throw new MedusaError(MedusaError.Types.NOT_FOUND,'Product not found.')
   const {rows:[tables]}=await db.query<{has_opt:boolean;has_tags:boolean}>(
    `SELECT (to_regclass('public.product_product_option') IS NOT NULL
      AND to_regclass('public.product_option') IS NOT NULL
      AND to_regclass('public.product_option_value') IS NOT NULL
      AND to_regclass('public.product_product_option_value') IS NOT NULL) AS has_opt,
      (to_regclass('public.product_tags') IS NOT NULL
      AND to_regclass('public.product_tag') IS NOT NULL) AS has_tags`
   )
   const [optRes, tagRes] = await Promise.all([
    tables?.has_opt
     ? db.query(
      `SELECT to_jsonb(o) || jsonb_build_object('values', COALESCE(ARRAY(
         SELECT to_jsonb(val)
           FROM product_product_option_value link
           JOIN product_option_value val ON val.id=link.product_option_value_id AND val.deleted_at IS NULL
          WHERE link.product_product_option_id=po.id AND link.deleted_at IS NULL AND val.option_id=o.id
          ORDER BY val.id
       ), ARRAY[]::jsonb[])) AS option
         FROM product_product_option po
         JOIN product_option o ON o.id=po.product_option_id AND o.deleted_at IS NULL
        WHERE po.product_id=$1 AND po.deleted_at IS NULL
        ORDER BY po.created_at, po.id`,
      [body.id],
     )
     : Promise.resolve({ rows: [] as any[] }),
    tables?.has_tags
     ? db.query(
      `SELECT to_jsonb(t) AS tag
         FROM product_tags pt
         JOIN product_tag t ON t.id=pt.product_tag_id AND t.deleted_at IS NULL
        WHERE pt.product_id=$1
        ORDER BY t.id`,
      [body.id],
     )
     : Promise.resolve({ rows: [] as any[] }),
   ])
   product={...base,options:optRes.rows.map(r=>r.option),tags:tagRes.rows.map(r=>r.tag)}
  }
  return res.json({product})
 }
 return res.status(404).json({message:'Page not found'})
}
