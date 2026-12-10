import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'

function key(secret: string) {
  return createHmac('sha256',secret).update('d4u-customer-envelope-v8').digest()
}

export function seal(secret: string, context: string, payload: unknown) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm',key(secret),iv)
  cipher.setAAD(Buffer.from(context))
  const data = Buffer.concat([cipher.update(JSON.stringify(payload),'utf8'),cipher.final()])
  return Buffer.concat([iv,cipher.getAuthTag(),data]).toString('base64url')
}

export function open<T>(secret: string, context: string, envelope: string): T {
  const bytes = Buffer.from(envelope,'base64url')
  const decipher = createDecipheriv('aes-256-gcm',key(secret),bytes.subarray(0,12))
  decipher.setAAD(Buffer.from(context))
  decipher.setAuthTag(bytes.subarray(12,28))
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8'))
}
