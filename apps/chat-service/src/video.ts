import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3'
import { Readable } from 'node:stream'
import { matchesChatMediaRange, parseChatMediaRange } from './contracts'
import { ChatError } from './config'

const mp4Brands = new Set(['isom','iso2','iso3','iso4','iso5','iso6','iso7','iso8','iso9','mp41','mp42','avc1','M4V ','dash','MSNV'])

// EBML element sizes are variable-length integers. Require a real DocType element
// inside the EBML header, not just the word "webm" anywhere in the prefix.
function ebmlSize(bytes:Buffer,offset:number) {
  const width = Math.clz32(bytes[offset])-23
  if (width>8 || offset+width>bytes.length) return null
  let size = bytes[offset] & (0xff>>width)
  for (let i=1;i<width;i++) size = size*256+bytes[offset+i]
  return {start:offset+width,size}
}

export function validVideoHeader(bytes:Buffer,mime:string,total:number) {
  if (bytes.length<12) return false
  if (mime==='video/webm') {
    if (bytes.readUInt32BE(0)!==0x1a45dfa3) return false
    const header = ebmlSize(bytes,4)
    if (!header || header.start+header.size>total) return false
    const end = Math.min(header.start+header.size,bytes.length)
    for (let i=header.start;i<end;) {
      const width = Math.clz32(bytes[i])-23
      if (width>4) return false
      const element = ebmlSize(bytes,i+width)
      if (!element || element.start+element.size>end) return false
      if (width===2 && bytes.readUInt16BE(i)===0x4282)
        return element.size===4 && bytes.toString('latin1',element.start,element.start+4)==='webm'
      i = element.start+element.size
    }
    return false
  }
  const size = bytes.readUInt32BE(0)
  if (size<16 || size>total || size%4 || bytes.toString('latin1',4,8)!=='ftyp') return false
  const brand = bytes.toString('latin1',8,12)
  return mime==='video/quicktime' ? brand==='qt  ' : mime==='video/mp4' && mp4Brands.has(brand)
}

export async function verifyVideo(storage:S3Client,Bucket:string|undefined,Key:string,mime:string,total:number) {
  return validVideoHeader(await readRange(storage,Bucket,Key,total,0,127),mime,total)
}

async function readRange(storage:S3Client,Bucket:string|undefined,Key:string,total:number,start:number,end:number) {
  const Range = 'bytes='+start+'-'+end
  const expected = Math.min(end+1,total)-start
  const unavailable = ()=>new ChatError(409,'UPLOAD_NOT_READY')
  const result = await storage.send(new GetObjectCommand({Bucket,Key,Range}),
    {abortSignal:AbortSignal.timeout(5000)}).catch(()=>{throw unavailable()})
  const body = result.Body
  if (!(body instanceof Readable)) throw unavailable()
  try {
    if (result.$metadata.httpStatusCode!==206 || result.ContentLength!==expected ||
        !result.ContentRange?.endsWith('/'+total) || !matchesChatMediaRange(parseChatMediaRange(Range),result.ContentRange,expected))
      throw unavailable()
    const prefix = Buffer.alloc(expected)
    let offset = 0
    for await (const chunk of body) {
      if (chunk.length+offset>expected) throw unavailable()
      offset += chunk.copy(prefix,offset)
    }
    if (offset!==expected) throw unavailable()
    return prefix
  } finally {
    body.destroy()
  }
}

const windowBytes = 64*1024
export async function fastVideo(storage:S3Client,bucket:string|undefined,key:string,mime:string,total:number) {
  if (mime!=='video/mp4' || total>20*1024*1024) return false
  try {
    const [head,tail] = await Promise.all([
      readRange(storage,bucket,key,total,0,Math.min(total,windowBytes)-1),
      total>windowBytes ? readRange(storage,bucket,key,total,Math.max(windowBytes,total-windowBytes),total-1) : Buffer.alloc(0),
    ])
    return fastStartMp4(head,tail,total)
  } catch { return false } // Probe failures are not upload failures.
}

// Walk declared box boundaries. Never infer codecs from ftyp brands or scan
// compressed video bytes for strings. Unreadable/ambiguous layouts go to ffmpeg.
export function fastStartMp4(head:Buffer,tail:Buffer,total:number) {
  const tailStart = total-tail.length
  const read = (at:number,n:number)=>{
    if (at+n<=head.length) return head.subarray(at,at+n)
    if (at>=tailStart && at+n<=total) return tail.subarray(at-tailStart,at-tailStart+n)
    throw Error('Outside probe')
  }
  type Box = {type:string;start:number;end:number}
  function boxes(parent:Box) {
    const out:Box[] = []
    for (let i=parent.start;i<parent.end;) {
      const header = read(i,8)
      const type = header.toString('latin1',4,8)
      const length = header.readUInt32BE()
      const start = i+(length===1?16:8)
      const end = length===0 ? parent.end : i+(length===1 ? Number(read(i+8,8).readBigUInt64BE()) : length)
      if (end<start || end>parent.end || out.length>=1024) throw Error('Invalid box')
      out.push({type,start,end})
      i = end
    }
    return out
  }
  function one(list:Box[],type:string) {
    const matches = list.filter(box=>box.type===type)
    if (matches.length!==1) throw Error('Missing or ambiguous box')
    return matches[0]
  }
  try {
    const root = boxes({type:'root',start:0,end:total})
    const moov = one(root,'moov')
    const mdat = one(root,'mdat')
    if (root[0].type!=='ftyp' || moov.end>mdat.start || mdat.end===mdat.start || root.some(b=>b.type==='moof')) return false
    const movie = boxes(moov)
    if (movie.some(b=>b.type==='mvex')) return false
    let video = false
    for (const track of movie.filter(b=>b.type==='trak')) {
      const media = boxes(one(boxes(track),'mdia'))
      const handler = one(media,'hdlr')
      if (handler.start+12>handler.end) return false
      const kind = read(handler.start+8,4).toString('latin1')
      const table = one(boxes(one(media,'minf')),'stbl')
      const stsd = one(boxes(table),'stsd')
      if (stsd.start+8>stsd.end || read(stsd.start,8).readBigUInt64BE()!==1n) return false
      const entries = boxes({...stsd,start:stsd.start+8})
      if (entries.length!==1) return false
      if (kind==='vide' && entries[0].type==='avc1') video = true
      else if (kind!=='soun' || entries[0].type!=='mp4a') return false
    }
    return video
  } catch { return false }
}
