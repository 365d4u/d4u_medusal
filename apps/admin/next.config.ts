import path from 'node:path'
import type { NextConfig } from 'next'
import { normalizeBasePath } from './src/lib/base-path'

const basePath = normalizeBasePath(process.env.NEXT_PUBLIC_BASE_PATH)

const securityHeaders = [
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
]

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  ...(basePath ? { basePath } : {}),
  outputFileTracingRoot: path.resolve(import.meta.dirname),
  async headers() {
    return [
      {
        source: '/:path*',
        headers: securityHeaders,
      },
      // Cross-origin form POST must include the admin origin for the Web exchange check.
      // Never send the draft path, query, or a referrer on HTTPS downgrade.
      {
        source: '/preview/landing/:id',
        headers: [{ key: 'Referrer-Policy', value: 'strict-origin' }],
      },
      {
        source: '/preview/category/:id',
        headers: [{ key: 'Referrer-Policy', value: 'strict-origin' }],
      },
    ]
  },
}

export default nextConfig
