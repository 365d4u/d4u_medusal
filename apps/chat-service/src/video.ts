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
  const Range = 'bytes=0-127'
  const expected = Math.min(128,total)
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
    return validVideoHeader(prefix,mime,total)
  } finally {
    body.destroy()
  }
}
