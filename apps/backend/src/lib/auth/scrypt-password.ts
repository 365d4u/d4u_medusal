import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

export interface ScryptHashConfig {
  logN?: number
  r?: number
  p?: number
}

export const DEFAULT_SCRYPT_CONFIG = { logN: 15, r: 8, p: 1 } as const
export const SCRYPT_MAXMEM = 2 ** 31 - 1

// Standard scrypt-kdf dummy hash (logN=15, r=8, p=1) used for constant-time verification.
export const FALLBACK_DUMMY_PASSWORD_HASH =
  'c2NyeXB0AA8AAAAIAAAAAbILi6nEiqxctyznLIrjCTW8/P2D+ZVsQ4plnATdbvVNloBGa014BvNKMztXSqaJwsJ0QqpYCHOhMTPviPRt4Sc6tPSr8hbtzAJdDg8NQ7P8'

const SCRYPT_MAGIC = Buffer.from('scrypt\0', 'ascii')
const BASE64_128_RE = /^[A-Za-z0-9+/]{128}$/

interface ParsedScryptEnvelope {
  buf: Buffer
  logN: number
  r: number
  p: number
}

function scryptAsync(
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number }
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err)
      else resolve(derivedKey)
    })
  })
}

function validateScryptParams(logN: number, r: number, p: number): boolean {
  if (!Number.isInteger(logN) || logN < 1 || logN > 30) return false
  if (!Number.isInteger(r) || r <= 0) return false
  if (!Number.isInteger(p) || p <= 0) return false
  if (p > (2 ** 30 - 1) / r) return false
  return true
}

function parseScryptEnvelope(hash: unknown): ParsedScryptEnvelope | null {
  if (typeof hash !== 'string' || hash.length !== 128 || !BASE64_128_RE.test(hash)) {
    return null
  }
  const buf = Buffer.from(hash, 'base64')
  if (buf.length !== 96 || !buf.subarray(0, 7).equals(SCRYPT_MAGIC)) {
    return null
  }
  const logN = buf.readUInt8(7)
  const r = buf.readUInt32BE(8)
  const p = buf.readUInt32BE(12)
  if (!validateScryptParams(logN, r, p)) {
    return null
  }
  const expectedChecksum = createHash('sha256').update(buf.subarray(0, 48)).digest().subarray(0, 16)
  if (!timingSafeEqual(expectedChecksum, buf.subarray(48, 64))) {
    return null
  }
  return { buf, logN, r, p }
}

export function isValidScryptEnvelope(hash: unknown): hash is string {
  return parseScryptEnvelope(hash) !== null
}

export async function hashScryptPassword(
  password: string,
  config: ScryptHashConfig = {}
): Promise<string> {
  if (typeof password !== 'string') {
    throw new TypeError('Password must be a string')
  }
  const logN = config.logN ?? DEFAULT_SCRYPT_CONFIG.logN
  const r = config.r ?? DEFAULT_SCRYPT_CONFIG.r
  const p = config.p ?? DEFAULT_SCRYPT_CONFIG.p
  if (!validateScryptParams(logN, r, p)) {
    throw new RangeError(`Invalid scrypt parameters: logN=${logN}, r=${r}, p=${p}`)
  }

  const buf = Buffer.alloc(96)
  SCRYPT_MAGIC.copy(buf, 0)
  buf.writeUInt8(logN, 7)
  buf.writeUInt32BE(r, 8)
  buf.writeUInt32BE(p, 12)

  const salt = randomBytes(32)
  salt.copy(buf, 16)

  const checksum = createHash('sha256').update(buf.subarray(0, 48)).digest().subarray(0, 16)
  checksum.copy(buf, 48)

  const dk = await scryptAsync(password, salt, 64, {
    N: 2 ** logN,
    r,
    p,
    maxmem: SCRYPT_MAXMEM,
  })
  const hmac = createHmac('sha256', dk.subarray(32, 64)).update(buf.subarray(0, 64)).digest()
  hmac.copy(buf, 64)

  return buf.toString('base64')
}

async function verifyParsedEnvelope(parsed: ParsedScryptEnvelope, password: string): Promise<boolean> {
  const dk = await scryptAsync(password, parsed.buf.subarray(16, 48), 64, {
    N: 2 ** parsed.logN,
    r: parsed.r,
    p: parsed.p,
    maxmem: SCRYPT_MAXMEM,
  })
  const hmac = createHmac('sha256', dk.subarray(32, 64)).update(parsed.buf.subarray(0, 64)).digest()
  return timingSafeEqual(hmac, parsed.buf.subarray(64, 96))
}

export async function verifyDummyScrypt(
  password: string,
  dummyHash: string = FALLBACK_DUMMY_PASSWORD_HASH
): Promise<false> {
  const parsed = parseScryptEnvelope(dummyHash) ?? parseScryptEnvelope(FALLBACK_DUMMY_PASSWORD_HASH)!
  try {
    await verifyParsedEnvelope(parsed, typeof password === 'string' ? password : '')
  } catch {
    // Never leak internal scrypt errors on dummy verification.
  }
  return false
}

export async function verifyScryptPassword(
  storedHash: unknown,
  password: string,
  dummyHash: string = FALLBACK_DUMMY_PASSWORD_HASH
): Promise<boolean> {
  if (typeof password !== 'string') {
    await verifyDummyScrypt('', dummyHash)
    return false
  }
  const parsed = parseScryptEnvelope(storedHash)
  if (!parsed) {
    return verifyDummyScrypt(password, dummyHash)
  }
  try {
    return await verifyParsedEnvelope(parsed, password)
  } catch {
    return verifyDummyScrypt(password, dummyHash)
  }
}

export const scryptPasswordOps = {
  hashScryptPassword,
  verifyScryptPassword,
  verifyDummyScrypt,
}
