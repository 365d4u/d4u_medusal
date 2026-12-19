import type { MetadataRoute } from 'next'
import { buildStorefrontSitemap } from '@/lib/sitemap-builder'

export const dynamic = 'force-dynamic'

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return buildStorefrontSitemap()
}
