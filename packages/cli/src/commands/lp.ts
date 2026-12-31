import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import {
  LP_BLOCK_CATALOG,
  LP_BLOCK_TYPES,
  LP_PAGE_SCHEMA_VERSION,
  LP_RESERVED_SLUGS,
  LP_SLUG_RE,
  isSafeLpMediaUrl,
  isSafeLpVideoUrl,
  lpPageSchema,
  validateLpPageConfig,
  type LpPageConfig,
} from '../../../contracts/src/lp-blocks'
import { output } from '../runtime'

export const lpFlags: Record<string, string[]> = {
  'lp list': [],
  'lp blocks': [],
  'lp compose': ['preset'],
  'lp block scaffold': [],
  'lp scaffold': ['template'],
  'lp check': ['static-only'],
  'lp preview': ['dry-run', 'static-only'],
  'lp publish': ['confirm', 'static-only'],
  'lp rollback': ['to', 'confirm'],
}

export class LpCommandError extends Error {
  constructor(readonly code: string, message: string, readonly details: Record<string, unknown> = {}) {
    super(message)
  }
}

export interface LpGuardrailViolation {
  code:
    | 'MUST_USE_LP_BASE_LAYOUT'
    | 'RAW_THIRD_PARTY_PIXEL_FORBIDDEN'
    | 'HARDCODED_SECRET_FORBIDDEN'
    | 'BACKDROP_BLUR_FORBIDDEN'
    | 'FIXED_BOTTOM_BAR_FORBIDDEN'
    | 'INVALID_CTA_LINK'
    | 'INVALID_VIDEO_URL'
    | 'VENDOR_WORD_IN_COPY'
    | 'INVALID_LP_PAGE_SCHEMA'
  file: string
  line?: number
  path?: string
  message: string
}

const TEMPLATES = new Set(['custom-jewelry', 'pinterest-lookbook'])
const COMPOSE_PRESETS = new Set(['custom-jewelry', 'pinterest-lookbook', 'blank'])
const BLOCK_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const REF_RE = /^[a-zA-Z0-9._/@~^][a-zA-Z0-9._/@~^-]{0,127}$/
const SITE = 'https://www.365d4u.com'
const PREVIEW_HOST = process.env.D4U_LP_PREVIEW_HOST?.trim() || 'd4u-lp.team-gpt.workers.dev'

function resolveLpDir(): string {
  const envDir = process.env.D4U_LP_DIR?.trim()
  if (envDir) {
    const dir = resolve(envDir)
    if (!existsSync(dir)) throw new LpCommandError('LP_DIR_NOT_FOUND', 'D4U_LP_DIR not found: ' + dir)
    return dir
  }
  let cur = process.cwd()
  for (let i = 0; i < 8; i++) {
    const nested = join(cur, 'apps', 'lp')
    if (existsSync(join(nested, 'astro.config.mjs')) || existsSync(join(nested, 'src', 'pages'))) return nested
    if (existsSync(join(cur, 'astro.config.mjs')) && existsSync(join(cur, 'src', 'pages'))) return cur
    const parent = dirname(cur)
    if (parent === cur) break
    cur = parent
  }
  throw new LpCommandError('LP_DIR_NOT_FOUND', 'Cannot locate apps/lp. Run from repo root or set D4U_LP_DIR.')
}

function validateSlug(raw?: string): string {
  if (!raw || !LP_SLUG_RE.test(raw)) {
    throw new LpCommandError('INVALID_SLUG', `Invalid slug "${raw ?? ''}". Must match ^[a-z0-9]+(?:-[a-z0-9]+)*$`)
  }
  if (LP_RESERVED_SLUGS.has(raw)) {
    throw new LpCommandError('RESERVED_SLUG', `Reserved slug "${raw}"`)
  }
  return raw
}

function validateBlockId(raw?: string): string {
  if (!raw || !BLOCK_ID_RE.test(raw) || raw.length > 48) {
    throw new LpCommandError(
      'INVALID_BLOCK_ID',
      `Invalid block ID "${raw ?? ''}". Use lowercase kebab-case (e.g. "atelier-video-reel").`,
    )
  }
  if ((LP_BLOCK_TYPES as readonly string[]).includes(raw)) {
    throw new LpCommandError('BLOCK_EXISTS', `Block "${raw}" is already registered in standard LP blocks.`)
  }
  return raw
}

const toTitle = (slug: string) =>
  slug
    .split('-')
    .map((s) => (s ? s[0]!.toUpperCase() + s.slice(1) : ''))
    .join(' ')

const toPascal = (slug: string) =>
  slug
    .split('-')
    .map((s) => (s ? s[0]!.toUpperCase() + s.slice(1) : ''))
    .join('')

const toCamel = (slug: string) => {
  const pascal = toPascal(slug)
  return pascal ? pascal[0]!.toLowerCase() + pascal.slice(1) : slug
}

const previewBranch = (slug: string) => `lp-preview/${slug}`
const previewUrl = (slug: string) => {
  const alias = `lp-preview-${slug}`.slice(0, 48).replace(/-+$/, '')
  return PREVIEW_HOST.endsWith('.workers.dev')
    ? `https://${alias}-${PREVIEW_HOST}/lp/${slug}?preview=1`
    : `https://${alias}.${PREVIEW_HOST}/lp/${slug}?preview=1`
}
const extractProp = (src: string, prop: string) =>
  src.match(new RegExp(`<LpBaseLayout[\\s\\S]*?\\b${prop}=["']([^"']*)["']`))?.[1]?.trim() ?? ''

function walk(dir: string, exts: readonly string[]): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) out.push(...walk(p, exts))
    else if (exts.some((ext) => e.name.endsWith(ext))) out.push(p)
  }
  return out.sort()
}

function listPages(lpDir: string) {
  const pagesDir = join(lpDir, 'src', 'pages')
  const jsonDir = join(lpDir, 'src', 'content', 'pages')
  const bySlug = new Map<
    string,
    {
      slug: string
      title: string
      description: string
      og_image: string | null
      canonical_path: string
      canonical_url: string
      file: string
      source: 'json' | 'astro'
      header_mode: string
      block_count: number | null
      uses_base_layout: boolean
    }
  >()

  for (const file of walk(jsonDir, ['.json'])) {
    const fileSlug = relative(jsonDir, file).replaceAll('\\', '/').replace(/\.json$/, '')
    if (!fileSlug || fileSlug.startsWith('_')) continue
    let parsed: LpPageConfig | null = null
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8'))
      const check = validateLpPageConfig(raw)
      if (check.ok) parsed = check.data
    } catch {
      parsed = null
    }
    const slug = parsed?.slug ?? fileSlug
    bySlug.set(slug, {
      slug,
      title: parsed?.title ?? slug,
      description: parsed?.description ?? '',
      og_image: parsed?.ogImage ?? null,
      canonical_path: `/lp/${slug}`,
      canonical_url: `${SITE}/lp/${slug}`,
      file: relative(lpDir, file).replaceAll('\\', '/'),
      source: 'json',
      header_mode: parsed?.shell.headerMode ?? 'minimal',
      block_count: parsed?.blocks.length ?? null,
      uses_base_layout: true,
    })
  }

  for (const file of walk(pagesDir, ['.astro'])) {
    const slug = relative(pagesDir, file).replaceAll('\\', '/').replace(/\.astro$/, '')
    if (slug === 'index' || slug === '404' || slug === '[slug]' || slug.startsWith('_')) continue
    const src = readFileSync(file, 'utf8')
    bySlug.set(slug, {
      slug,
      title: extractProp(src, 'title') || slug,
      description: extractProp(src, 'description'),
      og_image: extractProp(src, 'ogImage') || null,
      canonical_path: `/lp/${slug}`,
      canonical_url: `${SITE}/lp/${slug}`,
      file: relative(lpDir, file).replaceAll('\\', '/'),
      source: 'astro',
      header_mode: extractProp(src, 'headerMode') || 'minimal',
      block_count: null,
      uses_base_layout:
        /import\s+LpBaseLayout\s+from\s+['"][^'"]*LpBaseLayout\.astro['"]/.test(src) &&
        /<LpBaseLayout\b/.test(src) &&
        /<\/LpBaseLayout>/.test(src),
    })
  }

  return [...bySlug.values()].sort((a, b) => a.slug.localeCompare(b.slug))
}

function composePresetPage(
  slug: string,
  preset: 'custom-jewelry' | 'pinterest-lookbook' | 'blank',
): LpPageConfig {
  const title = toTitle(slug)
  const ctaPrefix = slug.replaceAll('-', '_')

  if (preset === 'blank') {
    return lpPageSchema.parse({
      schemaVersion: LP_PAGE_SCHEMA_VERSION,
      slug,
      title: `${title} — 365D4U Bespoke Fine Jewelry`,
      description: `Bespoke ${title} crafted to order in hallmarked 14K/18K solid gold and VVS stones by 365D4U.`,
      ogImage: '/lp/images/pendant-hero.svg',
      shell: {
        headerMode: 'minimal',
        headerTagline: 'High Custom Fine Jewelry Atelier · 48h 3D CAD',
        headerCtaLabel: 'Start Inquiry',
        headerCtaHref: `/contact?intent=${slug}`,
        showMessageUs: true,
      },
      blocks: [
        {
          type: 'hero',
          variant: 'minimal-center',
          eyebrow: '365D4U High Custom Atelier',
          headline: title,
          subheadline:
            'Crafted to order in hallmarked 14K/18K solid gold with 48-hour 3D CAD approval and insured worldwide delivery.',
          primaryCta: {
            label: 'Start Custom Commission',
            href: '/product-category/high-custom',
            ctaId: `${ctaPrefix}_hero_primary`,
            event: 'lead',
            placement: 'pdp_custom_cta',
            trackId: 'lp_primary_cta',
          },
          secondaryCta: {
            label: 'Consult Our Atelier',
            href: `/contact?intent=${slug}`,
            ctaId: `${ctaPrefix}_hero_contact`,
            event: 'contact',
            placement: 'contact_page',
            channel: 'email',
            trackId: 'lp_secondary_cta',
          },
        },
        {
          type: 'closing-cta',
          variant: 'ivory-minimal',
          eyebrow: 'Private Atelier Concierge',
          title: `Begin Your ${title} Brief Today.`,
          subtitle: 'Share your sketch, photo, or idea for a complimentary 48-hour 3D CAD consultation.',
          primaryCta: {
            label: 'Start Custom Brief',
            href: '/product-category/high-custom',
            ctaId: `${ctaPrefix}_closing_primary`,
            event: 'lead',
            placement: 'pdp_custom_cta',
            trackId: 'lp_primary_cta',
          },
        },
      ],
    })
  }

  if (preset === 'pinterest-lookbook') {
    return lpPageSchema.parse({
      schemaVersion: LP_PAGE_SCHEMA_VERSION,
      slug,
      title: `${title} Lookbook — Bespoke Solid Gold & VVS Editions`,
      description: `Explore 365D4U made-to-measure ${title} in 14K/18K solid gold and VVS stones with 48-hour 3D CAD approval.`,
      ogImage: '/lp/images/ring-hero.svg',
      shell: {
        headerMode: 'standard',
        showMessageUs: true,
      },
      blocks: [
        {
          type: 'hero',
          variant: 'editorial-split',
          eyebrow: '365D4U Visual Lookbook',
          badgeStyle: 'eyebrow',
          headline: `${title} Shaped Around Your Story.`,
          subheadline:
            'Individually modeled in photoreal 3D CAD and hand-finished in hallmarked 14K/18K solid gold with insured worldwide delivery.',
          primaryCta: {
            label: 'Design Your Piece',
            href: '/product-category/high-custom',
            ctaId: `${ctaPrefix}_hero_primary`,
            event: 'lead',
            placement: 'pdp_custom_cta',
            trackId: 'lp_primary_cta',
          },
          secondaryCta: {
            label: 'Browse Visual Archive',
            href: '#lookbook-gallery',
            trackId: 'lp_secondary_cta',
          },
          highlights: [
            { value: '48h CAD', label: 'Before casting' },
            { value: '585 / 750', label: 'Solid gold purity' },
            { value: 'Insured', label: 'Global courier' },
          ],
          media: {
            src: '/lp/images/ring-hero.svg',
            alt: `365D4U ${title} editorial plate`,
            width: 720,
            height: 900,
            darkFrame: true,
            trackId: 'lp_video_player',
          },
        },
        {
          id: 'lookbook-gallery',
          type: 'media-gallery',
          variant: 'filterable-lookbook',
          eyebrow: 'Curated Archive',
          title: 'Save a Silhouette. Make Every Detail Yours.',
          subtitle: 'Personalize metal purity, engraving, stone cut, and proportions before casting.',
          enableFilters: true,
          countUnitLabel: 'bespoke silhouettes',
          filters: [
            { id: 'all', label: 'All Styles' },
            { id: 'signature', label: 'Signature' },
            { id: 'pave', label: 'Pavé' },
          ],
          items: [
            {
              id: `${ctaPrefix}_study_1`,
              category: 'signature',
              categoryLabel: 'Signature',
              title: `${title} — Study 01`,
              caption: 'Deep-sculpted architectural silhouette crafted in solid gold.',
              metaPrimary: '14K Solid Yellow Gold',
              metaSecondary: 'Custom proportion',
              priceLabel: 'From $1,290',
              imageUrl: '/lp/images/ring-signet.svg',
              href: '/product-category/high-custom',
              ctaLabel: 'Customize',
              ctaId: `${ctaPrefix}_card_1`,
              ctaEvent: 'lead',
              tall: true,
            },
            {
              id: `${ctaPrefix}_study_2`,
              category: 'pave',
              categoryLabel: 'Pavé',
              title: `${title} — Study 02`,
              caption: 'Precision-calibrated VVS stones set low for everyday wear.',
              metaPrimary: '18K Solid White Gold',
              metaSecondary: 'Hand-set micro-pavé',
              priceLabel: 'From $1,850',
              imageUrl: '/lp/images/ring-eternity.svg',
              href: '/product-category/high-custom',
              ctaLabel: 'Customize',
              ctaId: `${ctaPrefix}_card_2`,
              ctaEvent: 'lead',
              tall: false,
            },
            {
              id: `${ctaPrefix}_study_3`,
              category: 'signature',
              categoryLabel: 'Signature',
              title: `${title} — Study 03`,
              caption: 'Two-tone heirloom finish with custom side relief engraving.',
              metaPrimary: '14K Two-Tone Gold',
              metaSecondary: 'Bespoke emblem',
              priceLabel: 'From $2,150',
              imageUrl: '/lp/images/ring-legacy.svg',
              href: '/product-category/high-custom',
              ctaLabel: 'Customize',
              ctaId: `${ctaPrefix}_card_3`,
              ctaEvent: 'lead',
              tall: true,
            },
          ],
        },
        {
          type: 'material-compare',
          variant: 'comparison-table',
          eyebrow: 'Material Guide',
          title: 'Compare Bespoke Precious Metals',
          items: [
            {
              name: '18K Solid Gold (750)',
              featured: false,
              specs: [
                { label: 'Alloy Purity', value: '75.0% pure gold' },
                { label: 'Finish', value: 'Deep saturated luxury luster' },
                { label: 'Best For', value: 'Milestone heirloom commissions' },
              ],
              startingPrice: 'From $1,640',
              cta: {
                label: 'Request Sample Quote',
                href: `/contact?intent=${slug}&metal=18K`,
                ctaId: `${ctaPrefix}_metal_18k`,
                event: 'lead',
                placement: 'pdp_custom_quote',
              },
            },
            {
              name: '14K Solid Gold (585)',
              badge: 'Most Chosen',
              featured: true,
              specs: [
                { label: 'Alloy Purity', value: '58.5% pure gold' },
                { label: 'Finish', value: 'Balanced brilliance & daily scratch resistance' },
                { label: 'Best For', value: 'Everyday bespoke pieces & micro-pavé' },
              ],
              startingPrice: 'From $1,290',
              cta: {
                label: 'Request Sample Quote',
                href: `/contact?intent=${slug}&metal=14K`,
                ctaId: `${ctaPrefix}_metal_14k`,
                event: 'lead',
                placement: 'pdp_custom_quote',
              },
            },
            {
              name: '925 Sterling Silver',
              featured: false,
              specs: [
                { label: 'Alloy Purity', value: '92.5% fine silver' },
                { label: 'Finish', value: 'Mirror rhodium or heavy 18K vermeil' },
                { label: 'Best For', value: 'Sculptural prototypes & accessible entry' },
              ],
              startingPrice: 'From $580',
              cta: {
                label: 'Request Sample Quote',
                href: `/contact?intent=${slug}&metal=925`,
                ctaId: `${ctaPrefix}_metal_925`,
                event: 'lead',
                placement: 'pdp_custom_quote',
              },
            },
          ],
        },
        {
          type: 'closing-cta',
          variant: 'ivory-minimal',
          eyebrow: 'One-on-One Concierge',
          title: 'Bring Your Inspiration Board. We Will Sculpt the Piece.',
          subtitle: 'Share any reference photo or sketch with our bench jewelers for a complimentary 3D check.',
          primaryCta: {
            label: 'Start Custom Brief',
            href: '/product-category/high-custom',
            ctaId: `${ctaPrefix}_closing_primary`,
            event: 'lead',
            placement: 'pdp_custom_cta',
            trackId: 'lp_primary_cta',
          },
          secondaryCta: {
            label: 'Send Your Inspiration',
            href: `/contact?intent=${slug}`,
            ctaId: `${ctaPrefix}_closing_contact`,
            event: 'contact',
            placement: 'contact_page',
            channel: 'email',
            trackId: 'lp_secondary_cta',
          },
        },
      ],
    })
  }

  // Default: custom-jewelry full conversion funnel
  return lpPageSchema.parse({
    schemaVersion: LP_PAGE_SCHEMA_VERSION,
    slug,
    title: `${title} — Custom Solid Gold & VVS Fine Jewelry`,
    description: `Turn your sketch or concept into bespoke ${title} in 14K/18K solid gold with 48-hour 3D CAD rendering and insured worldwide delivery.`,
    ogImage: '/lp/images/pendant-hero.svg',
    shell: {
      headerMode: 'minimal',
      headerTagline: 'High Custom Fine Jewelry Atelier · 48h 3D CAD',
      headerCtaLabel: 'Start Inquiry',
      headerCtaHref: `/contact?intent=${slug}`,
      showMessageUs: true,
    },
    blocks: [
      {
        type: 'hero',
        variant: 'editorial-split',
        eyebrow: '365D4U High Custom Atelier',
        badgeStyle: 'pill',
        headline: `${title}. Crafted in Solid Gold & VVS Fire.`,
        subheadline:
          'Approve every millimeter in photoreal 3D CAD within 48 hours before our master jewelers cast and hand-set a single stone.',
        primaryCta: {
          label: 'Start Your Custom Order',
          href: '/product-category/high-custom',
          ctaId: `${ctaPrefix}_hero_primary`,
          event: 'lead',
          placement: 'pdp_custom_cta',
          trackId: 'lp_primary_cta',
        },
        secondaryCta: {
          label: 'Consult a Master Jeweler',
          href: `/contact?intent=${slug}`,
          ctaId: `${ctaPrefix}_hero_consult`,
          event: 'contact',
          placement: 'pdp_custom_quote',
          channel: 'email',
          trackId: 'lp_secondary_cta',
        },
        footnote: 'No obligation on concept review · Hallmarked 14K / 18K Solid Gold · Insured Courier',
        media: {
          src: '/lp/images/pendant-hero.svg',
          alt: `365D4U ${title} custom jewelry CAD showcase`,
          width: 800,
          height: 920,
          darkFrame: false,
          trackId: 'lp_video_player',
        },
      },
      {
        type: 'trust-bar',
        variant: 'inline-metrics',
        items: [
          { value: '48 Hours', label: 'First 3D CAD render turnaround' },
          { value: '100%', label: 'Hand-set micro-pavé under microscope' },
          { value: '585 / 750', label: 'Hallmarked 14K & 18K solid gold' },
          { value: '12–20 Days', label: 'Insured worldwide studio delivery' },
        ],
      },
      {
        type: 'process-steps',
        variant: 'four-step-grid',
        eyebrow: 'The Bespoke Workflow',
        title: 'Four Transparent Stages. Zero Guesswork.',
        steps: [
          {
            step: '01',
            title: 'Concept & Sketch',
            summary: 'Share your reference photo, logo, or sketch. Our designers confirm proportion and metal options within 24 hours.',
          },
          {
            step: '02',
            title: '3D CAD Approval',
            summary: 'Review photoreal 3D angles with exact millimeter dimensions and stone counts until you sign off.',
          },
          {
            step: '03',
            title: 'Master Casting & Setting',
            summary: 'Cast in hallmarked 14K/18K solid gold or 925 silver and hand-set under microscope.',
          },
          {
            step: '04',
            title: 'Insured Delivery',
            summary: 'Dispatched with macro QC photos, XRF verification, and fully insured express delivery.',
          },
        ],
      },
      {
        type: 'media-gallery',
        variant: 'masonry-showcase',
        eyebrow: 'Recent Atelier Commissions',
        title: 'Engineered to Catch Every Angle of Light',
        headerCta: {
          label: 'View All Custom Works',
          href: '/product-category/high-custom',
          ctaId: `${ctaPrefix}_gallery_all`,
          event: 'view_item',
          placement: 'pdp_custom_cta',
          trackId: 'lp_secondary_cta',
        },
        items: [
          {
            id: `${ctaPrefix}_edition_1`,
            title: `${title} — Crest Edition`,
            caption: 'Hand-engraved multi-level relief with micro-pavé halo.',
            metaPrimary: '14K Solid Yellow Gold',
            metaSecondary: 'D-Color VVS Moissanite',
            priceLabel: 'From $1,680',
            imageUrl: '/lp/images/pendant-crest.svg',
            href: '/product-category/high-custom',
            ctaLabel: 'Commission Similar',
            ctaId: `${ctaPrefix}_card_1`,
            ctaEvent: 'view_item',
          },
          {
            id: `${ctaPrefix}_edition_2`,
            title: `${title} — Monogram Edition`,
            caption: 'Architectural two-tone letterform with hidden custom bail.',
            metaPrimary: '18K Solid White & Yellow Gold',
            metaSecondary: 'VVS Lab-Grown Diamond',
            priceLabel: 'From $2,450',
            imageUrl: '/lp/images/pendant-monogram.svg',
            href: '/product-category/high-custom',
            ctaLabel: 'Commission Similar',
            ctaId: `${ctaPrefix}_card_2`,
            ctaEvent: 'view_item',
          },
          {
            id: `${ctaPrefix}_edition_3`,
            title: `${title} — Portrait Edition`,
            caption: 'Laser-sculpted bas-relief bordered in calibrated baguette cuts.',
            metaPrimary: '925 Sterling Silver / 14K Gold',
            metaSecondary: 'Baguette & Round VVS',
            priceLabel: 'From $890',
            imageUrl: '/lp/images/pendant-portrait.svg',
            href: '/product-category/high-custom',
            ctaLabel: 'Commission Similar',
            ctaId: `${ctaPrefix}_card_3`,
            ctaEvent: 'view_item',
          },
        ],
      },
      {
        type: 'faq-accordion',
        variant: 'clean-divider',
        trackId: 'lp_faq_section',
        eyebrow: 'Bespoke Questions',
        title: 'Before You Commission Your Piece',
        items: [
          {
            question: 'How does the 3D CAD approval work before casting?',
            answer:
              'Within 48 hours of receiving your sketch or photo, our bench modelers send multi-angle 3D renders showing exact dimensions and stone layout. Production never begins until you sign off.',
          },
          {
            question: 'Are precious metals hallmarked and stones verified?',
            answer:
              'Every 14K (585) and 18K (750) solid gold piece is hallmarked and XRF-verified prior to dispatch, with insured express courier tracking worldwide.',
          },
        ],
      },
      {
        type: 'closing-cta',
        variant: 'obsidian-atelier',
        eyebrow: 'Private Custom Commission',
        title: 'Send Your Concept Today. Review Your 3D Render in 48 Hours.',
        subtitle:
          'Speak directly with a 365D4U studio specialist to lock metal purity, stone layout, and delivery timeline.',
        primaryCta: {
          label: 'Start Custom Order',
          href: '/product-category/high-custom',
          ctaId: `${ctaPrefix}_footer_primary`,
          event: 'lead',
          placement: 'pdp_custom_cta',
          trackId: 'lp_primary_cta',
        },
        secondaryCta: {
          label: 'Message Our Atelier',
          href: `/contact?intent=${slug}`,
          ctaId: `${ctaPrefix}_footer_contact`,
          event: 'contact',
          placement: 'contact_page',
          channel: 'email',
          trackId: 'lp_secondary_cta',
        },
      },
    ],
  })
}

function scaffoldBlockFiles(lpDir: string, blockId: string) {
  const blockDir = join(lpDir, 'src', 'blocks', blockId)
  if (existsSync(blockDir)) {
    throw new LpCommandError('BLOCK_DIR_EXISTS', `Block directory already exists: ${relative(lpDir, blockDir)}`)
  }
  const pascal = toPascal(blockId)
  const camel = toCamel(blockId)
  const trackId = `lp_${blockId.replaceAll('-', '_')}`

  const schemaContent = `import * as z from 'zod'

/**
 * Schema snippet for "${blockId}".
 * Merge into packages/contracts/src/lp-blocks.ts:
 * 1. Add '${blockId}' to LP_BLOCK_TYPES and LP_BLOCK_VARIANTS
 * 2. Add a catalog entry in LP_BLOCK_CATALOG
 * 3. Add ${camel}BlockSchema to lpBlockSchema discriminatedUnion
 * 4. Run: npm --prefix apps/backend run sync:shared && npm --prefix apps/backend run check:shared
 */
export const ${camel}Variants = ['editorial', 'compact'] as const

export const ${camel}BlockSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/).optional(),
  trackId: z.string().regex(/^[a-z][a-z0-9_-]{2,63}$/).optional(),
  surface: z.enum(['white', 'stone', 'obsidian']).optional(),
  type: z.literal('${blockId}'),
  variant: z.enum(${camel}Variants).default('editorial'),
  eyebrow: z.string().trim().min(1).max(80).optional(),
  title: z.string().trim().min(1).max(140),
  subtitle: z.string().trim().min(1).max(320).optional(),
})

export type Lp${pascal}Block = z.infer<typeof ${camel}BlockSchema>
`

  const astroContent = `---
import type { Lp${pascal}Block } from './schema'

export interface Props {
  block: Lp${pascal}Block
}

const { block } = Astro.props
const variant = block.variant ?? 'editorial'
const trackId = block.trackId ?? '${trackId}'
const bgClass = block.surface === 'stone' ? 'bg-[#F7F6F3]' : 'bg-[#FFFFFF]'
---

<section
  id={block.id}
  data-lp-block="${blockId}"
  data-lp-variant={variant}
  data-track-id={trackId}
  class={\`w-full \${bgClass} py-16 sm:py-20 border-b border-[#E7E2DA]\`}
>
  <div class="mx-auto max-w-[1240px] px-4 sm:px-6 lg:px-8 space-y-6">
    <div class="max-w-2xl space-y-2">
      {block.eyebrow && (
        <p class="m-0 text-[12px] font-semibold uppercase tracking-[0.14em] text-[#8A6C34]">
          {block.eyebrow}
        </p>
      )}
      <h2 class="m-0 text-[28px] sm:text-[36px] font-semibold leading-tight text-[#0B0B0B]">
        {block.title}
      </h2>
      {block.subtitle && (
        <p class="m-0 text-[14.5px] leading-relaxed text-[#555555]">
          {block.subtitle}
        </p>
      )}
    </div>

    <div class="rounded-xl border border-[#E7E2DA] bg-[#F7F6F3] p-6 sm:p-8 text-[14px] text-[#555555]">
      Replace this placeholder with the ${blockId} ({variant}) high-custom layout using locked brand tokens.
    </div>
  </div>
</section>
`

  const previewContent = `import type { Lp${pascal}Block } from './schema'

export const ${camel}Previews: Record<Lp${pascal}Block['variant'], Lp${pascal}Block> = {
  editorial: {
    type: '${blockId}',
    variant: 'editorial',
    eyebrow: '365D4U Atelier',
    title: '${toTitle(blockId)} Editorial Preview',
    subtitle: 'Replace with representative atelier copy for the visual block catalog.',
  },
  compact: {
    type: '${blockId}',
    variant: 'compact',
    eyebrow: '365D4U Atelier',
    title: '${toTitle(blockId)} Compact Preview',
    subtitle: 'Compact layout variant for focused conversion flows.',
  },
}
`

  mkdirSync(blockDir, { recursive: true })
  const schemaPath = join(blockDir, 'schema.ts')
  const astroPath = join(blockDir, `${pascal}Block.astro`)
  const previewPath = join(blockDir, 'preview.ts')
  writeFileSync(schemaPath, schemaContent, 'utf8')
  writeFileSync(astroPath, astroContent, 'utf8')
  writeFileSync(previewPath, previewContent, 'utf8')

  return {
    created: true,
    block_id: blockId,
    component_name: `${pascal}Block`,
    default_track_id: trackId,
    files: [
      relative(lpDir, schemaPath).replaceAll('\\', '/'),
      relative(lpDir, astroPath).replaceAll('\\', '/'),
      relative(lpDir, previewPath).replaceAll('\\', '/'),
    ],
    registration_steps: [
      `1. Merge ${relative(lpDir, schemaPath).replaceAll('\\', '/')} into packages/contracts/src/lp-blocks.ts`,
      '2. Run npm --prefix apps/backend run sync:shared && npm --prefix apps/backend run check:shared',
      `3. Register ${camel}Previews in apps/lp/src/blocks/registry.ts and ${pascal}Block in apps/lp/src/blocks/LpBlockRenderer.astro`,
      '4. Run d4u lp check and visually inspect /lp/_catalog/ at 1440px and 393px',
    ],
  }
}

function scaffoldPage(slug: string, tpl: 'custom-jewelry' | 'pinterest-lookbook'): string {
  const title = toTitle(slug)
  const cta = slug.replaceAll('-', '_')
  const isPin = tpl === 'pinterest-lookbook'
  const og = isPin ? '/lp/images/ring-hero.svg' : '/lp/images/pendant-hero.svg'
  const eyebrow = isPin ? '365D4U Visual Lookbook' : '365D4U High Custom Studio'
  const cards = isPin
    ? [
        { img: '/lp/images/ring-signet.svg', name: `${title} — Study 01`, spec: '14K Solid Gold', price: 'From $1,290' },
        { img: '/lp/images/ring-eternity.svg', name: `${title} — Study 02`, spec: '18K White Gold', price: 'From $1,850' },
        { img: '/lp/images/ring-legacy.svg', name: `${title} — Study 03`, spec: '14K Two-Tone Gold', price: 'From $2,150' },
      ]
    : [
        { img: '/lp/images/pendant-crest.svg', name: `${title} — Edition 01`, spec: '14K Solid Gold', price: 'From $1,680' },
        { img: '/lp/images/pendant-monogram.svg', name: `${title} — Edition 02`, spec: '18K Solid Gold', price: 'From $2,450' },
        { img: '/lp/images/pendant-portrait.svg', name: `${title} — Edition 03`, spec: '925 Silver / 14K', price: 'From $890' },
      ]
  return `---
import LpBaseLayout from '../kit/LpBaseLayout.astro'

const items = ${JSON.stringify(cards)} as const
---

<LpBaseLayout slug="${slug}" title="${title}" description="Bespoke ${title} crafted to order in solid gold and VVS stones by 365D4U." ogImage="${og}">
  <section class="w-full bg-[#FFFFFF] border-b border-[#E7E2DA] py-14 sm:py-20">
    <div class="mx-auto max-w-[1240px] px-4 sm:px-6 lg:px-8 space-y-6">
      <p class="m-0 text-[12px] font-semibold uppercase tracking-[0.16em] text-[#8A6C34]">${eyebrow}</p>
      <h1 class="m-0 text-[36px] sm:text-[48px] font-semibold leading-[1.08] text-[#0B0B0B]">${title}</h1>
      <p class="m-0 text-[15px] sm:text-[17px] leading-relaxed text-[#555555] max-w-2xl">
        Crafted to order in hallmarked 14K/18K solid gold with 48-hour 3D CAD approval and insured worldwide delivery.
      </p>
      <div class="pt-2 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
        <a href="/product-category/high-custom" data-d4u-cta="${cta}_hero_primary" data-d4u-event="lead" data-d4u-placement="pdp_custom_cta" class="w-full sm:w-auto inline-flex items-center justify-center rounded-full bg-[#0B0B0B] px-7 py-3.5 text-[14px] font-medium text-white no-underline">Start Custom Commission</a>
        <a href="/contact" data-d4u-cta="${cta}_hero_contact" data-d4u-event="contact" data-d4u-placement="contact_page" data-d4u-channel="email" class="w-full sm:w-auto inline-flex items-center justify-center rounded-full border border-[#0B0B0B] bg-[#FFFFFF] px-7 py-3.5 text-[14px] font-medium text-[#0B0B0B] no-underline">Consult Our Atelier</a>
      </div>
    </div>
  </section>
  <section class="w-full bg-[#F7F6F3] py-16">
    <div class="mx-auto max-w-[1240px] px-4 sm:px-6 lg:px-8 grid grid-cols-1 md:grid-cols-3 gap-6">
      {items.map((item, i) => (
        <article class="rounded-xl border border-[#E7E2DA] bg-[#FFFFFF] overflow-hidden">
          <img src={item.img} alt={item.name} width={600} height={640} loading="lazy" class="w-full aspect-square object-cover block bg-[#F7F6F3]" />
          <div class="p-5 space-y-2">
            <p class="m-0 text-[11px] uppercase tracking-[0.12em] text-[#8A6C34]">{item.spec}</p>
            <h2 class="m-0 text-[18px] font-semibold text-[#0B0B0B]">{item.name}</h2>
            <div class="pt-3 border-t border-[#EFECE6] flex items-center justify-between">
              <span class="text-[14px] font-semibold text-[#0B0B0B] tabular-nums">{item.price}</span>
              <a href="/product-category/high-custom" data-d4u-cta={\`${cta}_card_\${i + 1}\`} data-d4u-event="lead" data-d4u-placement="pdp_custom_cta" class="rounded-full bg-[#0B0B0B] px-4 py-2 text-[12px] font-medium text-white no-underline">Customize</a>
            </div>
          </div>
        </article>
      ))}
    </div>
  </section>
</LpBaseLayout>
`
}

const lineOf = (s: string, idx: number) => s.slice(0, idx).split('\n').length

function collectJsonStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value)
  } else if (Array.isArray(value)) {
    for (const item of value) collectJsonStrings(item, out)
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) collectJsonStrings(v, out)
  }
  return out
}

function scanGuardrails(lpDir: string, slug?: string): LpGuardrailViolation[] {
  const v: LpGuardrailViolation[] = []
  const pagesDir = join(lpDir, 'src', 'pages')
  const jsonDir = join(lpDir, 'src', 'content', 'pages')

  let pageFiles: string[] = []
  let jsonFiles: string[] = []

  if (slug) {
    const astroCandidate = join(pagesDir, `${slug}.astro`)
    const jsonCandidate = join(jsonDir, `${slug}.json`)
    const hasAstro = existsSync(astroCandidate)
    const hasJson = existsSync(jsonCandidate)
    if (!hasAstro && !hasJson) {
      throw new LpCommandError('LP_PAGE_NOT_FOUND', `Page not found: src/content/pages/${slug}.json or src/pages/${slug}.astro`)
    }
    if (hasAstro) pageFiles = [astroCandidate]
    if (hasJson) jsonFiles = [jsonCandidate]
  } else {
    pageFiles = walk(pagesDir, ['.astro'])
    jsonFiles = walk(jsonDir, ['.json'])
  }

  const pixels: [string, RegExp][] = [
    ['Meta Pixel', /connect\.facebook\.net|\bfbq\s*\(/i],
    ['Google Tag', /googletagmanager\.com|google-analytics\.com|\bgtag\s*\(/i],
    ['Pinterest Tag', /s\.pinimg\.com|\bpintrk\s*\(/i],
    ['TikTok Pixel', /analytics\.tiktok\.com|\bttq\s*\./i],
    ['Clarity', /clarity\.ms\/tag/i],
  ]
  const secrets =
    /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}\b|\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\b|github_pat_[A-Za-z0-9_]{20,}|\bAKIA[0-9A-Z]{16}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|private[_-]?key)\s*[:=]\s*['"][^'"]{10,}['"]/i
  const vendor = /\b(?:Cloudflare|Astro|Medusa|Tailwind(?:\s*CSS)?|Next\.js|Vercel|Wrangler|Amazon Web Services|AWS|R2 Bucket)\b/i

  // 1. Strict Zod schema + copy/secret validation on JSON composed pages
  for (const file of jsonFiles) {
    const rel = relative(lpDir, file).replaceAll('\\', '/')
    const fileSlug = relative(jsonDir, file).replaceAll('\\', '/').replace(/\.json$/, '')
    const rawText = readFileSync(file, 'utf8')
    const sm = rawText.match(secrets)
    if (sm && sm.index !== undefined) {
      v.push({
        code: 'HARDCODED_SECRET_FORBIDDEN',
        file: rel,
        line: lineOf(rawText, sm.index),
        message: 'Potential hardcoded secret detected.',
      })
    }
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(rawText)
    } catch (err) {
      v.push({
        code: 'INVALID_LP_PAGE_SCHEMA',
        file: rel,
        path: '$',
        message: `Invalid JSON syntax: ${err instanceof Error ? err.message : String(err)}`,
      })
      continue
    }

    const validation = validateLpPageConfig(parsedJson)
    if (!validation.ok) {
      for (const issue of validation.issues) {
        v.push({
          code: 'INVALID_LP_PAGE_SCHEMA',
          file: rel,
          path: issue.path,
          message: `${issue.path}: ${issue.message}`,
        })
      }
    } else if (validation.data.slug !== fileSlug) {
      v.push({
        code: 'INVALID_LP_PAGE_SCHEMA',
        file: rel,
        path: 'slug',
        message: `slug "${validation.data.slug}" does not match filename "${fileSlug}.json".`,
      })
    }

    for (const str of collectJsonStrings(parsedJson)) {
      if (isSafeLpMediaUrl(str) || isSafeLpVideoUrl(str)) continue
      const vm = str.match(vendor)
      if (vm) {
        v.push({
          code: 'VENDOR_WORD_IN_COPY',
          file: rel,
          message: `Forbidden tech/vendor term "${vm[0]}" in JSON page copy.`,
        })
        break
      }
    }
  }

  // 2. Astro page shell & vendor copy checks
  for (const file of pageFiles) {
    const rel = relative(lpDir, file).replaceAll('\\', '/')
    const src = readFileSync(file, 'utf8')
    if (
      !(
        /import\s+LpBaseLayout\s+from\s+['"][^'"]*LpBaseLayout\.astro['"]/.test(src) &&
        /<LpBaseLayout\b/.test(src) &&
        /<\/LpBaseLayout>/.test(src)
      )
    ) {
      v.push({
        code: 'MUST_USE_LP_BASE_LAYOUT',
        file: rel,
        line: 1,
        message: 'Must import and wrap page with LpBaseLayout.astro.',
      })
    }
    const text = src
      .replace(/^---[\s\S]*?---/, '')
      .replace(/<(?:script|style)[\s\S]*?<\/(?:script|style)>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<[^>]+>/g, ' ')
    const vm = text.match(vendor)
    if (vm) v.push({ code: 'VENDOR_WORD_IN_COPY', file: rel, message: `Forbidden tech/vendor term "${vm[0]}" in page copy.` })
  }

  // 3. Static code guardrails across pages, blocks, components, kit, and styles
  const kitFiles = walk(join(lpDir, 'src', 'kit'), ['.astro', '.tsx', '.ts', '.jsx', '.js'])
  const allFiles = [
    ...pageFiles,
    ...walk(join(lpDir, 'src', 'blocks'), ['.astro', '.tsx', '.ts', '.jsx', '.js']),
    ...walk(join(lpDir, 'src', 'components'), ['.astro', '.tsx', '.ts', '.jsx', '.js']),
    ...kitFiles,
    ...walk(join(lpDir, 'src', 'styles'), ['.css']),
  ]
  const trackingRuntimeFiles = new Set(['src/kit/tracking.ts', 'src/kit/rules-engine.ts'])

  for (const file of allFiles) {
    const rel = relative(lpDir, file).replaceAll('\\', '/')
    const src = readFileSync(file, 'utf8')
    if (!trackingRuntimeFiles.has(rel)) {
      for (const [label, re] of pixels) {
        const m = src.match(re)
        if (m && m.index !== undefined) {
          v.push({
            code: 'RAW_THIRD_PARTY_PIXEL_FORBIDDEN',
            file: rel,
            line: lineOf(src, m.index),
            message: `Raw ${label} forbidden; use src/kit/tracking.ts.`,
          })
        }
      }
    }
    const sm = src.match(secrets)
    if (sm && sm.index !== undefined) {
      v.push({
        code: 'HARDCODED_SECRET_FORBIDDEN',
        file: rel,
        line: lineOf(src, sm.index),
        message: 'Potential hardcoded secret detected.',
      })
    }
    const bm = src.match(/\bbackdrop-blur(?:-[a-z0-9[\]]+)?\b|backdrop-filter\s*:\s*blur/i)
    if (bm && bm.index !== undefined) {
      v.push({
        code: 'BACKDROP_BLUR_FORBIDDEN',
        file: rel,
        line: lineOf(src, bm.index),
        message: 'backdrop-blur is forbidden by brand guidelines.',
      })
    }
    const fm = src.match(/class(?:Name)?\s*=\s*["'`][^"'`]*(?:\bfixed\b[^"'`]*\bbottom-0\b|\bbottom-0\b[^"'`]*\bfixed\b)[^"'`]*["'`]/i)
    if (fm && fm.index !== undefined) {
      v.push({
        code: 'FIXED_BOTTOM_BAR_FORBIDDEN',
        file: rel,
        line: lineOf(src, fm.index),
        message: 'fixed bottom-0 bars are forbidden.',
      })
    }
    for (const am of src.matchAll(/<a\b[^>]*>/gi)) {
      const href = am[0].match(/\bhref\s*=\s*["']([^"']*)["']/i)?.[1]?.trim()
      if (href === undefined) continue
      const isCta = /\bdata-d4u-cta\b/i.test(am[0])
      if (!href || /^(?:javascript|data|http):/i.test(href) || /example\.(?:com|org|net)/i.test(href) || (isCta && href === '#')) {
        v.push({
          code: 'INVALID_CTA_LINK',
          file: rel,
          line: lineOf(src, am.index ?? 0),
          message: `Invalid link href "${href}".`,
        })
      }
    }
    for (const vm of src.matchAll(/<(?:video|source)\b[^>]*>/gi)) {
      const videoSrc = vm[0].match(/\bsrc\s*=\s*["']([^"']*)["']/i)?.[1]?.trim()
      if (videoSrc === undefined) continue
      if (!isSafeLpVideoUrl(videoSrc)) {
        v.push({
          code: 'INVALID_VIDEO_URL',
          file: rel,
          line: lineOf(src, vm.index ?? 0),
          message: `Untrusted or invalid video URL "${videoSrc}". Use /lp/videos/*.mp4|webm or trusted 365D4U CDN.`,
        })
      }
    }
  }
  return v
}

function runNpm(lpDir: string, script: 'check' | 'build') {
  const res = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', script], { cwd: lpDir, encoding: 'utf8', timeout: 180000 })
  return {
    ok: res.status === 0,
    exit_code: res.status ?? 1,
    summary: res.status === 0 ? `npm run ${script} passed` : (res.stderr || res.stdout || '').trim().slice(-1000),
  }
}

function runCheck(lpDir: string, slug: string | undefined, staticOnly: boolean) {
  const validSlug = slug ? validateSlug(slug) : undefined
  const violations = scanGuardrails(lpDir, validSlug)
  let astroCheck: { skipped?: boolean; ok: boolean; exit_code: number; summary?: string } = { skipped: true, ok: true, exit_code: 0 }
  let astroBuild: { skipped?: boolean; ok: boolean; exit_code: number; summary?: string } = { skipped: true, ok: true, exit_code: 0 }
  if (violations.length === 0 && !staticOnly) {
    astroCheck = runNpm(lpDir, 'check')
    astroBuild = astroCheck.ok ? runNpm(lpDir, 'build') : { skipped: true, ok: false, exit_code: 1, summary: 'Skipped after check failure' }
  }
  const ok = violations.length === 0 && astroCheck.ok && astroBuild.ok
  const result = {
    ok,
    scope: validSlug ? `/lp/${validSlug}` : 'all',
    static_guardrails: { ok: violations.length === 0, violation_count: violations.length, violations },
    astro_check: astroCheck,
    astro_build: astroBuild,
  }
  if (!ok) {
    throw new LpCommandError(
      'LP_CHECK_FAILED',
      violations.length ? `LP check failed (${violations.length} violation(s)).` : 'Astro check/build failed.',
      result,
    )
  }
  return result
}

function assertHumanActor(action: 'publish' | 'rollback', target: string) {
  if (process.env.D4U_ACTOR_MODE?.trim().toLowerCase() !== 'ai') return
  const isPub = action === 'publish'
  const cmd = isPub ? `d4u lp publish ${target} --confirm` : `d4u lp rollback --to ${target} --confirm`
  throw new LpCommandError('AI_PUBLISH_FORBIDDEN', `D4U_ACTOR_MODE=ai cannot run "d4u lp ${action}". Hand off preview for human confirmation.`, {
    code: 'AI_PUBLISH_FORBIDDEN',
    action,
    actor_mode: 'ai',
    ...(isPub ? { slug: target, preview_url: previewUrl(target) } : { target_ref: target }),
    human_command: cmd,
  })
}

export async function lpCommand(action: string, args: string[], opts: Record<string, string | boolean | undefined>) {
  if (action === 'blocks') {
    if (args.length) throw new LpCommandError('INVALID_ARGS', 'd4u lp blocks takes no arguments.')
    const data = {
      schema_version: LP_PAGE_SCHEMA_VERSION,
      total: LP_BLOCK_CATALOG.length,
      catalog_path: '/lp/_catalog/',
      blocks: LP_BLOCK_CATALOG,
    }
    return output(data, () => {
      for (const b of LP_BLOCK_CATALOG) {
        console.log(`${b.type.padEnd(18)} [${b.variants.join(', ')}]  ${b.summary}`)
      }
    })
  }

  const lpDir = resolveLpDir()

  if (action === 'list') {
    if (args.length) throw new LpCommandError('INVALID_ARGS', 'd4u lp list takes no arguments.')
    const pages = listPages(lpDir)
    return output({ lp_dir: lpDir, total: pages.length, pages }, () => {
      for (const p of pages) console.log(`${p.canonical_path}  [${p.source}]  ${p.title}`)
    })
  }

  if (action === 'compose') {
    if (args.length !== 1) {
      throw new LpCommandError('INVALID_ARGS', 'Usage: d4u lp compose <slug> [--preset custom-jewelry|pinterest-lookbook|blank]')
    }
    const slug = validateSlug(args[0])
    const preset = typeof opts.preset === 'string' ? opts.preset.trim() : 'custom-jewelry'
    if (!COMPOSE_PRESETS.has(preset)) {
      throw new LpCommandError('INVALID_PRESET', `Unsupported preset "${preset}". Use custom-jewelry, pinterest-lookbook, or blank.`)
    }
    const jsonFile = join(lpDir, 'src', 'content', 'pages', `${slug}.json`)
    const astroFile = join(lpDir, 'src', 'pages', `${slug}.astro`)
    if (existsSync(jsonFile) || existsSync(astroFile)) {
      throw new LpCommandError('SLUG_EXISTS', `Page already exists for slug "${slug}".`)
    }
    const pageConfig = composePresetPage(slug, preset as 'custom-jewelry' | 'pinterest-lookbook' | 'blank')
    mkdirSync(dirname(jsonFile), { recursive: true })
    writeFileSync(jsonFile, JSON.stringify(pageConfig, null, 2) + '\n', 'utf8')
    const data = {
      created: true,
      mode: 'json-compose',
      slug,
      preset,
      schema_version: pageConfig.schemaVersion,
      header_mode: pageConfig.shell.headerMode,
      block_count: pageConfig.blocks.length,
      block_types: pageConfig.blocks.map((b) => b.type),
      file: relative(lpDir, jsonFile).replaceAll('\\', '/'),
      canonical_path: `/lp/${slug}`,
      canonical_url: `${SITE}/lp/${slug}`,
    }
    return output(data, () => console.log(`Composed ${data.file} (${data.block_count} blocks -> ${data.canonical_path})`))
  }

  if (action === 'block scaffold') {
    if (args.length !== 1) {
      throw new LpCommandError('INVALID_ARGS', 'Usage: d4u lp block scaffold <block-id>')
    }
    const blockId = validateBlockId(args[0])
    const data = scaffoldBlockFiles(lpDir, blockId)
    return output(data, () => {
      console.log(`Scaffolded block "${data.block_id}":`)
      for (const f of data.files) console.log(`  - ${f}`)
      console.log('Next steps:')
      for (const step of data.registration_steps) console.log(`  ${step}`)
    })
  }

  if (action === 'scaffold') {
    if (args.length !== 1) throw new LpCommandError('INVALID_ARGS', 'Usage: d4u lp scaffold <slug> [--template custom-jewelry|pinterest-lookbook]')
    const slug = validateSlug(args[0])
    const tpl = typeof opts.template === 'string' ? opts.template.trim() : 'custom-jewelry'
    if (!TEMPLATES.has(tpl)) throw new LpCommandError('INVALID_TEMPLATE', `Unsupported template "${tpl}".`)
    const file = join(lpDir, 'src', 'pages', `${slug}.astro`)
    const jsonFile = join(lpDir, 'src', 'content', 'pages', `${slug}.json`)
    mkdirSync(dirname(file), { recursive: true })
    if (existsSync(file) || existsSync(jsonFile)) throw new LpCommandError('SLUG_EXISTS', `Page already exists for slug "${slug}"`)
    writeFileSync(file, scaffoldPage(slug, tpl as 'custom-jewelry' | 'pinterest-lookbook'), 'utf8')
    const data = {
      created: true,
      slug,
      template: tpl,
      file: relative(lpDir, file).replaceAll('\\', '/'),
      canonical_path: `/lp/${slug}`,
      canonical_url: `${SITE}/lp/${slug}`,
    }
    return output(data, () => console.log(`Created ${data.file} (${data.canonical_path})`))
  }

  if (action === 'check') {
    if (args.length > 1) throw new LpCommandError('INVALID_ARGS', 'Usage: d4u lp check [slug] [--static-only]')
    const res = runCheck(lpDir, args[0], Boolean(opts['static-only']))
    return output(res, () => console.log(`LP check passed for ${res.scope}.`))
  }

  if (action === 'preview') {
    if (args.length !== 1) throw new LpCommandError('INVALID_ARGS', 'Usage: d4u lp preview <slug> [--dry-run] [--static-only]')
    const slug = validateSlug(args[0])
    const check = runCheck(lpDir, slug, Boolean(opts['static-only']))
    const branch = previewBranch(slug)
    const url = previewUrl(slug)
    const dryRun = Boolean(opts['dry-run'])
    let branchCreated = false
    if (!dryRun) {
      const st = spawnSync('git', ['status', '--porcelain'], { cwd: lpDir, encoding: 'utf8' })
      if (st.status === 0 && !st.stdout.trim()) {
        branchCreated = spawnSync('git', ['checkout', '-B', branch], { cwd: lpDir, encoding: 'utf8' }).status === 0
      }
    }
    const data = {
      ok: true,
      slug,
      dry_run: dryRun,
      branch,
      branch_created: branchCreated,
      preview_url: url,
      local_preview_url: `http://localhost:4321/lp/${slug}?preview=1`,
      zero_tracking_enforced: true,
      check,
      workflow_steps: [`git checkout -B ${branch}`, `git push -u origin ${branch}`],
      human_publish_command: `d4u lp publish ${slug} --confirm`,
    }
    return output(data, () => console.log(`Preview: ${url}\nBranch: ${branch}\nHuman publish: ${data.human_publish_command}`))
  }

  if (action === 'publish') {
    if (args.length !== 1) throw new LpCommandError('INVALID_ARGS', 'Usage: d4u lp publish <slug> --confirm')
    const slug = validateSlug(args[0])
    assertHumanActor('publish', slug)
    if (!opts.confirm) {
      throw new LpCommandError('CONFIRM_REQUIRED', `Pass --confirm: d4u lp publish ${slug} --confirm`, {
        slug,
        preview_url: previewUrl(slug),
        human_command: `d4u lp publish ${slug} --confirm`,
      })
    }
    const check = runCheck(lpDir, slug, Boolean(opts['static-only']))
    const audit = {
      action: 'publish',
      status: 'confirmed_ready_for_controlled_release',
      slug,
      canonical_url: `${SITE}/lp/${slug}`,
      preview_branch: previewBranch(slug),
      preview_url: previewUrl(slug),
      actor: process.env.USER || process.env.USERNAME || 'human',
      actor_mode: process.env.D4U_ACTOR_MODE?.trim() || 'human',
      timestamp: new Date().toISOString(),
      force_push_forbidden: true,
      check,
      controlled_steps: [`Review ${previewUrl(slug)}`, `Merge PR from ${previewBranch(slug)} into main (never force-push main)`],
    }
    return output(audit, () => console.log(`Publish confirmed for ${audit.canonical_url} by ${audit.actor}.`))
  }

  if (action === 'rollback') {
    if (args.length) throw new LpCommandError('INVALID_ARGS', 'Usage: d4u lp rollback --to <ref> --confirm')
    const ref = typeof opts.to === 'string' ? opts.to.trim() : ''
    if (!ref || !REF_RE.test(ref)) throw new LpCommandError('INVALID_REF', 'Provide valid --to <ref>.')
    assertHumanActor('rollback', ref)
    if (!opts.confirm) {
      throw new LpCommandError('CONFIRM_REQUIRED', `Pass --confirm: d4u lp rollback --to ${ref} --confirm`, {
        target_ref: ref,
        human_command: `d4u lp rollback --to ${ref} --confirm`,
      })
    }
    const audit = {
      action: 'rollback',
      status: 'confirmed_ready_for_controlled_rollback',
      target_ref: ref,
      actor: process.env.USER || process.env.USERNAME || 'human',
      actor_mode: process.env.D4U_ACTOR_MODE?.trim() || 'human',
      timestamp: new Date().toISOString(),
      force_push_forbidden: true,
      controlled_steps: [
        `git checkout -b lp-rollback/${ref.replace(/[^a-zA-Z0-9._-]/g, '-')}`,
        `git checkout ${ref} -- apps/lp`,
        'd4u lp check',
        'Open PR to main (never force-push main)',
      ],
    }
    return output(audit, () => console.log(`Rollback confirmed to ${ref} by ${audit.actor}.`))
  }

  throw new LpCommandError('UNKNOWN_ACTION', `Unknown lp command "${action}". Run d4u --help`)
}
