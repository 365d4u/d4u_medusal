import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'

export class TrackingKeyError extends Error {}
function key() {
  const secret = process.env.TRACKING_CONFIG_ENCRYPTION_KEY?.trim() || process.env.STAFF_IAM_SESSION_SECRET?.trim()
  if (!secret) throw new TrackingKeyError('Missing tracking encryption key')
  return createHmac('sha256',secret).update('d4u/tracking/v1').digest()
}

export function sealTracking(context:string, value:Record<string,string>) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm',key(),iv)
  cipher.setAAD(Buffer.from(context))
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value)),cipher.final()])
  return ['v1',...[iv,cipher.getAuthTag(),ciphertext].map(v=>v.toString('base64url'))].join(':')
}

export function openTracking(context:string, envelope:string):Record<string,string> {
  try {
    const [version,...parts] = envelope.split(':')
    if (version!=='v1' || parts.length!==3) throw new Error()
    const [iv,tag,data] = parts.map(raw=>{
      const bytes = Buffer.from(raw,'base64url')
      if (bytes.toString('base64url')!==raw) throw new Error()
      return bytes
    })
    if (iv.length!==12 || tag.length!==16) throw new Error()
    const cipher = createDecipheriv('aes-256-gcm',key(),iv)
    cipher.setAAD(Buffer.from(context))
    cipher.setAuthTag(tag)
    return JSON.parse(Buffer.concat([cipher.update(data),cipher.final()]).toString('utf8'))
  } catch { throw new TrackingKeyError('Cannot decrypt tracking configuration') }
}
