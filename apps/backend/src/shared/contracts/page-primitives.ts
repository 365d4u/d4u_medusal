// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
const schemes = ['javascript','vbscript','http','https','data','file','ftp']
  .map(word => [...word].map(c => '[' + c + c.toUpperCase() + ']').join('')).join('|')
export const UNSAFE_TEXT_RE = new RegExp(String.raw`[<>\\\x00-\x1f\x7f]|//|(?:${schemes})\s*:|\b[oO][nN][a-zA-Z]+\s*=`)

const hosts = new Set(['img.3654u.top', 'img.365d4u.com'])
export function publicCdnAsset(raw: string, extension: RegExp) {
  try {
    const u = new URL(raw)
    // Reject escaped separators, double encoding and path normalization tricks.
    return u.protocol === 'https:' && hosts.has(u.host) && raw === u.origin + u.pathname &&
      !/[%\\\s]|\/(?:pending-[^/]*|medusa-private)(?:\/|$)/i.test(u.pathname) && extension.test(u.pathname)
  } catch { return false }
}
