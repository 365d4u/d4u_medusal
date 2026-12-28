import { HeadObjectCommand } from '@aws-sdk/client-s3'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import type { StoriesMediaPrepareRequest, StoriesMediaPrepareResponse,
  StoriesMediaCompleteRequest, StoriesMediaCompleteResponse } from '../shared/contracts/stories'
import { alreadyPublished, discardInvalid, openStorage, presignPut, publish, storageStatus, UploadError } from './r2-direct-upload'
import { probe } from './media-dimensions'

type Binding = Pick<StoriesMediaCompleteRequest,'placement'|'kind'>
const lifetime = 300

export async function storyUpload(actor:string, input:StoriesMediaPrepareRequest|StoriesMediaCompleteRequest):
  Promise<StoriesMediaPrepareResponse|StoriesMediaCompleteResponse> {
  const storage = openStorage()
  const { client,bucket,prefix,origin } = storage
  const video = input.kind === 'video'
  const contentType = video ? 'video/mp4' : 'image/webp'
  const staging = (id:string) => prefix + (video ? 'pending-video/' : 'pending-media/') + filename(id)
  const filename = (id:string) => 'story-' + id + (video ? '.mp4' : '.webp')
  const sign = (binding:Binding, data:string) => createHmac('sha256',process.env.COOKIE_SECRET!)
    .update(JSON.stringify(['stories',bucket,prefix,actor,binding.placement,binding.kind,data])).digest()
  try {
    if ('content_length' in input) {
      const id = randomUUID()
      const data = [id,input.content_length,Date.now()+lifetime*1000].join('.')
      return { method:'PUT',upload_url:await presignPut(storage,staging(id),contentType,input.content_length,lifetime),
        headers:{'content-type':contentType},expires_in_seconds:lifetime,
        upload_ticket:data+'.'+sign(input,data).toString('base64url') }
    }
    const [id,size,expires,signature,...extra] = input.upload_ticket.split('.')
    const sig = Buffer.from(signature ?? '','base64url')
    if (extra.length || sig.length !== 32 || !timingSafeEqual(sig,sign(input,[id,size,expires].join('.'))) ||
        Number(expires) <= Date.now()) throw new UploadError(400,'Invalid or expired story upload ticket')
    const key = prefix+'stories/'+filename(id)
    const pending = staging(id)
    const abortSignal = AbortSignal.timeout(30000)
    const done = await alreadyPublished(storage,key,pending,contentType,+size,abortSignal)
    const target = done ? key : pending
    const head = await client.send(new HeadObjectCommand({ Bucket:bucket,Key:target }),{abortSignal})
    if (!head.ETag || head.ContentType !== contentType || head.ContentLength !== +size) {
      if (!done) await discardInvalid(storage,pending)
      throw new UploadError(409,'Uploaded story media does not match ticket')
    }
    const dimensions = await probe(target,storage,{ tag:head.ETag,bytes:+size,contentType })
    if (!dimensions) {
      if (!done) await discardInvalid(storage,pending)
      throw new UploadError(400,'Invalid story media header or display dimensions')
    }
    if (!done) await publish(storage,key,pending,contentType,head.ETag,abortSignal)
    return { kind:input.kind,url:origin+'/'+key,...dimensions }
  } catch (error) {
    if (error instanceof UploadError) throw error
    if ([404,412].includes(storageStatus(error) ?? 0)) throw new UploadError(409,'Missing or changed story media')
    throw new UploadError(502,'Story upload could not be confirmed')
  } finally { client.destroy() }
}
