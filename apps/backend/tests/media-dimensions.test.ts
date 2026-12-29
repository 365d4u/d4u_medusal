import * as native from '@medusajs/medusa/api/admin/uploads/route'
import { POST as multipart } from '../src/api/admin/uploads/route'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Readable } from 'node:stream'
import { probeDisplaySize } from '../src/shared/contracts/media-probe'
import { probeMediaDimensions, publishedDimensions, trustedMediaUrl } from '../src/lib/media-dimensions'
import { productMediaPatch } from '../src/lib/product-media-dimensions'
import { catalogMediaFields } from '../src/lib/storefront-catalog-media'

function read(b:Buffer, offsets:number[] = []) {
  return probeDisplaySize(async (start,n)=>{
    offsets.push(start)
    return {bytes:b.subarray(start,start+n),total:b.length}
  })
}
const landscape = {width:640,height:360}
const portrait = {width:360,height:640}

test('JPEG handles ordinary SOF and all four EXIF transpose orientations',async()=>{
  for (const orientation of [0,1,3,5,6,7,8]) {
    const exif = orientation ? 'ffe1002245786966000049492a0008000000010012010300010000000'+orientation+'00000000000000' : ''
    const data = Buffer.from('ffd8'+exif+'ffc0000b080168028001011100ffd9','hex')
    assert.deepEqual(await read(data),orientation >= 5 ? portrait : landscape)
  }
})

test('PNG, GIF and lossy, lossless and extended WebP report canvas sizes',async()=>{
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000028000000168','hex')
  const gif = Buffer.from('47494638396180026801','hex')
  function webp(type:string) {
    const b = Buffer.alloc(30)
    b.write('RIFF....WEBP'+type)
    b.writeUInt32LE(10,16)
    return b
  }
  const x = webp('VP8X'),l = webp('VP8L'),p = webp('VP8 ')
  x.writeUIntLE(639,24,3); x.writeUIntLE(359,27,3)
  l[20] = 0x2f; l.writeUInt32LE(639+(359<<14),21)
  p.writeUIntBE(0x9d012a,23,3); p.writeUInt16LE(640,26); p.writeUInt16LE(360,28)
  for (const b of [png,gif,x,l,p]) assert.deepEqual(await read(b),landscape)
  png.writeUInt32BE(8193,16)
  for (const b of [png,gif.subarray(0,9),Buffer.alloc(32),Buffer.from('random')]) assert.equal(await read(b),null)
})

function box(type:string,...parts:Buffer[]) {
  const b = Buffer.concat([Buffer.alloc(8),...parts])
  b.writeUInt32BE(b.length); b.write(type,4)
  return b
}
function video(angle:number,tail=false,sar=false,version=0) {
  const tk = Buffer.alloc(version ? 96 : 84), offset = version ? 52 : 40
  tk[0] = version
  const a = angle === 90 ? 1 : -1
  const matrix = angle ? [0,a,0,-a,0,0,0,0] : [1,0,0,0,1,0,0,0]
  matrix.forEach((v,i)=>tk.writeInt32BE(v*65536,offset+i*4))
  tk.writeUInt32BE(1<<30,offset+32)
  tk.writeUInt32BE(640*65536,offset+36); tk.writeUInt32BE(360*65536,offset+40)
  const sample = Buffer.alloc(78)
  sample.writeUInt16BE(640,24)
  const stsd = box('stsd',Buffer.from('0000000000000001','hex'),box('avc1',sample,box('pasp',Buffer.from('0000000300000002','hex'))))
  const hdlr = (type:string)=>box('hdlr',Buffer.alloc(8),Buffer.from(type))
  const audio = box('trak',box('tkhd',Buffer.alloc(84)),box('mdia',hdlr('soun')))
  const moov = box('moov',audio,box('trak',box('tkhd',tk),
    box('mdia',hdlr('vide'),sar ? box('minf',box('stbl',stsd)) : Buffer.alloc(0))))
  const mdat = box('mdat',Buffer.alloc(130000))
  return Buffer.concat([box('ftyp',Buffer.from('isom')), ...tail ? [mdat,moov] : [moov,mdat]])
}

test('faststart, tail moov, v1 tkhd, audio before video, 90/270 rotation, SAR and invalid boxes',async()=>{
  assert.deepEqual(await read(video(0)),landscape)
  const offsets:number[] = []
  assert.deepEqual(await read(video(90,true),offsets),portrait)
  assert.deepEqual(offsets,[0,130020,130028])
  assert.deepEqual(await read(video(270,false,false,1)),portrait)
  assert.deepEqual(await read(video(90,false,true)),{width:360,height:960})
  const invalid = video(0)
  invalid.writeUInt32BE(0xfffffff0,12)
  assert.equal(await read(invalid),null)
  assert.equal(await read(video(0,true).subarray(0,130050)),null)
})

const origin = 'https://img.365d4u.com/'
test('rejects spoofed domains and unbounded responses, pins R2 ranges and prefers server dimensions',async t=>{
  const imported = 'https://img.3654u.top/c365/2026/04/a.jpg'
  assert.equal(trustedMediaUrl(imported),imported)
  assert.equal(trustedMediaUrl('https://img.3654u.top/c365/medusa-private/a.jpg'),null)
  const fetch = t.mock.method(globalThis,'fetch',async()=>new Response('oversize'))
  for (const url of ['http://127.0.0.1/x','https://img.3654u.top.evil.test/x',origin+'%252fprivate',
    'https://img.365d4u.com@evil.test/a.mp4',origin+'x?redirect=evil']) {
    assert.equal(trustedMediaUrl(url),null)
    assert.equal(await probeMediaDimensions(url),null)
  }
  assert.equal(fetch.mock.callCount(),0)
  assert.equal(await probeMediaDimensions(origin+'x.mp4'),null)
  assert.equal(fetch.mock.callCount(),1)
  const data = video(270,true)
  const requests:any[] = []
  const storage:any = {bucket:'public',client:{send:async({input}:any)=>{
    requests.push(input)
    const [,a,b] = input.Range.match(/bytes=(\d+)-(\d+)/).map(Number)
    const range = data.subarray(a,b+1)
    return {ContentRange:'bytes '+a+'-'+(a+range.length-1)+'/'+data.length,ETag:'tag',
      ContentLength:range.length,Body:Readable.from([range])}
  }}}
  assert.deepEqual(await publishedDimensions(storage,'video.mp4',{width:1,height:1}),portrait)
  assert.equal(requests[1].IfMatch,'tag')
  assert.equal(requests.length,3)
})

test('replace, probe, clear and preserve exact URL pairs independently across all slots',async()=>{
  const old = {thumbnail:origin+'a.jpg',metadata:{image_width:4,image_height:3,
    catalog_cover_video:origin+'c.mp4',catalog_cover_video_width:16,catalog_cover_video_height:9,
    legacy:{video:origin+'d.mp4',video_width:8,video_height:9}}}
  const same = {catalog_cover_video:old.metadata.catalog_cover_video,video:old.metadata.legacy.video,thumbnail:old.thumbnail}
  const preserved = await productMediaPatch(same,old,async()=>null)
  assert.deepEqual(preserved.root,{image_width:4,image_height:3,catalog_cover_video_width:16,catalog_cover_video_height:9})
  assert.deepEqual(preserved.legacy,{video_width:8,video_height:9})
  const changed = {catalog_cover_video:origin+'e.mp4',video:origin+'f.mp4',thumbnail:origin+'z.jpg'}
  const patched = await productMediaPatch({...changed,images:[changed.thumbnail],detail_video_width:9,detail_video_height:16},
    old,async()=>portrait)
  assert.deepEqual(patched.legacy.gallery_images,[{url:changed.thumbnail,type:'image',...portrait}])
  assert.deepEqual([patched.root.catalog_cover_video_width,patched.root.image_height,patched.legacy.video_width],[360,640,9])
  for (const next of [changed,{catalog_cover_video:null,video:null,thumbnail:null}]) {
    const result=await productMediaPatch(next,old,async()=>null)
    assert.deepEqual(result.root,{image_width:null,image_height:null,catalog_cover_video_width:null,catalog_cover_video_height:null})
    assert.deepEqual(result.legacy,{video_width:null,video_height:null})
  }
  const card = catalogMediaFields({legacy:old.metadata.legacy},same.thumbnail,same.catalog_cover_video)
  assert.deepEqual([card.cover_video_width,card.cover_video_height,card.video_width,card.detail_video_width],[null,null,8,8])
})


test('native multipart retains Medusa IDs and associates each display pair with its file',async t=>{
  t.mock.method(native,'POST',async (_req,res)=>{
    res.status(200).json({files:[{id:'image'},{id:'video'}]})
  })
  const req:any = {files:[{buffer:Buffer.from('47494638396180026801','hex')},{buffer:video(90)}]}
  const res:any = {status(n){assert.equal(n,200)},json(data){this.data=data}}
  await multipart(req,res)
  assert.deepEqual(res.data.files,[{id:'image',...landscape},{id:'video',...portrait}])
})

test('deleting a cover removes its imported fallback and preserves gallery videos', async () => {
  const a = origin + 'a.jpg', b = origin + 'b.jpg'
  const video = { type: 'video', url: origin + 'detail.mp4' }
  const old = { thumbnail: a, metadata: { legacy: {
    image: a, gallery_images: [{ url: a }, { url: b, ...portrait }, video],
  } } }
  const next = await productMediaPatch({ thumbnail: b, images: [b] }, old, async () => null)
  assert.equal(next.legacy.image, null)
  assert.deepEqual(next.legacy.gallery_images, [video, { url: b, type: 'image', ...portrait }])
  assert.deepEqual(next.root, { image_width: portrait.width, image_height: portrait.height })
  const empty = await productMediaPatch({ thumbnail: null, images: [] }, old, async () => null)
  assert.deepEqual(empty.legacy, { image: null, gallery_images: [video] })
  assert.deepEqual(empty.root, { image_width: null, image_height: null })
  const kept = await productMediaPatch({ thumbnail: a, images: [a] }, old, async () => null)
  assert.equal(kept.legacy.image, undefined)
})
