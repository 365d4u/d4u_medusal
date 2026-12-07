import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { randomUUID } from "node:crypto"
import { database, sha256 } from "../../../modules/payment-shared/security"
import { validReviewMedia } from '../../../lib/media-storage'
import {bad,reviewOptions} from '../../../lib/store-management'

export async function POST(req:MedusaRequest,res:MedusaResponse){
  const body=req.body as any,email=String(body.email||'').trim().toLowerCase(),db=database(process.env.DATABASE_URL!)
  if(email.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(email))return res.status(400).json({message:'Please enter a valid email address.'})
  if(body.type==='newsletter'){
    await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING`,['newsletter_'+randomUUID(),'newsletter:'+sha256(email),JSON.stringify({email,subscribed_at:new Date().toISOString(),source:'storefront'})])
    return res.json({success:true})
  }
  if(!['review','product_review'].includes(body.type))return res.status(400).json({message:'Unsupported form.'})
  const name=String(body.name||'').trim(),content=String(body.content||'').trim(),rating=body.type==='product_review'?null:Number(body.rating),media=body.media||[]
  if(!name||name.length>100||content.length<3||content.length>5000||body.type==='review'&&(!Number.isInteger(rating)||rating!<1||rating!>5))return res.status(400).json({message:'Please enter your name, a rating from 1 to 5, and your review (up to 5,000 characters).'})
  if(!Array.isArray(media)||media.length>(body.type==='product_review'?20:5)||media.some(m=>!validReviewMedia(m)))return res.status(400).json({message:'Invalid review media.'})
  const options=await reviewOptions(body.type==='product_review')
  // Original store-review moderation applies only to the independent store reviews.
  if(body.type==='review'&&options.blocked_words.some((word:string)=>[name,email,content,String(body.title||'')].join(' ').toLowerCase().includes(word)))return res.status(400).json({message:'Network issue, please try again later.'})
  let productId=String(body.product_id||'')
  if(body.product_id){const found=await db.query(`SELECT id,metadata FROM product WHERE deleted_at IS NULL AND status='published' AND (id=$1 OR metadata->>'legacy_id'=$1 OR metadata->'legacy'->>'id'=$1)`,[String(body.product_id)]);if(!found.rows.length)return res.status(400).json({message:'Product not found.'});productId=String(found.rows[0].metadata?.legacy?.id||found.rows[0].id)}
  const reviewKey=body.type==='product_review'?'product-reviews':'reviews'
  if(reviewKey==='product-reviews'&&!body.product_id)return res.status(400).json({message:'A product is required.'})
  // Live WordPress has both comment_moderation and comment_previously_approved off.
  const id=randomUUID(),review={id,reviewer_name:name,rating,title:'',content,review_date:new Date().toISOString(),media,helpful_count:0,status:options.require_approval?'pending':'approved',review_kind:reviewKey==='product-reviews'?'product-comments':'store-reviews',...(reviewKey==='product-reviews'?{product_id:productId,parent_id:String(body.parent_id||'')}:{})}
  const client=await db.connect()
  try{
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[reviewKey])
    if(reviewKey==='product-reviews'&&body.parent_id){const parent=(await client.query(`SELECT payload FROM d4u_content_record WHERE key='product-reviews' AND deleted_at IS NULL`)).rows[0]?.payload?.reviews?.find((r:any)=>String(r.id)===String(body.parent_id)&&String(r.product_id)===productId&&r.status==='approved');if(!parent)throw bad('Reply target is unavailable')}
    await client.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,'{"reviews":[]}',now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING`,['reviews_'+randomUUID(),reviewKey])
    await client.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now())`,['review_'+id,'review-private:'+reviewKey+':'+id,JSON.stringify({email,review_id:id})])
    await client.query(`UPDATE d4u_content_record SET payload=jsonb_set(payload,'{reviews}',jsonb_build_array($1::jsonb)||COALESCE(payload->'reviews','[]'::jsonb))||jsonb_build_object('revision',COALESCE((payload->>'revision')::int,0)+1),updated_at=now() WHERE key=$2 AND deleted_at IS NULL`,[JSON.stringify(review),reviewKey])
    await client.query('COMMIT')
  }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
  return res.json({success:true,review_id:id,requires_approval:options.require_approval})
}
