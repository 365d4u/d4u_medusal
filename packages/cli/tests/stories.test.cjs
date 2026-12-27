const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const { once } = require('node:events')
const { mkdtempSync, readFileSync, writeFileSync, rmSync } = require('node:fs')
const { createServer } = require('node:http')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const exec = require('node:util').promisify(execFile)
const sharp = require('sharp')
const bin = join(__dirname,'../dist/bin.js')
const media = 'https://img.3654u.top/test_c365/medusa/stories/test.'
const item = { id:'new-1',name:'Test',shortTitle:'Title',category:'Studio',categoryUrl:'/studio',tones:['Gold'],
  primaryTone:'Gold',width:720,height:1280,ratio:0.563,durationSec:10,durationText:'0:10',
  videoUrl:media+'mp4',posterUrl:media+'webp' }

async function fixture(t) {
  const home = mkdtempSync(join(tmpdir(),'stories-'))
  const file = join(home,'items.json')
  writeFileSync(file,JSON.stringify([item]))
  const requests = [], uploads = {}
  const server = createServer(async(req,res)=>{
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    if (req.url.startsWith('/put/')) {
      assert.equal(req.method,'PUT')
      assert.equal(req.headers.authorization,undefined)
      assert.equal(req.headers['x-d4u-cli-command'],undefined)
      uploads[req.url.split('/').pop()] = Buffer.concat(chunks)
      return res.end()
    }
    assert.equal(req.headers.authorization,'Bearer local-test')
    assert.equal(req.headers['x-d4u-cli-version'],'0.11.0')
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined
    const path = req.url.replace('/admin/catalog-cli/stories','')
    requests.push({ path,body,method:req.method,command:req.headers['x-d4u-cli-command'] })
    const result = path === '/media/prepare'
      ? {upload_url:env.D4U_API_URL+'/put/'+body.kind,headers:{'content-type':body.content_type},upload_ticket:'ticket'}
      : path === '/media/complete'
      ? {kind:body.kind,width:720,height:1280,url:media+(body.kind==='video'?'mp4':'webp')}
      : {placement:'high-custom',revision:2,version:1,items:[],draft:{items:[item]}}
    res.end(JSON.stringify(result))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const env = {...process.env,HOME:home,USERPROFILE:home,D4U_TOKEN:'local-test',D4U_API_URL:'http://127.0.0.1:'+server.address().port}
  t.after(()=>{server.close();rmSync(home,{recursive:true,force:true})})
  async function run(args,code=0) {
    const result = await exec(process.execPath,[bin,'stories',...args,'--json'],{env}).catch(e=>e)
    assert.equal(result.code ?? 0,code,result.stdout+result.stderr)
    assert.equal(result.stderr,'')
    return JSON.parse(result.stdout)
  }
  return { home,file,run,requests,uploads }
}

test('stories commands enforce placement, carry reviewed locks and select exact endpoints',async t=>{
  const {file,run,requests} = await fixture(t)
  const p = ['--placement','high-custom']
  await run(['list'])
  assert.equal(requests.at(-1).path,'')
  assert.equal((await run(['get',...p])).draft,undefined)
  assert.deepEqual((await run(['get',...p,'--draft'])).draft.items,[item])
  await run(['get','--placement','../homepage'],1)
  await run(['validate',file])
  assert.equal(requests.at(-1).path,'/high-custom/validate')
  await run(['prepend',file,...p,'--publish','--dry-run','--idempotency-key','op1'])
  assert.deepEqual(requests.at(-1),{path:'/high-custom/prepend',method:'POST',command:'stories prepend',
    body:{items:[item],expected_revision:2,expected_live_version:1,publish:true,dry_run:true,idempotency_key:'op1'}})
  await run(['draft',file,...p])
  assert.equal(requests.at(-1).method,'PUT')
  await run(['revoke',...p])
  assert.equal(requests.at(-1).method,'DELETE')
  for (const action of ['history','diff','publish']) {
    await run([action,...p])
    assert.equal(requests.at(-1).path,'/high-custom/'+action)
    assert.equal(requests.at(-1).method,action==='publish'?'POST':'GET')
  }
  await run(['rollback',...p,'--version','3','--expected-revision','0','--expected-live-version','none'])
  assert.deepEqual(requests.at(-1).body,{version:3,expected_revision:0,expected_live_version:null})
  await run(['rollback',...p,'--version','0'],1)
  writeFileSync(file,JSON.stringify([item,item]))
  await run(['prepend',file,...p],1)
})

test('stories real ffmpeg + sharp, direct PUT and no-compress passthrough',async t=>{
  const {home,run,requests,uploads} = await fixture(t)
  const video = join(home,'input.mp4'), poster = join(home,'input.png')
  await exec('ffmpeg',['-v','error','-f','lavfi','-i','color=c=blue:s=160x240:r=5:d=1','-c:v','libx264',video])
  await sharp({create:{width:120,height:170,channels:3,background:'red'}}).png().toFile(poster)
  const args = ['media','upload','--video',video,'--poster',poster,'--id','new-1']
  assert.deepEqual(await run(args),{id:'new-1',videoUrl:item.videoUrl,posterUrl:item.posterUrl,
    width:720,height:1280,ratio:0.563,durationSec:1,durationText:'0:01'})
  assert.deepEqual(requests.map(r=>r.path),['/media/prepare','/media/complete','/media/prepare','/media/complete'])
  assert.ok(requests.every(r=>r.command==='stories media upload'))
  const meta = await sharp(uploads.poster).metadata()
  assert.deepEqual([meta.format,meta.width,meta.height],['webp',720,1280])
  assert.ok(uploads.video.indexOf('moov')<uploads.video.indexOf('mdat'))
  writeFileSync(video,uploads.video)
  writeFileSync(poster,uploads.poster)
  const {stdout} = await exec('ffprobe',['-v','error','-show_streams','-of','json',video])
  const stream = JSON.parse(stdout).streams[0]
  assert.deepEqual([stream.codec_name,stream.pix_fmt,stream.width,stream.height],['h264','yuv420p',720,1280])
  await run([...args,'--no-compress'])
  assert.deepEqual(uploads.video,readFileSync(video))
  assert.deepEqual(uploads.poster,readFileSync(poster))
})
