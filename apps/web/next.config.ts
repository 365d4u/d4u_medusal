import path from 'node:path'
import type { NextConfig } from 'next'
import {
  buildLandingPreviewCsp,
  buildStorefrontPreviewCsp,
  resolveAllowedPreviewParentOrigins,
} from './src/lib/preview-orders-path.ts'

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

const privateTrackHeaders = [
  {
    key: 'Referrer-Policy',
    value: 'no-referrer',
  },
  {
    key: 'Cache-Control',
    value: 'private, no-store, max-age=0',
  },
  {
    key: 'X-Robots-Tag',
    value: 'noindex, nofollow',
  },
  {
    key: 'X-Content-Type-Options',
    value: 'nosniff',
  },
]

const landingPreviewHeaders = [
  {
    key: 'Content-Security-Policy',
    value: buildLandingPreviewCsp(),
  },
  {
    key: 'Cache-Control',
    value: 'private, no-store',
  },
  {
    key: 'Referrer-Policy',
    value: 'no-referrer',
  },
  {
    key: 'X-Robots-Tag',
    value: 'noindex, nofollow',
  },
  {
    key: 'X-Content-Type-Options',
    value: 'nosniff',
  },
]

// Scoped exclusively to /account/preview-orders* (buildStorefrontPreviewCsp allows
// only storefront CDN hosts plus Flow studio media host https://img.365d4u.cn).
const storefrontPreviewHeaders = [
  {
    key: 'Content-Security-Policy',
    value: buildStorefrontPreviewCsp(resolveAllowedPreviewParentOrigins()),
  },
  {
    key: 'Cache-Control',
    value: 'private, no-store',
  },
  {
    key: 'Referrer-Policy',
    value: 'no-referrer',
  },
  {
    key: 'X-Robots-Tag',
    value: 'noindex, nofollow',
  },
  {
    key: 'X-Content-Type-Options',
    value: 'nosniff',
  },
]

// Overrides the page preview CSP exclusively on the binary chat media proxy so
// Next.js config headers never clobber the route handler's sandbox media CSP.
const storefrontPreviewChatMediaHeaders = [
  {
    key: 'Content-Security-Policy',
    value: "default-src 'none'; media-src 'self'; sandbox",
  },
  {
    key: 'Cross-Origin-Resource-Policy',
    value: 'same-origin',
  },
  {
    key: 'Cache-Control',
    value: 'private, no-store',
  },
  {
    key: 'Referrer-Policy',
    value: 'no-referrer',
  },
  {
    key: 'X-Robots-Tag',
    value: 'noindex, nofollow',
  },
  {
    key: 'X-Content-Type-Options',
    value: 'nosniff',
  },
]

const nextConfig: NextConfig = {
  reactStrictMode: true,
  env: { NEXT_PUBLIC_META_PIXEL_ID: process.env.NEXT_PUBLIC_META_PIXEL_ID?.trim() || '' },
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
        source: '/payit/:number/:key',
        has: [{ type: 'header', key: 'x-verified-invoice-token', value: '(?<verified>inv_[a-z0-9]{1,11}[.][a-zA-Z0-9_-]{24})' }],
        destination: '/pay/:verified',
      }, {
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
      // Retired semi-custom & fullsemi exact category roots (single-hop HTTP 308, hoisted
      // before Next's trailing-slash redirect in `src/invoice-routes.mjs`). `/semi-custom`
      // (with or without `?type=`/`?subtype=`, including empty `?type=`) and dynamic legacy
      // `*-personalized` / `big-pointer` / nested `semi-custom/*` routes resolve in a single
      // 308 hop via route handlers backed by `custom-taxonomy-map.ts` + live CategoryIndex.
      {
        source: '/product-category/semi-custom',
        destination: '/product-category/high-custom',
        permanent: true,
      },
      {
        source: '/product-category/fullsemi',
        destination: '/product-category/high-custom/ring',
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
        source: '/preview/landing',
        headers: landingPreviewHeaders,
      },
      {
        source: '/preview/landing/:path*',
        headers: landingPreviewHeaders,
      },
      {
        source: '/preview/category',
        headers: landingPreviewHeaders,
      },
      {
        source: '/preview/category/:path*',
        headers: landingPreviewHeaders,
      },
      {
        source: '/account/preview-orders',
        headers: storefrontPreviewHeaders,
      },
      {
        source: '/account/preview-orders/:path*',
        headers: storefrontPreviewHeaders,
      },
      {
        source: '/account/preview-orders/:view/api/chat-history/media',
        headers: storefrontPreviewChatMediaHeaders,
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
        source: '/payment/return',
        headers: privateInvoicePayHeaders,
      },
      {
        source: '/payment/return/:path*',
        headers: privateInvoicePayHeaders,
      },
      {
        source: '/share-collection',
        headers: privateStorefrontHeaders,
      },
      {
        source: '/track',
        headers: privateTrackHeaders,
      },
      {
        source: '/track/:path*',
        headers: privateTrackHeaders,
      },
      {
        source: '/api/track/:path*',
        headers: privateTrackHeaders,
      },
    ]
  },
}

export default nextConfig
