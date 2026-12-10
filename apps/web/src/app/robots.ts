import type { MetadataRoute } from 'next'

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [
          '/pay',
          '/account',
          '/cart',
          '/checkout',
          '/shop/api',
          '/account/api',
        ],
      },
    ],
  }
}
