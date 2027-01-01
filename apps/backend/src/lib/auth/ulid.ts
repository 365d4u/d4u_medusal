import { randomBytes } from 'node:crypto'

const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const MAX_TIME = 0xffffffffffff

let lastTime = -1
let lastRandom: Buffer = Buffer.alloc(10)

function encodeTime(now: number): string {
  if (!Number.isInteger(now) || now < 0 || now > MAX_TIME) {
    throw new RangeError(`ULID timestamp out of range: ${now}`)
  }
  let value = now
  const chars = new Array<string>(10)
  for (let i = 9; i >= 0; i--) {
    const mod = value % 32
    chars[i] = ENCODING[mod]
    value = (value - mod) / 32
  }
  return chars.join('')
}

function encodeRandom(bytes: Buffer): string {
  let out = ''
  for (let offset = 0; offset < 10; offset += 5) {
    const b0 = bytes[offset]
    const b1 = bytes[offset + 1]
    const b2 = bytes[offset + 2]
    const b3 = bytes[offset + 3]
    const b4 = bytes[offset + 4]
    out +=
      ENCODING[(b0 >> 3) & 31] +
      ENCODING[((b0 << 2) | (b1 >> 6)) & 31] +
      ENCODING[(b1 >> 1) & 31] +
      ENCODING[((b1 << 4) | (b2 >> 4)) & 31] +
      ENCODING[((b2 << 1) | (b3 >> 7)) & 31] +
      ENCODING[(b3 >> 2) & 31] +
      ENCODING[((b3 << 3) | (b4 >> 5)) & 31] +
      ENCODING[b4 & 31]
  }
  return out
}

function incrementRandom(bytes: Buffer): boolean {
  for (let i = bytes.length - 1; i >= 0; i--) {
    if (bytes[i] < 0xff) {
      bytes[i] += 1
      return true
    }
    bytes[i] = 0
  }
  return false
}

export function ulid(now = Date.now()): string {
  const timePart = encodeTime(now)
  let rand: Buffer
  if (now === lastTime) {
    rand = Buffer.from(lastRandom)
    if (!incrementRandom(rand)) {
      rand = randomBytes(10)
    }
    lastRandom = rand
  } else {
    rand = randomBytes(10)
    if (now > lastTime) {
      lastTime = now
      lastRandom = rand
    }
  }
  return timePart + encodeRandom(rand)
}

export function entityId(prefix: string): string {
  const clean = prefix.replace(/_+$/, '')
  if (!clean) {
    throw new RangeError('Entity ID prefix must be non-empty')
  }
  return `${clean}_${ulid()}`
}
