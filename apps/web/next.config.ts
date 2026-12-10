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

const privateStorefrontHeaders = [
  ...securityHeaders,
  {
    key: 'X-Robots-Tag',
    value: 'noindex, nofollow',
  },
]

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  outputFileTracingRoot: path.resolve(import.meta.dirname),
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'img.3654u.top',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'img.365d4u.com',
        port: '',
        pathname: '/**',
      },
    ],
  },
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
      {
        source: '/cart',
        headers: privateStorefrontHeaders,
      },
      {
        source: '/cart/:path*',
        headers: privateStorefrontHeaders,
      },
      {
        source: '/checkout',
        headers: privateStorefrontHeaders,
      },
      {
        source: '/checkout/:path*',
        headers: privateStorefrontHeaders,
      },
      {
        source: '/share-collection',
        headers: privateStorefrontHeaders,
      },
    ]
  },
}

export default nextConfig
