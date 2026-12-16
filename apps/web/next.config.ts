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

const googleLoginHeaders = [
  {
    key: 'Referrer-Policy',
    value: 'no-referrer-when-downgrade',
  },
  {
    key: 'Cross-Origin-Opener-Policy',
    value: 'same-origin-allow-popups',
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

const privateInvoicePayHeaders = [
  {
    key: 'Referrer-Policy',
    value: 'no-referrer',
  },
  {
    key: 'Cache-Control',
    value: 'private, no-store',
  },
  {
    key: 'X-Content-Type-Options',
    value: 'nosniff',
  },
  {
    key: 'X-Robots-Tag',
    value: 'noindex, nofollow',
  },
]

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  experimental: {
    adapterPath: path.resolve(import.meta.dirname, 'src/invoice-routes.mjs'),
  },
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
  async rewrites() {
    // Middleware identifies gateway POSTs. A route handler can emit a relative
    // Location even when Next is bound to a private reverse-proxy address.
    return {
      beforeFiles: [{
        source: '/pay/:token',
        has: [{ type: 'header', key: 'x-invoice-redirect', value: '1' }],
        destination: '/pay/api/invoices/:token/return',
      }],
    }
  },
  async redirects() {
    return [
      {
        source: '/shipping-policy2',
        destination: '/shipping-policy',
        permanent: true,
      },
      {
        source: '/shipping-policy-page',
        destination: '/shipping-policy',
        permanent: true,
      },
      {
        source: '/paint-your-glory-with-canvas-champion-ri',
        destination: '/paint-your-glory-with-canvas-champion-rings',
        permanent: true,
      },
      {
        source: '/search-page',
        destination: '/search',
        permanent: true,
      },
      {
        source: '/flash-sale',
        destination: '/shop?feed=flash',
        permanent: true,
      },
      {
        source: '/live-sale',
        destination: '/shop?feed=live',
        permanent: true,
      },
      // Legacy and intuitive customer authentication / account aliases (HTTP 308)
      {
        source: '/login',
        destination: '/account/login',
        permanent: true,
      },
      {
        source: '/register',
        destination: '/account/login',
        permanent: true,
      },
      {
        source: '/account/register',
        destination: '/account/login',
        permanent: true,
      },
      {
        source: '/my-account',
        destination: '/account',
        permanent: true,
      },
      {
        source: '/forgot-password',
        destination: '/account/login?mode=reset',
        permanent: true,
      },
      {
        source: '/account/forgot-password',
        destination: '/account/login?mode=reset',
        permanent: true,
      },
      {
        source: '/reset-password',
        destination: '/account/login?mode=reset',
        permanent: true,
      },
      {
        source: '/account/reset-password',
        destination: '/account/login?mode=reset',
        permanent: true,
      },
      {
        source: '/account/security',
        destination: '/account/profile',
        permanent: true,
      },
      {
        source: '/wishlist',
        destination: '/account/wishlist',
        permanent: true,
      },
      // Retired semi-custom & legacy personalized taxonomy (single-hop HTTP 308)
      {
        source: '/semi-custom',
        missing: [
          { type: 'query', key: 'type' },
          { type: 'query', key: 'subtype' },
        ],
        destination: '/product-category/high-custom',
        permanent: true,
      },
      {
        source: '/product-category/semi-custom',
        destination: '/product-category/high-custom',
        permanent: true,
      },
      {
        source: '/product-category/semi-custom/others-pendant',
        destination: '/product-category/high-custom/pendant',
        permanent: true,
      },
      {
        source: '/product-category/semi-custom/fullsemi',
        destination: '/product-category/high-custom/ring',
        permanent: true,
      },
      {
        source: '/product-category/semi-custom/:slug([a-z0-9-]+)-personalized',
        destination: '/product-category/high-custom/:slug',
        permanent: true,
      },
      {
        source: '/product-category/semi-custom/:slug([a-z0-9-]+)',
        destination: '/product-category/high-custom/:slug',
        permanent: true,
      },
      {
        source: '/product-category/fullsemi',
        destination: '/product-category/high-custom/ring',
        permanent: true,
      },
      {
        source: '/product-category/others-pendant',
        destination: '/product-category/high-custom/pendant',
        permanent: true,
      },
      {
        source: '/product-category/high-custom/others-pendant',
        destination: '/product-category/high-custom/pendant',
        permanent: true,
      },
      {
        source: '/product-category/:slug([a-z0-9-]+)-personalized',
        destination: '/product-category/high-custom/:slug',
        permanent: true,
      },
      {
        source: '/product-category/high-custom/:slug([a-z0-9-]+)-personalized',
        destination: '/product-category/high-custom/:slug',
        permanent: true,
      },
    ]
  },
  // Global Content-Security-Policy is managed at the edge (Nginx / Cloudflare) so
  // Next.js never conflicts with PayPal, Oceanpayment, R2 CDN, or Google Sign-In.
  // When enabling GA4 / Clarity at the edge, append only the minimal origins returned
  // by `buildAnalyticsCspDirectives(env)` in `src/lib/tracking/adapters.ts` (zero
  // extra origins when disabled, zero bare `*` wildcards).
  async headers() {
    return [
      {
        source: '/pay',
        headers: privateInvoicePayHeaders,
      },
      {
        source: '/pay/:path*',
        headers: privateInvoicePayHeaders,
      },
      {
        source: '/payit/:path*',
        headers: privateInvoicePayHeaders,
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
        source: '/account/login',
        headers: googleLoginHeaders,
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
        source: '/checkout/order-pay/:path*',
        headers: privateInvoicePayHeaders,
      },
      {
        source: '/share-collection',
        headers: privateStorefrontHeaders,
      },
    ]
  },
}

export default nextConfig
