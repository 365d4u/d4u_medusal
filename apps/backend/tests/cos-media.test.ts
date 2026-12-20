import {test} from 'node:test'
import assert from 'node:assert/strict'
import {cosFileOptions,reviewMediaType} from '../src/lib/cos-media'
import {validReviewMedia} from '../src/lib/media-storage'
import {POST} from '../src/api/store/review-media/route'
import CosFileProvider from '../src/modules/cos-file/service'
const env={MEDUSA_MEDIA_PROVIDER:'cos',COS_SECRET_ID:'fixture-id',COS_SECRET_KEY:'fixture-secret',COS_BUCKET:'fixture-123456',COS_REGION:'na-siliconvalley',COS_PUBLIC_URL:'https://media.example.com',COS_PREFIX:'c365/medusa/test/'}
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/YxQAAAAASUVORK5CYII=','base64')
test('COS is required and uses virtual-hosted HTTPS with an isolated key prefix',()=>{
 const options=cosFileOptions(env);assert.equal(options.endpoint,'https://cos.na-siliconvalley.myqcloud.com');assert.equal(options.additional_client_config.forcePathStyle,false);assert.equal(options.prefix,env.COS_PREFIX)
 assert.throws(()=>cosFileOptions({}));assert.throws(()=>cosFileOptions({...env,COS_PREFIX:'../oldsite/'}));assert.throws(()=>cosFileOptions({...env,COS_PUBLIC_URL:'http://media.example.com'}))
})
test('Review media allows only this COS upload namespace and matching image/video types',()=>{
 const url=env.COS_PUBLIC_URL+'/'+env.COS_PREFIX+'review-11111111-1111-4111-8111-111111111111-01K5HAXGE5E8RXRDA0E07DW96K.png'
 assert.equal(validReviewMedia({url,type:'image'},env),true);assert.equal(validReviewMedia({url:url.replace('.png','.mp4'),type:'video'},env),true)
 for(const bad of [url.replace('media.example.com','evil.example.com'),url.replace('/test/','/production/'),url+'?x=1',url.replace('review-','../review-'),'/review-media/11111111-1111-4111-8111-111111111111.png'])assert.equal(validReviewMedia({url:bad,type:'image'},env),false)
 assert.equal(validReviewMedia({url,type:'video'},env),false);assert.equal(reviewMediaType(png)?.mimeType,'image/png');assert.equal(reviewMediaType(Buffer.from('<script>fake image</script>')),null);assert.equal(reviewMediaType(Buffer.alloc(10*1024*1024+1)),null)
})
test('Explicit non-production COS relay uses File Module memory bytes without local fallback',async t=>{
 const before=process.env
 process.env={...env,BUSINESS_ENVIRONMENT:'test',ALLOW_REVIEW_MEDIA_RELAY:'true'}
 t.after(()=>{process.env=before})
 const auth_context={actor_type:'customer',actor_id:'cos-customer'}
 let received:any,result:any,status=200
 const res:any={status:(s:number)=>{status=s;return res},json:(v:any)=>{result=v;return res}}
 await POST({auth_context,headers:{},body:png,scope:{resolve:()=>({createFiles:async(f:any)=>{received=f;return {url:'https://media.example.com/upload.png'}}})}} as any,res)
 assert.equal(received.content,png.toString('base64'));assert.equal(received.access,'public');assert.equal(received.mimeType,'image/png');assert.deepEqual(result,{url:'https://media.example.com/upload.png',type:'image'})
 await POST({auth_context,headers:{},body:png,scope:{resolve:()=>({createFiles:async()=>{throw Error('secret credentials')}})}} as any,res)
 assert.equal(status,502);assert.doesNotMatch(JSON.stringify(result),/secret credentials/)
})
test('COS deletion uses individual objects, checks every key before deleting and propagates errors',async()=>{
 const p:any=new CosFileProvider({logger:{} as any},cosFileOptions(env) as any),commands:any[]=[]
 p.client_={send:async(c:any)=>{commands.push(c)}}
 await p.delete([{fileKey:env.COS_PREFIX+'image.png'},{fileKey:env.COS_PREFIX+'video.mp4'}])
 assert.equal(commands.length,2);assert.ok(commands.every(c=>c.constructor.name==='DeleteObjectCommand'));assert.equal(commands[0].input.Bucket,env.COS_BUCKET)
 commands.length=0
 await assert.rejects(p.delete([{fileKey:env.COS_PREFIX+'image.png'},{fileKey:'c365/old-wordpress.png'}]),/outside/);assert.equal(commands.length,0)
 p.client_={send:async()=>{throw Error('Deletion failed')}};await assert.rejects(p.delete({fileKey:env.COS_PREFIX+'image.png'}),/Deletion failed/)
})
