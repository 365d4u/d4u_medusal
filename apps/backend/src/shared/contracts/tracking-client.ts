// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
// Server entry point only. Never export node:net through the browser contracts barrel.
import { BlockList, isIP } from 'node:net'

const local = new BlockList()
local.addSubnet('127.0.0.0', 8)
local.addAddress('0.0.0.0')
local.addAddress('::1', 'ipv6')
local.addAddress('::', 'ipv6')

export function visitorIp(...sources: unknown[]): string | undefined {
  for (const source of sources) {
    if (typeof source !== 'string') continue
    for (const raw of source.split(',')) {
      const ip = raw.trim()
      const family = isIP(ip)
      if (!family || ip.includes('%') || local.check(ip, family === 6 ? 'ipv6' : 'ipv4')) continue
      return ip
    }
  }
}

export function visitorUserAgent(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return
  const ua = raw.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').trim().slice(0, 512)
  if (ua && !/^(?:undici|node(?:\.js|-fetch)?)(?:\b|$)/i.test(ua)) return ua
}
