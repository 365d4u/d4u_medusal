import type { MedusaStoreRequest, MedusaResponse } from '@medusajs/framework/http'
import { randomUUID } from 'node:crypto'
import { database, sha256 } from '../../../modules/payment-shared/security'
import { allowNewsletter, feedbackActor } from '../../../lib/feedback-access'
import { validReviewMedia } from '../../../lib/media-storage'
import { bad, contentRecord, reviewOptions } from '../../../lib/store-management'

export async function POST(req: MedusaStoreRequest, res: MedusaResponse) {
  const body = (req.body ?? {}) as Record<string,unknown>
  if (body.type === 'newsletter') {
    if (!await allowNewsletter(req,res)) return
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      return res.status(400).json({ message: 'Please enter a valid email address.' })
    }
    await database(process.env.DATABASE_URL!).query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
      VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING`,
      ['newsletter_'+randomUUID(),'newsletter:'+sha256(email),
        JSON.stringify({email,subscribed_at:new Date().toISOString(),source:'storefront'})])
    return res.json({success:true})
  }

  const actorId = await feedbackActor(req,res,'feedback')
  if (!actorId) return
  const db = database(process.env.DATABASE_URL!)
  const {rows:[customer]} = await db.query(
    'SELECT email,first_name,last_name FROM customer WHERE id=$1 AND deleted_at IS NULL',[actorId])
  if (!customer) return res.status(401).json({ message: 'Please sign in again.' })
  if (body.type !== 'review' && body.type !== 'product_review') {
    return res.status(400).json({ message: 'Unsupported form.' })
  }
  const email = customer.email?.trim().toLowerCase()
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ message: 'A valid email address is required on your account.' })
  }
  const product = body.type === 'product_review'
  const supplied = typeof body.name === 'string' ? body.name.trim() : ''
  const name = supplied && supplied.length <= 100 ? supplied :
    [customer.first_name,customer.last_name].map(part=>part?.trim()).filter(Boolean).join(' ')
  const content = typeof body.content === 'string' ? body.content.trim() : ''
  // Unrated questions and replies never contribute stars to a product.
  const rating = product && (body.rating == null || body.parent_id) ? null : Number(body.rating)
  if (!name || name.length > 100 || content.length < 3 || content.length > 5000 ||
      (rating !== null && (!Number.isInteger(rating) || rating < 1 || rating > 5))) {
    return res.status(400).json({ message: 'Please check your name, rating and message (3 to 5,000 characters).' })
  }
  const media = body.media ?? []
  if (!Array.isArray(media) || media.length > (product ? 20 : 5) || media.some(m=>!validReviewMedia(m))) {
    return res.status(400).json({ message: 'Invalid review media.' })
  }
  const options = await reviewOptions(product)
  const text = [name,email,content,body.title].join(' ').toLowerCase()
  if (options.blocked_words.some((word:string)=>text.includes(word))) {
    return res.status(400).json({ message: 'Please revise your submission and try again.' })
  }
  const reviewKey = product ? 'product-reviews' : 'reviews'
  let productId = ''
  if (product) {
    if (!body.product_id) return res.status(400).json({ message: 'A product is required.' })
    const {rows:[found]} = await db.query(`SELECT id,metadata FROM product WHERE deleted_at IS NULL
      AND status='published' AND (id=$1 OR metadata->>'legacy_id'=$1 OR metadata->'legacy'->>'id'=$1)`,
      [String(body.product_id)])
    if (!found) return res.status(400).json({ message: 'Product not found.' })
    productId = String(found.metadata?.legacy?.id || found.id)
  }
  const id = randomUUID()
  const review = {
    id, reviewer_name:name, rating, title:'', content, review_date:new Date().toISOString(),
    media:media.map(({type,url})=>({type,url})), helpful_count:0,
    status:options.require_approval ? 'pending' : 'approved',
    review_kind:product ? 'product-comments' : 'store-reviews',
    ...(product ? { product_id:productId, parent_id:String(body.parent_id || '') } : {}),
  }
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[reviewKey])
    if (product && body.parent_id) {
      const data = await contentRecord(reviewKey,client)
      const available = data?.reviews?.some((r:any)=>String(r.id)===String(body.parent_id) &&
        String(r.product_id)===productId && r.status==='approved')
      if (!available) throw bad('Reply target is unavailable')
    }
    await client.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
      VALUES($1,$2,'{"reviews":[]}',now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING`,
      ['reviews_'+randomUUID(),reviewKey])
    await client.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
      VALUES($1,$2,$3,now(),now())`,['review_'+id,'review-private:'+reviewKey+':'+id,
      JSON.stringify({email,customer_id:actorId,review_id:id})])
    await client.query(`UPDATE d4u_content_record SET
      payload=jsonb_set(payload,'{reviews}',jsonb_build_array($1::jsonb)||COALESCE(payload->'reviews','[]'::jsonb))
        ||jsonb_build_object('revision',COALESCE((payload->>'revision')::int,0)+1),
      updated_at=now() WHERE key=$2 AND deleted_at IS NULL`,[JSON.stringify(review),reviewKey])
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
  return res.json({ success:true, review_id:id, status:review.status, requires_approval:options.require_approval })
}
