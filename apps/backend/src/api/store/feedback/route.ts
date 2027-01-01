import type { MedusaStoreRequest, MedusaResponse } from '@medusajs/framework/http'
import { randomUUID } from 'node:crypto'
import { database, sha256 } from '../../../modules/payment-shared/security'
import { allowGuestReview, allowNewsletter, feedbackActor } from '../../../lib/feedback-access'
import { accountEmail, AccountInputError } from '../../../shared/contracts/account'
import { validReviewMedia } from '../../../lib/media-storage'
import { scheduleReviewVideos } from '../../../lib/review-media/queue'
import { bad, contentRecord, reviewOptions } from '../../../lib/store-management'

function guestReviewEmail(value: unknown) {
  if (typeof value !== 'string' || /\p{Cc}/u.test(value)) return
  try {
    const email = accountEmail(value.trim())
    const [local,domain] = email.split('@')
    if (local.length > 64 || domain.split('.').some(label=>label.length > 63) ||
        !/\.(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(domain)) return
    return email
  } catch (error) {
    if (!(error instanceof AccountInputError)) throw error
  }
}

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

  const guest = body.type === 'review' && !req.auth_context
  let actorId: string | null = null
  let email: string
  let name = typeof body.name === 'string' ? body.name.trim() : ''
  if (guest) {
    if (body.company !== undefined && (typeof body.company !== 'string' || body.company.length > 200)) {
      return res.status(400).json({ message: 'Please check your details and try again.' })
    }
    if (body.company) {
      return res.json({ success:true, review_id:null, status:'pending', requires_approval:true })
    }
    const normalized = guestReviewEmail(body.email)
    if (!normalized) return res.status(400).json({ message: 'Please enter a valid email address.' })
    email = normalized
    if (typeof body.name !== 'string' || /[<>\p{Cc}\p{Cs}]/u.test(body.name) || typeof body.rating !== 'number') {
      return res.status(400).json({ message: 'Please enter your name and select a rating from 1 to 5.' })
    }
  } else {
    const id = await feedbackActor(req,res,'feedback')
    if (!id) return
    actorId = id
    const {rows:[customer]} = await database(process.env.DATABASE_URL!).query(
      'SELECT email,first_name,last_name FROM customer WHERE id=$1 AND deleted_at IS NULL',[actorId])
    if (!customer) return res.status(401).json({ message: 'Please sign in again.' })
    if (body.type !== 'review' && body.type !== 'product_review') {
      return res.status(400).json({ message: 'Unsupported form.' })
    }
    email = customer.email?.trim().toLowerCase()
    if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ message: 'A valid email address is required on your account.' })
    }
    if (!name || name.length > 100) {
      name = [customer.first_name,customer.last_name].map(part=>part?.trim()).filter(Boolean).join(' ')
    }
  }
  const product = body.type === 'product_review'
  const content = typeof body.content === 'string' ? body.content.trim() : ''
  // Unrated questions and replies never contribute stars to a product.
  const rating = product && (body.rating == null || body.parent_id) ? null : Number(body.rating)
  if (!name || name.length > 100 || content.length < 3 || content.length > 5000 || (guest && /[\u0000\p{Cs}]/u.test(content)) ||
      (rating !== null && (!Number.isInteger(rating) || rating < 1 || rating > 5))) {
    return res.status(400).json({ message: 'Please check your name, rating and message (3 to 5,000 characters).' })
  }
  const media = body.media ?? []
  if ((guest && body.media === null) || !Array.isArray(media) || media.length > (product ? 20 : 5) ||
      media.some(m=>!validReviewMedia(m))) {
    return res.status(400).json({ message: 'Invalid review media.' })
  }
  if (guest && !await allowGuestReview(req,res,email)) return
  const options = await reviewOptions(product)
  const requiresApproval = guest || options.require_approval
  const text = [name,email,content,typeof body.title === 'string' ? body.title : ''].join(' ').toLowerCase()
  if (options.blocked_words.some((word:string)=>text.includes(word))) {
    return res.status(400).json({ message: 'Please revise your submission and try again.' })
  }
  const reviewKey = product ? 'product-reviews' : 'reviews'
  const db = database(process.env.DATABASE_URL!)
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
    status:requiresApproval ? 'pending' : 'approved',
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
      JSON.stringify({email,customer_id:actorId,review_id:id,...(guest ? {submission_mode:'guest'} : {})})])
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
  if (!product) scheduleReviewVideos(db, review.media)
  return res.json({ success:true, review_id:id, status:review.status, requires_approval:requiresApproval })
}
