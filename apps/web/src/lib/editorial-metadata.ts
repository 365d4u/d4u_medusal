import type { Metadata } from 'next'
import {
  DEFAULT_BRAND_OG_IMAGE_ALT,
  DEFAULT_BRAND_OG_IMAGE_URL,
  SITE_NAME,
  SITE_ORIGIN,
} from './seo-metadata.ts'

export { SITE_ORIGIN }

export interface EditorialMetadataInput {
  path: `/${string}`
  title: string
  description: string
  type?: 'website' | 'article'
}

/**
 * Builds consistent Next.js Metadata with canonical URL and OpenGraph fields
 * for all static editorial, policy, brand, process, compliance, and blog pages.
 */
export function buildEditorialMetadata({
  path,
  title,
  description,
  type = 'website',
}: EditorialMetadataInput): Metadata {
  const canonicalUrl = `${SITE_ORIGIN}${path}`
  const socialTitle = `${title} | ${SITE_NAME}`
  const ogImage = {
    url: DEFAULT_BRAND_OG_IMAGE_URL,
    alt: DEFAULT_BRAND_OG_IMAGE_ALT,
  }
  return {
    title,
    description,
    alternates: {
      canonical: canonicalUrl,
    },
    openGraph: {
      title: socialTitle,
      description,
      url: canonicalUrl,
      siteName: SITE_NAME,
      type,
      images: [ogImage],
    },
    twitter: {
      card: 'summary_large_image',
      title: socialTitle,
      description,
      images: [ogImage],
    },
  }
}

/**
 * Safely serializes a JSON-LD object for inline `<script type="application/ld+json">`.
 * Escapes `<`, `>`, `&`, and Unicode line separators so embedded payloads can never
 * break out of the script element or trigger XSS.
 */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}
