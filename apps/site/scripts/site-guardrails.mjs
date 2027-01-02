#!/usr/bin/env node
/**
 * 365D4U Edge Showcase (`apps/site`) Pure Node 22 Local Guardrails
 *
 * Zero third-party dependencies. Runs cleanly both inside the monorepo and
 * inside any isolated snapshot directory.
 *
 * Usage:
 *   node scripts/site-guardrails.mjs
 *   node scripts/site-guardrails.mjs --json
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const SITE_ROOT = path.resolve(__dirname, '..')
const SRC_ROOT = path.join(SITE_ROOT, 'src')
const PAGES_ROOT = path.join(SRC_ROOT, 'pages')
const CONTENT_PAGES_ROOT = path.join(SRC_ROOT, 'content', 'pages')
const MANIFEST_PATH = path.join(SITE_ROOT, 'site-manifest.json')

const JSON_MODE = process.argv.includes('--json')

/** @typedef {{ rule_code: string, file: string, line?: number, message: string, fix_hint?: string }} Violation */
/** @type {Violation[]} */
const violations = []
let checkedFiles = 0

function relPath(absPath) {
  return path.relative(SITE_ROOT, absPath).split(path.sep).join('/')
}

function addViolation(v) {
  violations.push(v)
}

function walkFiles(dir, opts = {}) {
  const results = []
  if (!fs.existsSync(dir)) return results
  const ignoreDirs = new Set(opts.ignoreDirs ?? ['node_modules', 'dist', '.astro', '.wrangler', '.git'])
  const stack = [dir]
  while (stack.length > 0) {
    const current = stack.pop()
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        if (!ignoreDirs.has(entry.name)) stack.push(full)
      } else if (entry.isFile()) {
        results.push(full)
      }
    }
  }
  return results.sort()
}

function loadManifest() {
  const fallback = {
    guardrail_version: '1.0.0',
    forbidden_routes: ['/checkout', '/pay', '/payit', '/cart', '/account', '/track', '/sms-consent'],
    backdrop_blur_whitelist: ['src/kit/MobileBottomTabBarIsland.tsx'],
    required_shell_components: ['SiteHeaderIsland', 'SiteFooterIsland', 'MessageUsIsland'],
    required_tracking_anchors: [
      'hero_cta',
      'case_gallery',
      'case_item',
      'get_price_cta',
      'custom_process_section',
      'product_card',
      'product_video',
      'whatsapp_cta',
      'sms_cta',
      'live_chat_cta',
      'contact_widget_open',
      'collection_filter',
      'lp_primary_cta',
      'lp_secondary_cta',
      'lp_faq_section',
      'lp_video_player',
    ],
  }
  if (!fs.existsSync(MANIFEST_PATH)) return fallback
  try {
    const parsed = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
    return { ...fallback, ...parsed }
  } catch {
    return fallback
  }
}

const manifest = loadManifest()

// ---------------------------------------------------------------------------
// Rule 1: FORBIDDEN_BACKDROP_BLUR
// ---------------------------------------------------------------------------
function checkForbiddenBackdropBlur(files) {
  const whitelist = new Set(manifest.backdrop_blur_whitelist ?? [])
  const blurRegex = /\b(?:backdrop-blur(?:-[a-z0-9[\]]+)?|backdrop-filter|-webkit-backdrop-filter|WebkitBackdropFilter)\b/

  for (const abs of files) {
    const rel = relPath(abs)
    if (!/\.(?:ts|tsx|astro|css|html|js|mjs)$/.test(rel)) continue
    if (rel === 'scripts/site-guardrails.mjs') continue
    if (whitelist.has(rel)) continue

    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/)
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      // Skip pure comment lines (JS/TS/CSS/JSX/HTML comments)
      if (/^\s*(?:\/\/|\*|\/\*|\{\s*\/\*|<!--)/.test(line)) continue
      if (blurRegex.test(line)) {
        addViolation({
          rule_code: 'FORBIDDEN_BACKDROP_BLUR',
          file: rel,
          line: i + 1,
          message: `Disallowed backdrop-blur / backdrop-filter usage found in ${rel}:${i + 1}.`,
          fix_hint: 'Use strictly solid surfaces (#FFFFFF / #0B0B0B / #F7F6F3). Only MobileBottomTabBarIsland <nav> capsule is whitelisted.',
        })
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Rule 2: FORBIDDEN_SENSITIVE_ROUTE
// ---------------------------------------------------------------------------
function checkForbiddenSensitiveRoutes() {
  const pageFiles = walkFiles(PAGES_ROOT)
  const forbiddenSegments = new Set(
    (manifest.forbidden_routes ?? []).map((r) => String(r).replace(/^\/+|\/+$/g, '').toLowerCase()),
  )

  for (const abs of pageFiles) {
    const rel = relPath(abs)
    const routeRel = path.relative(PAGES_ROOT, abs).split(path.sep).join('/')
    const withoutExt = routeRel.replace(/\.[^.]+$/, '')
    const segments = withoutExt
      .split('/')
      .map((seg) => seg.replace(/^\[+|\]+$/g, '').replace(/^\.\.\./, '').toLowerCase())
      .filter(Boolean)

    const matchedSegment = segments.find((seg) => forbiddenSegments.has(seg))
    if (matchedSegment) {
      addViolation({
        rule_code: 'FORBIDDEN_SENSITIVE_ROUTE',
        file: rel,
        message: `Sensitive transactional route "/${matchedSegment}" is strictly forbidden in apps/site.`,
        fix_hint: `Remove ${rel}. Checkout, payment, cart, account, tracking, and SMS consent routes must stay exclusively in apps/web.`,
      })
    }
  }
}

// ---------------------------------------------------------------------------
// Rule 3: MISSING_TRACKING_ANCHOR (and Brand Shell Integrity)
// ---------------------------------------------------------------------------
function checkTrackingAnchorsAndShell(srcFiles) {
  const foundTrackIds = new Set()
  const trackAttrRe = /data-track-id\s*=\s*(?:["']([a-z0-9_-]+)["']|\{[^}]*['"]([a-z0-9_-]+)['"][^}]*\})/gi
  const trackKeyRe = /\btrackId\s*(?::|=[^;\n]*\?\?)\s*['"]([a-z0-9_-]+)['"]/gi

  for (const abs of srcFiles) {
    const rel = relPath(abs)
    if (!/\.(?:ts|tsx|astro|json)$/.test(rel)) continue
    const content = fs.readFileSync(abs, 'utf8')
    let match
    while ((match = trackAttrRe.exec(content)) !== null) {
      const id = match[1] || match[2]
      if (id) foundTrackIds.add(id)
    }
    while ((match = trackKeyRe.exec(content)) !== null) {
      if (match[1]) foundTrackIds.add(match[1])
    }
  }

  for (const requiredId of manifest.required_tracking_anchors ?? []) {
    if (!foundTrackIds.has(requiredId)) {
      addViolation({
        rule_code: 'MISSING_TRACKING_ANCHOR',
        file: 'src/kit/SiteBaseLayout.astro',
        message: `Required tracking anchor data-track-id="${requiredId}" was not found anywhere in apps/site/src.`,
        fix_hint: `Ensure the component rendering "${requiredId}" preserves data-track-id="${requiredId}".`,
      })
    }
  }

  // Verify brand shell components exist in SiteBaseLayout.astro
  const layoutPath = path.join(SRC_ROOT, 'kit', 'SiteBaseLayout.astro')
  if (!fs.existsSync(layoutPath)) {
    addViolation({
      rule_code: 'MISSING_TRACKING_ANCHOR',
      file: 'src/kit/SiteBaseLayout.astro',
      message: 'Locked brand shell layout src/kit/SiteBaseLayout.astro is missing.',
      fix_hint: 'Restore src/kit/SiteBaseLayout.astro from protected core kit.',
    })
  } else {
    const layoutContent = fs.readFileSync(layoutPath, 'utf8')
    for (const comp of manifest.required_shell_components ?? []) {
      if (!layoutContent.includes(comp)) {
        addViolation({
          rule_code: 'MISSING_TRACKING_ANCHOR',
          file: 'src/kit/SiteBaseLayout.astro',
          message: `Locked brand shell component "${comp}" is not mounted in SiteBaseLayout.astro.`,
          fix_hint: `Import and render <${comp} /> inside src/kit/SiteBaseLayout.astro.`,
        })
      }
    }
  }

  // Verify all Astro pages mount SiteBaseLayout
  for (const abs of walkFiles(PAGES_ROOT)) {
    if (!abs.endsWith('.astro')) continue
    const rel = relPath(abs)
    const content = fs.readFileSync(abs, 'utf8')
    if (!content.includes('SiteBaseLayout')) {
      addViolation({
        rule_code: 'MISSING_TRACKING_ANCHOR',
        file: rel,
        message: `Page ${rel} does not wrap content in locked brand shell SiteBaseLayout.`,
        fix_hint: 'Import and render <SiteBaseLayout> so brand header, footer, Message Us, and tracking runtime stay intact.',
      })
    }
  }
}

// ---------------------------------------------------------------------------
// Rule 4: INVALID_CROSS_REPO_IMPORT
// ---------------------------------------------------------------------------
function checkCrossRepoImports(allFiles) {
  const importPathRe =
    /(?:import\s+(?:[\s\S]*?\s+from\s+)?|export\s+(?:[\s\S]*?\s+from\s+)?|import\s*\(\s*|require\s*\(\s*)["']([^"']+)["']/g
  const forbiddenLiteralRe = /@d4u\/contracts|packages\/contracts/

  for (const abs of allFiles) {
    const rel = relPath(abs)
    if (rel === 'package-lock.json' || rel === 'scripts/site-guardrails.mjs') continue
    if (!/\.(?:ts|tsx|astro|mjs|js|css|json|jsonc)$/.test(rel)) continue

    const content = fs.readFileSync(abs, 'utf8')
    const lines = content.split(/\r?\n/)

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      if (forbiddenLiteralRe.test(line)) {
        addViolation({
          rule_code: 'INVALID_CROSS_REPO_IMPORT',
          file: rel,
          line: i + 1,
          message: `Forbidden monorepo contract reference found in ${rel}:${i + 1}.`,
          fix_hint: 'Import from local self-contained src/kit/contracts/* instead of packages/contracts or @d4u/contracts.',
        })
      }

      // Check JSON paths (tsconfig.json / package.json) for escaping relative paths
      if (rel.endsWith('.json') || rel.endsWith('.jsonc')) {
        const jsonRelRe = /["'](\.\.\/[^"']+)["']/g
        let jm
        while ((jm = jsonRelRe.exec(line)) !== null) {
          const resolved = path.resolve(path.dirname(abs), jm[1])
          if (!resolved.startsWith(SITE_ROOT + path.sep) && resolved !== SITE_ROOT) {
            addViolation({
              rule_code: 'INVALID_CROSS_REPO_IMPORT',
              file: rel,
              line: i + 1,
              message: `Relative path "${jm[1]}" escapes apps/site root.`,
              fix_hint: 'Keep all paths strictly inside apps/site so isolated snapshot builds pass.',
            })
          }
        }
      }
    }

    if (/\.(?:ts|tsx|astro|mjs|js)$/.test(rel)) {
      let match
      while ((match = importPathRe.exec(content)) !== null) {
        const specifier = match[1]
        if (!specifier.startsWith('.')) continue
        const resolved = path.resolve(path.dirname(abs), specifier)
        if (!resolved.startsWith(SITE_ROOT + path.sep) && resolved !== SITE_ROOT) {
          const lineNo = content.slice(0, match.index).split(/\r?\n/).length
          addViolation({
            rule_code: 'INVALID_CROSS_REPO_IMPORT',
            file: rel,
            line: lineNo,
            message: `Relative import "${specifier}" escapes apps/site root.`,
            fix_hint: 'Use local files inside apps/site/src/kit/contracts/* so apps/site remains 100% self-contained.',
          })
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Rule 5: INVALID_LP_PAGE_SCHEMA (pure Node 22 validator aligned with lp-blocks.ts)
// ---------------------------------------------------------------------------
const LP_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const LP_RESERVED_SLUGS = new Set([
  'index', '404', '500', 'api', 'assets', 'fonts', 'images', '_astro', '_catalog',
])
const LP_BLOCK_VARIANTS = {
  hero: new Set(['editorial-split', 'minimal-center', 'media-showcase']),
  'trust-bar': new Set(['inline-metrics', 'atelier-badges']),
  'process-steps': new Set(['four-step-grid', 'numbered-list']),
  'media-gallery': new Set(['filterable-lookbook', 'masonry-showcase']),
  'material-compare': new Set(['comparison-table', 'two-card-versus']),
  'reviews-grid': new Set(['editorial-quotes', 'compact-strip']),
  'estimator-cta': new Set(['split-calculator', 'compact-card']),
  'faq-accordion': new Set(['clean-divider', 'two-column']),
  'closing-cta': new Set(['obsidian-atelier', 'ivory-minimal']),
  'product-item': new Set(['product-grid', 'featured-spotlight', 'compact-carousel']),
  'waterfall-showcase': new Set(['pinterest-masonry', 'editorial-mosaic']),
}
const CONTROL_CHARS_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
const UNSAFE_MARKUP_RE = /[<>]|(?:java|vb)script\s*:|data\s*:\s*text\/html|\bon\w+\s*=/i
const TRUSTED_MEDIA_HOSTS = new Set(['img.3654u.top', 'img.365d4u.com'])
const TRUSTED_VIDEO_HOSTS = new Set(['img.3654u.top', 'img.365d4u.com', 'media.365d4u.com'])

function isSafeText(val) {
  return typeof val === 'string' && !CONTROL_CHARS_RE.test(val) && !UNSAFE_MARKUP_RE.test(val)
}

function isSafeMediaUrl(raw) {
  if (typeof raw !== 'string') return false
  const value = raw.trim()
  if (!value || CONTROL_CHARS_RE.test(value) || value.length > 512 || /\s/.test(value)) return false
  if ((value.startsWith('/_site/images/') || value.startsWith('/lp/images/')) && !value.includes('..')) {
    return /^\/(?:_site|lp)\/images\/[a-z0-9._/-]+\.(?:svg|png|jpe?g|webp|avif)$/i.test(value)
  }
  try {
    const parsed = new URL(value)
    return (
      parsed.protocol === 'https:' &&
      TRUSTED_MEDIA_HOSTS.has(parsed.host) &&
      !parsed.pathname.includes('..') &&
      /\.(?:svg|png|jpe?g|webp|avif)$/i.test(parsed.pathname)
    )
  } catch {
    return false
  }
}

function isSafeVideoUrl(raw) {
  if (typeof raw !== 'string') return false
  const value = raw.trim()
  if (!value || CONTROL_CHARS_RE.test(value) || value.length > 512 || /\s/.test(value)) return false
  if ((value.startsWith('/_site/videos/') || value.startsWith('/lp/videos/')) && !value.includes('..')) {
    return /^\/(?:_site|lp)\/videos\/[a-z0-9._/-]+\.(?:mp4|webm)$/i.test(value)
  }
  try {
    const parsed = new URL(value)
    return (
      parsed.protocol === 'https:' &&
      TRUSTED_VIDEO_HOSTS.has(parsed.host) &&
      !parsed.pathname.includes('..') &&
      /\.(?:mp4|webm)$/i.test(parsed.pathname)
    )
  } catch {
    return false
  }
}

function isSafeHref(raw) {
  if (typeof raw !== 'string') return false
  const value = raw.trim()
  if (!value || CONTROL_CHARS_RE.test(value) || value.length > 512) return false
  if (/^(?:javascript|vbscript|data|file|http):/i.test(value)) return false
  if (value.startsWith('#')) return /^#[a-z0-9][a-z0-9_-]{0,63}$/i.test(value)
  if (value.startsWith('?')) return /^\?[a-z0-9][a-z0-9_=&.%+-]{0,255}$/i.test(value)
  if (value.startsWith('/')) return !value.startsWith('//') && !/\s/.test(value)
  if (value.startsWith('mailto:') || value.startsWith('imessage:')) return true
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

function walkJsonSafety(node, rel, jsonPath) {
  if (typeof node === 'string') {
    if (!isSafeText(node)) {
      addViolation({
        rule_code: 'INVALID_LP_PAGE_SCHEMA',
        file: rel,
        message: `Unsafe text or markup at ${jsonPath}.`,
        fix_hint: 'Remove HTML tags, script schemes, event attributes, or control characters.',
      })
    }
    return
  }
  if (Array.isArray(node)) {
    node.forEach((child, idx) => walkJsonSafety(child, rel, `${jsonPath}[${idx}]`))
    return
  }
  if (node && typeof node === 'object') {
    for (const [key, val] of Object.entries(node)) {
      const childPath = `${jsonPath}.${key}`
      if ((key === 'src' || key === 'imageUrl' || key === 'ogImage' || key === 'posterUrl') && typeof val === 'string') {
        if (!isSafeMediaUrl(val)) {
          addViolation({
            rule_code: 'INVALID_LP_PAGE_SCHEMA',
            file: rel,
            message: `Invalid media URL "${val}" at ${childPath}.`,
            fix_hint: 'Use /_site/images/*, /lp/images/*, or https://img.3654u.top/* (or img.365d4u.com/*).',
          })
        }
      } else if (key === 'videoUrl' && typeof val === 'string') {
        if (!isSafeVideoUrl(val)) {
          addViolation({
            rule_code: 'INVALID_LP_PAGE_SCHEMA',
            file: rel,
            message: `Invalid video URL "${val}" at ${childPath}.`,
            fix_hint: 'Use /_site/videos/*.mp4|webm or trusted HTTPS CDN video URL.',
          })
        }
      } else if ((key === 'href' || key === 'headerCtaHref') && typeof val === 'string') {
        if (!isSafeHref(val)) {
          addViolation({
            rule_code: 'INVALID_LP_PAGE_SCHEMA',
            file: rel,
            message: `Invalid href "${val}" at ${childPath}.`,
            fix_hint: 'Use a relative path (/...), query (?contact=1), safe anchor (#...), or HTTPS URL.',
          })
        }
      } else {
        walkJsonSafety(val, rel, childPath)
      }
    }
  }
}

function checkLpContentPages() {
  const jsonFiles = walkFiles(CONTENT_PAGES_ROOT).filter((f) => f.endsWith('.json'))
  for (const abs of jsonFiles) {
    const rel = relPath(abs)
    const fileSlug = path.basename(abs, '.json')
    let parsed
    try {
      parsed = JSON.parse(fs.readFileSync(abs, 'utf8'))
    } catch (err) {
      addViolation({
        rule_code: 'INVALID_LP_PAGE_SCHEMA',
        file: rel,
        message: `Invalid JSON syntax: ${err instanceof Error ? err.message : String(err)}`,
        fix_hint: 'Fix JSON syntax error in LP page definition.',
      })
      continue
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      addViolation({
        rule_code: 'INVALID_LP_PAGE_SCHEMA',
        file: rel,
        message: 'LP page root must be a JSON object.',
      })
      continue
    }

    if (parsed.schemaVersion !== 1) {
      addViolation({
        rule_code: 'INVALID_LP_PAGE_SCHEMA',
        file: rel,
        message: `schemaVersion must be 1 (got ${JSON.stringify(parsed.schemaVersion)}).`,
        fix_hint: 'Set "schemaVersion": 1.',
      })
    }

    if (typeof parsed.slug !== 'string' || !LP_SLUG_RE.test(parsed.slug) || LP_RESERVED_SLUGS.has(parsed.slug)) {
      addViolation({
        rule_code: 'INVALID_LP_PAGE_SCHEMA',
        file: rel,
        message: `Invalid or reserved slug "${String(parsed.slug)}".`,
        fix_hint: 'Use lowercase kebab-case slug matching filename (not a reserved route).',
      })
    } else if (parsed.slug !== fileSlug) {
      addViolation({
        rule_code: 'INVALID_LP_PAGE_SCHEMA',
        file: rel,
        message: `Slug "${parsed.slug}" does not match filename "${fileSlug}.json".`,
        fix_hint: `Rename file to ${parsed.slug}.json or update "slug" to "${fileSlug}".`,
      })
    }

    if (typeof parsed.title !== 'string' || parsed.title.trim().length < 4 || parsed.title.trim().length > 110) {
      addViolation({
        rule_code: 'INVALID_LP_PAGE_SCHEMA',
        file: rel,
        message: 'title must be a string between 4 and 110 characters.',
      })
    }
    if (typeof parsed.description !== 'string' || parsed.description.trim().length < 16 || parsed.description.trim().length > 220) {
      addViolation({
        rule_code: 'INVALID_LP_PAGE_SCHEMA',
        file: rel,
        message: 'description must be a string between 16 and 220 characters.',
      })
    }

    if (!parsed.shell || typeof parsed.shell !== 'object' || !['minimal', 'standard'].includes(parsed.shell.headerMode)) {
      addViolation({
        rule_code: 'INVALID_LP_PAGE_SCHEMA',
        file: rel,
        message: 'shell.headerMode must be "minimal" or "standard".',
      })
    }

    if (!Array.isArray(parsed.blocks) || parsed.blocks.length === 0 || parsed.blocks.length > 24) {
      addViolation({
        rule_code: 'INVALID_LP_PAGE_SCHEMA',
        file: rel,
        message: 'blocks must be a non-empty array with at most 24 items.',
      })
    } else {
      parsed.blocks.forEach((block, idx) => {
        if (!block || typeof block !== 'object') {
          addViolation({
            rule_code: 'INVALID_LP_PAGE_SCHEMA',
            file: rel,
            message: `blocks[${idx}] must be an object.`,
          })
          return
        }
        const allowedVariants = LP_BLOCK_VARIANTS[block.type]
        if (!allowedVariants) {
          addViolation({
            rule_code: 'INVALID_LP_PAGE_SCHEMA',
            file: rel,
            message: `blocks[${idx}] has unknown block type "${String(block.type)}".`,
            fix_hint: `Use one of: ${Object.keys(LP_BLOCK_VARIANTS).join(', ')}.`,
          })
        } else if (!allowedVariants.has(block.variant)) {
          addViolation({
            rule_code: 'INVALID_LP_PAGE_SCHEMA',
            file: rel,
            message: `blocks[${idx}] ("${block.type}") has unapproved variant "${String(block.variant)}".`,
            fix_hint: `Approved variants for ${block.type}: ${[...allowedVariants].join(', ')}.`,
          })
        }
      })
    }

    walkJsonSafety(parsed, rel, '$')
  }
}

// ---------------------------------------------------------------------------
// Execute all checks
// ---------------------------------------------------------------------------
const allSiteFiles = walkFiles(SITE_ROOT)
const srcFiles = walkFiles(SRC_ROOT)
checkedFiles = allSiteFiles.length

checkForbiddenBackdropBlur(allSiteFiles)
checkForbiddenSensitiveRoutes()
checkTrackingAnchorsAndShell(srcFiles)
checkCrossRepoImports(allSiteFiles)
checkLpContentPages()

const report = {
  ok: violations.length === 0,
  guardrail_version: manifest.guardrail_version ?? '1.0.0',
  checked_files: checkedFiles,
  violations,
}

if (JSON_MODE) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
} else if (report.ok) {
  console.log(
    `[site-guardrails] PASS (v${report.guardrail_version}) — ${checkedFiles} files checked, 0 violations.`,
  )
} else {
  console.error(
    `[site-guardrails] FAIL (v${report.guardrail_version}) — ${violations.length} violation(s):`,
  )
  for (const v of violations) {
    const loc = v.line ? `${v.file}:${v.line}` : v.file
    console.error(`  - [${v.rule_code}] ${loc}: ${v.message}`)
    if (v.fix_hint) console.error(`      hint: ${v.fix_hint}`)
  }
}

process.exit(report.ok ? 0 : 1)
