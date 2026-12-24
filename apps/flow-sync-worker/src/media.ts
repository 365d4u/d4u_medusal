import { createHash } from 'node:crypto'
import { createReadStream,createWriteStream } from 'node:fs'
import { mkdtemp,open,rm,stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { PutObjectCommand,S3Client } from '@aws-sdk/client-s3'
import sharp from 'sharp'
import { apiClient,endpoint,integer,required,type Job,type State } from './api'

const execute=promisify(execFile)
export function allowed(value:string) {
  const origins=(process.env.MEDIA_SOURCE_ORIGINS??'https://img.365d4u.cn').split(',').map(s=>endpoint(s.trim()))
  const url=new URL(value)
  return url.protocol==='https:' && origins.includes(url.origin) && !url.username && !url.password && !url.hash &&
    !/[\\\s]/.test(value)
}

async function download(url:string,path:string,limit:number,request:typeof fetch) {
  const res=await request(url,{redirect:'error',signal:AbortSignal.timeout(90000)})
  if (res.status!==200 || !res.body || Number(res.headers.get('content-length'))>limit) {
    await res.body?.cancel()
    throw new Error('Download rejected')
  }
  let size=0
  await pipeline(Readable.fromWeb(res.body),async function* (chunks) {
    for await (const data of chunks) {
      size+=data.length
      if (size>limit) throw new Error('Download limit')
      yield data
    }
  },createWriteStream(path,{flags:'wx',mode:0o600}))
  return size
}

export function mediaKind(header:Buffer) {
  if (header.toString('ascii',4,8)==='ftyp') {
    const brand=header.toString('ascii',8,12)
    if (/^(heic|heix|hevc|hevx|heif|mif1|msf1|avif|avis)$/.test(brand)) return 'heif'
    return 'video'
  }
  return header.readUInt32BE(0)===0x1a45dfa3 || header.toString('ascii',8,12)==='AVI '?'video':'image'
}

async function webp(input:string,path:string) {
  const image=sharp(input,{limitInputPixels:40000000})
  if (!['jpeg','png','webp','gif','heif','tiff'].includes((await image.metadata()).format??''))
    throw new Error('Unsupported image')
  await image.rotate().resize({width:2048,height:2048,fit:'inside',withoutEnlargement:true})
    .webp({quality:82,effort:4}).toFile(path)
}

async function decodeHeif(input:string,png:string) {
  if (process.platform==='darwin') {
    try {
      await execute('/usr/bin/sips',['-s','format','png',input,'--out',png],{timeout:60000})
      return
    } catch { /* Fall through to the same single-frame decoder as Linux. */ }
  }
  await execute('ffmpeg',['-nostdin','-v','error','-y','-protocol_whitelist','file','-format_whitelist','mov',
    '-threads','1','-i',input,'-frames:v','1','-map_metadata','-1',png],{timeout:60000,killSignal:'SIGKILL'})
}

async function encode(input:string,dir:string) {
  const file=await open(input,'r')
  const header=Buffer.alloc(12)
  try { await file.read(header) } finally { await file.close() }
  const kind=mediaKind(header),video=kind==='video'
  const path=join(dir,video?'result.mp4':'result.webp')
  if (video) {
    const scale="scale='min(1080,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2"
    await execute('ffmpeg',['-nostdin','-v','error','-protocol_whitelist','file','-format_whitelist','mov,matroska,webm,avi',
      '-threads','1','-i',input,'-map','0:V:0','-map','0:a:0?','-map_metadata','-1','-map_chapters','-1',
      '-map_metadata:s','-1','-vf',scale,
      '-threads','1','-c:v','libx264','-pix_fmt','yuv420p','-crf','24','-preset','medium',
      '-movflags','+faststart','-c:a','aac','-b:a','128k',path],{timeout:300000,killSignal:'SIGKILL'})
  } else {
    sharp.concurrency(1)
    try { await webp(input,path) } catch (err) {
      if (kind!=='heif') throw err
      const png=join(dir,'decoded.png')
      await decodeHeif(input,png)
      await webp(png,path)
    }
  }
  return {path,video}
}

export function storage() {
  return new S3Client({region:'auto',endpoint:endpoint(required('R2_ENDPOINT')),forcePathStyle:true,maxAttempts:1,requestChecksumCalculation:'WHEN_REQUIRED',
    logger:{trace(){},debug(){},info(){},warn(){},error(){}},
    credentials:{accessKeyId:required('R2_ACCESS_KEY_ID'),secretAccessKey:required('R2_SECRET_ACCESS_KEY')}})
}

export async function transfer(job:Job,s3:S3Client,request:typeof fetch=fetch) {
  const receipt={job_id:job.job_id,lease:job.lease}
  if (!allowed(job.source_url)) return {...receipt,status:'skipped'}
  const limit=integer('MAX_FILE_BYTES',100*1024*1024,512*1024*1024)
  const dir=await mkdtemp(join(tmpdir(),'flow-media-'))
  try {
    const input=join(dir,'original')
    const bytes_raw=await download(job.source_url,input,limit,request)
    const {path,video}=await encode(input,dir)
    const bytes_compressed=(await stat(path)).size
    if (!bytes_compressed || bytes_compressed>limit) throw new Error('Output limit')
    const hash=createHash('sha256')
    for await (const bytes of createReadStream(path)) hash.update(bytes)
    const content_sha256=hash.digest('hex')
    const r2_key='c365/order-media/finished/'+content_sha256.slice(0,2)+'/'+content_sha256+(video?'.mp4':'.webp')
    const public_url=endpoint(required('R2_PUBLIC_URL'))+'/'+r2_key
    const body=createReadStream(path)
    try {
      await s3.send(new PutObjectCommand({Bucket:required('R2_BUCKET'),Key:r2_key,Body:body,
        ContentLength:bytes_compressed,ContentType:video?'video/mp4':'image/webp',IfNoneMatch:'*',
        CacheControl:'public, max-age=31536000, immutable'}),{abortSignal:AbortSignal.timeout(120000)})
    } catch (error) {
      if ((error as {$metadata?:{httpStatusCode:number}}).$metadata?.httpStatusCode!==412) throw error
    } finally { body.destroy() }
    const head=await request(public_url,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(15000)})
    if (head.status!==200) throw new Error('Public object unavailable')
    return {...receipt,status:'succeeded',r2_key,public_url,content_sha256,media_type:video?'video':'image',
      bytes_raw,bytes_compressed}
  } finally {
    await rm(dir,{recursive:true,force:true})
  }
}

export async function mediaOnce(request:typeof fetch=fetch) {
  const api=apiClient(),s3=storage()
  required('R2_BUCKET')
  endpoint(required('R2_PUBLIC_URL'))
  const stats={succeeded:0,skipped:0,failed:0}
  const limit=integer('MEDIA_LIMIT',20,100)
  let next=0
  async function consume() {
    while (next++<limit) {
      // Claim just before downloading so queued files cannot outlive their lease.
      const [job]=(await api<State>('state?media_limit=1&claim=1')).media_jobs
      if (!job) break
      const result=await transfer(job,s3,request).catch(()=>({job_id:job.job_id,lease:job.lease,status:'failed'}))
      await api('media-transferred',result)
      if (result.status==='succeeded') stats.succeeded++
      else if (result.status==='skipped') stats.skipped++
      else stats.failed++
    }
  }
  try {
    const settled=await Promise.allSettled(Array.from({length:integer('CONCURRENCY',1,4)},consume))
    if (settled.some(r=>r.status==='rejected')) throw new Error('Media worker failed')
    return stats
  } finally { s3.destroy() }
}
