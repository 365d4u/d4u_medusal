import type { Metadata } from 'next'

export const SITE_ORIGIN = 'https://www.365d4u.com'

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
  return {
    title,
    description,
    alternates: {
      canonical: canonicalUrl,
    },
    openGraph: {
      title: `${title} | 365D4U`,
      description,
      url: canonicalUrl,
      siteName: '365D4U',
      type,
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
