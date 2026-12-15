import { SITE_BRAND_ASSETS } from '@/lib/site-assets'

export type BrandLogoTone = 'dark' | 'light'

export const BRAND_LOGO_ASSETS: Record<BrandLogoTone, string> = {
  dark: SITE_BRAND_ASSETS.logoDark,
  light: SITE_BRAND_ASSETS.logoLight,
} as const

export const BRAND_LOGO_INTRINSIC_SIZE = {
  width: 512,
  height: 467,
} as const

export interface BrandLogoProps {
  tone?: BrandLogoTone
  alt?: string
  className?: string
  priority?: boolean
}

/**
 * Official 365D4U high-resolution transparent brand mark derived directly from
 * the master 1024x1024 studio asset:
 * - `tone="dark"`: pure `#111111` strokes on transparent (for light surfaces like SiteHeader)
 * - `tone="light"`: pure `#FFFFFF` strokes on transparent (for obsidian surfaces like /account/login)
 */
export function BrandLogo({
  tone = 'dark',
  alt = '365D4U',
  className = 'h-[40px]',
  priority = true,
}: BrandLogoProps) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={BRAND_LOGO_ASSETS[tone]}
      alt={alt}
      width={BRAND_LOGO_INTRINSIC_SIZE.width}
      height={BRAND_LOGO_INTRINSIC_SIZE.height}
      loading={priority ? 'eager' : 'lazy'}
      fetchPriority={priority ? 'high' : undefined}
      decoding="async"
      className={`block w-auto object-contain select-none ${className}`.trim()}
    />
  )
}
