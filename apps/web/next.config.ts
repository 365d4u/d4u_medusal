import path from 'node:path'
import type { NextConfig } from 'next'

const securityHeaders = [
  {
    key: 'Referrer-Policy',
    value: 'no-referrer',
  },
  {
    key: 'Cache-Control',
    value: 'no-store, max-age=0',
  },
  {
    key: 'X-Content-Type-Options',
    value: 'nosniff',
  },
]

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  outputFileTracingRoot: path.resolve(import.meta.dirname),
  async headers() {
    return [
      {
        source: '/pay',
        headers: securityHeaders,
      },
      {
        source: '/pay/:path*',
        headers: securityHeaders,
      },
      {
        source: '/account',
        headers: securityHeaders,
      },
      {
        source: '/account/:path*',
        headers: securityHeaders,
      },
    ]
  },
}

export default nextConfig
