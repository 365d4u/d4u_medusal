import { headers } from 'next/headers'
import { resolveAllowedPreviewParentOrigins } from './preview-orders-path'

function isLoopbackHostHeader(value: string | null): boolean {
  if (!value) return false
  const first = value.split(',')[0]?.trim().toLowerCase() ?? ''
  if (!first) return false
  const hostname = first.startsWith('[')
    ? first.slice(0, first.indexOf(']') + 1)
    : first.split(':')[0] ?? ''
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]'
  )
}

export async function resolveServerPreviewAllowedParentOrigins(): Promise<string[]> {
  const reqHeaders = await headers()
  const host = reqHeaders.get('host')
  const forwardedHost = reqHeaders.get('x-forwarded-host')
  const forwardedProto = reqHeaders
    .get('x-forwarded-proto')
    ?.split(',')[0]
    ?.trim()
    .toLowerCase()

  const isLoopback =
    isLoopbackHostHeader(host) &&
    (!forwardedHost || isLoopbackHostHeader(forwardedHost)) &&
    (!forwardedProto || forwardedProto === 'http')

  return resolveAllowedPreviewParentOrigins({
    allowLoopbackOverride:
      isLoopback && process.env.ALLOW_LOCAL_HTTP_AUTH_COOKIES === '1',
  })
}
