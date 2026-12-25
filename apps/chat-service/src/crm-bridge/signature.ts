import { createHmac, timingSafeEqual } from 'node:crypto'
import { ChatError } from '../config'

export function signature(secret:string,at:string,body:string|Buffer) {
  return 'sha256='+createHmac('sha256',secret).update(at+'.').update(body).digest('hex')
}

export function authenticate(secret:string,at:unknown,sig:unknown,raw:Buffer) {
  if (typeof at!=='string' || !/^\d{10}$/.test(at) || Math.abs(Math.floor(Date.now()/1000)-Number(at))>300 ||
      typeof sig!=='string' || !/^sha256=[a-f0-9]{64}$/.test(sig) ||
      !timingSafeEqual(Buffer.from(signature(secret,at,raw)),Buffer.from(sig)))
    throw new ChatError(401,'INVALID_SIGNATURE')
}
