const assert=require('node:assert/strict')
const test=require('node:test')
const {createServer}=require('node:http')
const {once}=require('node:events')
const {mkdtemp,readdir,rm,writeFile,readFile,unlink}=require('node:fs/promises')
const {tmpdir}=require('node:os')
const {join}=require('node:path')
const {execFileSync}=require('node:child_process')
const sharp=require('sharp')
const {allowed,transfer,storage,mediaKind}=require('../dist/media')

test('ISO BMFF HEIC, HEIF and AVIF brands select still image processing',()=>{
  for (const brand of ['heic','heix','hevc','hevx','heif','mif1','msf1','avif','avis'])
    assert.equal(mediaKind(Buffer.from('0000ftyp'+brand)),'heif')
  for (const brand of ['mp42','isom','qt  ']) assert.equal(mediaKind(Buffer.from('0000ftyp'+brand)),'video')
})

test('exact HTTPS origin, no redirects, real WebP/MP4, 412 reuse, bounded streaming and cleanup',async t=>{
  const saved={...process.env}
  delete process.env.MEDIA_SOURCE_ORIGINS
  const dir=await mkdtemp(join(tmpdir(),'transfer-test-'))
  process.env.TMPDIR=dir
  t.after(async()=>{process.env=saved;await rm(dir,{recursive:true,force:true})})
  for (const url of ['http://img.365d4u.cn/x','https://img.365d4u.cn.evil.test/x','https://localhost/x',
    'https://evil.test@img.365d4u.cn/x','https://img.365d4u.cn:444/x']) assert.equal(allowed(url),false)
  const image=await sharp({create:{width:2500,height:250,channels:3,background:'red'}}).png().toBuffer()
  let heif=await sharp(image).avif().toBuffer()
  if (process.platform==='darwin') {
    const png=join(dir,'fixture.png'),heic=join(dir,'fixture.heic')
    await writeFile(png,image)
    execFileSync('/usr/bin/sips',['-s','format','heic',png,'--out',heic],{stdio:'ignore'})
    heif=await readFile(heic)
    await Promise.all([unlink(png),unlink(heic)])
  }
  const video=size=>execFileSync('ffmpeg',['-loglevel','error','-f','lavfi','-i','color=red:size='+size+':duration=0.08',
    '-c:v','libx264','-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'])
  const videos={'/wide':video('2048x512'),'/tall':video('512x2048')}
  const objects=new Map()
  let reused=0,head=200,puts=0
  const server=createServer(async(req,res)=>{
    if (req.method==='PUT') {
      puts++
      assert.equal(req.headers['if-none-match'],'*')
      const parts=[]
      for await (const chunk of req) parts.push(chunk)
      if (objects.has(req.url.split('?')[0])) {reused++;res.statusCode=412}
      else objects.set(req.url.split('?')[0],Buffer.concat(parts))
      res.end()
    } else if (req.method==='HEAD') {
      res.statusCode=objects.has('/local'+req.url)?head:404
      res.end()
    } else if (req.url==='/redirect') {
      res.writeHead(302,{location:'/image'}).end()
    } else {res.write(req.url==='/heif'?heif:videos[req.url]??image);res.end()}
  }).listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>{server.closeAllConnections();server.close()})
  const origin='http://127.0.0.1:'+server.address().port
  Object.assign(process.env,{R2_ENDPOINT:origin,R2_PUBLIC_URL:'https://img.3654u.top',R2_BUCKET:'local',
    R2_ACCESS_KEY_ID:'test',R2_SECRET_ACCESS_KEY:'test',MAX_FILE_BYTES:'1000000'})
  const s3=storage()
  t.after(()=>s3.destroy())
  const send=path=>transfer({source_url:'https://img.365d4u.cn/'+path,job_id:'job'},s3,
    (url,options)=>fetch(origin+new URL(url).pathname,options))
  const first=await send('image')
  assert.equal(first.status,'succeeded')
  const meta=await sharp(objects.get('/local/'+first.r2_key)).metadata()
  assert.deepEqual([meta.format,meta.width],['webp',2048])
  assert.equal((await send('image')).r2_key,first.r2_key)
  assert.equal(reused,1)
  const converted=await send('heif')
  assert.equal(converted.media_type,'image')
  assert.equal((await sharp(objects.get('/local/'+converted.r2_key)).metadata()).format,'webp')
  for (const [name,width,height] of [['wide',1080,270],['tall',480,1920]]) {
    const movie=await send(name)
    assert.match(movie.r2_key,/\.mp4$/)
    const mp4=objects.get('/local/'+movie.r2_key)
    assert.ok(mp4.indexOf('moov')>0 && mp4.indexOf('moov')<mp4.indexOf('mdat'))
    const probe=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=width,height','-of','json','pipe:0'],
      {input:mp4,encoding:'utf8'}))
    assert.deepEqual(probe.streams[0],{width,height})
  }
  head=404
  await assert.rejects(send('image'))
  await assert.rejects(send('redirect'))
  process.env.MAX_FILE_BYTES='10'
  await assert.rejects(send('oversize'))
  assert.equal(puts,6)
  assert.deepEqual(await readdir(dir),[])
})
