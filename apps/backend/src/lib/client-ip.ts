import { BlockList, isIP } from 'node:net'
import type { Request } from 'express'

type PeerRequest = Pick<Request,'socket'|'headers'>

function address(input: string) {
  const value = input.trim().toLowerCase()
  if (isIP(value) === 4) return value
  if (isIP(value) !== 6 || value.includes('%')) return
  const ip = new URL('http://['+value+']/').hostname.slice(1,-1)
  const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/.exec(ip)
  if (!mapped) return ip
  const bytes = Buffer.alloc(4)
  bytes.writeUInt16BE(parseInt(mapped[1],16))
  bytes.writeUInt16BE(parseInt(mapped[2],16),2)
  return [...bytes].join('.')
}

// Trust only explicitly configured, exact proxy addresses, walking from the
// socket towards the client. Never use an arbitrary leftmost forwarded value.
export function accountIp(req: PeerRequest, proxies = process.env.CUSTOMER_AUTH_TRUSTED_PROXIES) {
  const peer = address(req.socket?.remoteAddress ?? '') ?? 'unknown'
  const forwarded = req.headers?.['x-forwarded-for']
  if (!proxies || typeof forwarded !== 'string' || forwarded.length > 2048) return peer
  const trusted = new Set(proxies.split(',').map(address))
  let current = peer
  for (const hop of forwarded.split(',').reverse()) {
    if (!trusted.has(current)) break
    const ip = address(hop)
    if (!ip) return peer
    current = ip
  }
  return current
}

const privateNetworks = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8],
  ['169.254.0.0',16], ['172.16.0.0',12], ['192.168.0.0',16], ['224.0.0.0',3],
] as const) privateNetworks.addSubnet(network,prefix)
privateNetworks.addSubnet('::', 96, 'ipv6')
privateNetworks.addSubnet('fc00::', 7, 'ipv6')
privateNetworks.addSubnet('fe80::', 10, 'ipv6')
privateNetworks.addSubnet('ff00::', 8, 'ipv6')

export function publicIp(value: unknown) {
  const ip = typeof value === 'string' && address(value)
  if (!ip || privateNetworks.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4')) return ''
  return ip
}

// Only the local BFF, Nginx and explicitly configured peers can supply client headers.
export function paymentIp(req: PeerRequest, proxies = process.env.CUSTOMER_AUTH_TRUSTED_PROXIES) {
  const trusted = ['127.0.0.1','::1',...(proxies ?? '').split(',')].map(address).filter(Boolean)
  const peer = address(req.socket?.remoteAddress ?? '')
  if (!peer || !trusted.includes(peer)) return publicIp(peer)
  const headers = req.headers ?? {}
  const cf = process.env.TRUST_CF_CONNECTING_IP === 'true' && publicIp(headers['cf-connecting-ip'])
  if (cf) return cf
  const forwarded = accountIp(req, trusted.join(','))
  return (forwarded !== peer && publicIp(forwarded)) || publicIp(headers['x-real-ip']) || ''
}
