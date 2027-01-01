export const limits = { image: 50 * 1024 ** 2, video: 500 * 1024 ** 2 }
export const bodyLimit = 16384
export const chatVideoLimit = 52_428_800
export const reviewInputLimit = 120 * 1024 ** 2
export const reviewOutputLimit = 25 * 1024 ** 2

export function allowedUrl(raw, extra = '') {
  if (typeof raw !== 'string' || !/^https:\/\//i.test(raw) || /[\s\\#]/.test(raw)) return false
  let url
  try { url = new URL(raw) } catch { return false }
  const host = url.hostname
  if (url.username || url.password || url.port || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)
    || host.endsWith('.localhost') || host.endsWith('.local')) return false
  return ['*.aliyunfile.com', '*.aliyundrive.com', '*.aliyuncs.com', ...extra.split(',')]
    .some(entry => {
      const rule = entry.trim().toLowerCase()
      return rule.startsWith('*.') ? host.endsWith(rule.slice(1)) : host === rule
    })
}

export function validJob(job) {
  if (!job || !['image', 'video'].includes(job.media_kind) || typeof job.filename !== 'string'
    // oxlint-disable-next-line no-control-regex -- Reject all C0 control characters in filenames.
    || !/^[^/\\\x00-\x1f]{1,255}$/.test(job.filename)) return false
  const ext = job.media_kind === 'image' ? /\.(jpe?g|png|webp|bmp|tiff?|gif|heic|heif|avif)$/i
    : /\.(mp4|mov|m4v|avi|mkv|webm|wmv|3gp|mts|m2ts|flv)$/i
  return ext.test(job.filename) && Number.isSafeInteger(job.max_bytes)
    && job.max_bytes > 0 && job.max_bytes <= limits[job.media_kind]
}

const utf8 = new TextEncoder()
async function key(secret) {
  return crypto.subtle.importKey('raw', utf8.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}
export async function sign(secret, message) {
  const bytes = await crypto.subtle.sign('HMAC', await key(secret), utf8.encode(message))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}
export async function verify(secret, message, signature) {
  if (!secret || !/^[a-f0-9]{64}$/.test(signature)) return false
  const bytes = Uint8Array.from(signature.match(/../g), hex => parseInt(hex, 16))
  return crypto.subtle.verify('HMAC', await key(secret), bytes, utf8.encode(message))
}
export function fresh(timestamp) {
  return /^\d{10}$/.test(timestamp) && Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) <= 60
}
