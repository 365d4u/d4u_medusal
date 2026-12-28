import type { MetadataRoute } from 'next'
import { EDITORIAL_CANONICAL_ROUTES } from '../content/pages/editorial-routes.ts'
import { fetchSitemapCatalogEntries } from './catalog-api.ts'

export interface SitemapBuildOptions {
  siteUrl?: string
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  timeoutMs?: number
}

export async function buildStorefrontSitemap(
  options: SitemapBuildOptions = {}
): Promise<MetadataRoute.Sitemap> {
  const env = options.env ?? process.env
  const siteUrl = (
    options.siteUrl ||
    env.NEXT_PUBLIC_SITE_URL ||
    env.APP_ORIGIN ||
    'https://www.365d4u.com'
  )
    .trim()
    .replace(/\/+$/, '')

  const entries: MetadataRoute.Sitemap = [
    {
      url: `${siteUrl}/`,
      changeFrequency: 'daily',
      priority: 1.0,
    },
    {
      url: `${siteUrl}/shop`,
      changeFrequency: 'daily',
      priority: 0.9,
    },
    {
      url: `${siteUrl}/customer-says`,
      changeFrequency: 'daily',
      priority: 0.8,
    },
    {
      url: `${siteUrl}/timeline`,
      changeFrequency: 'daily',
      priority: 0.8,
    },
  ]

  for (const route of EDITORIAL_CANONICAL_ROUTES) {
    entries.push({
      url: `${siteUrl}${route.path}`,
      changeFrequency: route.category === 'blog' ? 'monthly' : 'yearly',
      priority: route.category === 'blog' ? 0.65 : 0.5,
    })
  }

  try {
    const dynamicEntries = await fetchSitemapCatalogEntries({
      fetchImpl: options.fetchImpl,
      env,
      timeoutMs: options.timeoutMs ?? 5000,
    })

    const seen = new Set(entries.map((e) => e.url))

    for (const catPath of dynamicEntries.categoryPaths) {
      const url = `${siteUrl}${catPath}`
      if (seen.has(url)) continue
      seen.add(url)
      entries.push({
        url,
        changeFrequency: 'weekly',
        priority: 0.8,
      })
    }

    for (const prod of dynamicEntries.productHandles) {
      const url = `${siteUrl}/product/${encodeURIComponent(prod.handle)}`
      if (seen.has(url)) continue
      seen.add(url)
      entries.push({
        url,
        lastModified: prod.lastModified ? new Date(prod.lastModified) : undefined,
        changeFrequency: 'weekly',
        priority: 0.75,
      })
    }
  } catch {
    // Graceful fallback to static routes when backend is unreachable
  }

  return entries
}
