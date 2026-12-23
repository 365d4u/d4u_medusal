import type { MetadataRoute } from 'next'

export default function robots(): MetadataRoute.Robots {
  const siteUrl = (
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.APP_ORIGIN ||
    'https://www.365d4u.com'
  )
    .trim()
    .replace(/\/+$/, '')

  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [
          '/pay',
          '/payit',
          '/track',
          '/account',
          '/preview/landing',
          '/preview/category',
          '/cart',
          '/checkout',
          '/share-collection',
          '/shop/api',
          '/account/api',
        ],
      },
    ],
    sitemap: `${siteUrl}/sitemap.xml`,
  }
}
