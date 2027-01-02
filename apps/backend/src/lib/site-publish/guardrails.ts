import { createHash } from 'node:crypto'
import { matchesGlob } from 'node:path/posix'
import { gunzipSync } from 'node:zlib'
import {
  SITE_PUBLISH_MAX_ARCHIVE_BYTES as maxBytes, SITE_PUBLISH_MAX_ARCHIVE_FILES as maxFiles,
  type SiteDiffSummary, type SiteGuardrailRuleCode, type SiteGuardrailViolation,
} from '../../shared/contracts/site-publish'

export type Files = Map<string, Buffer>
export const sha256 = (body: Buffer | string) => createHash('sha256').update(body).digest('hex')
export class GuardrailError extends Error {
  constructor(readonly violations: SiteGuardrailViolation[]) {
    super(violations[0].message)
  }
}
function invalid(message: string, rule_code: SiteGuardrailRuleCode = 'INVALID_ARCHIVE_PATH', file = 'archive'): never {
  throw new GuardrailError([{ file, rule_code, message }])
}
function octal(field: Buffer) {
  const value = field.toString('latin1').replace(/\0+.*$/s, '').trim()
  if (!/^[0-7]+$/.test(value)) invalid('Invalid tar header')
  return parseInt(value, 8)
}
function nameOf(field: Buffer) {
  const end = field.indexOf(0)
  const path = field.subarray(0, end < 0 ? field.length : end).toString('utf8')
  if (path.includes('\uFFFD') || (end >= 0 && field.subarray(end).some(Boolean))) invalid('Invalid tar name')
  return path
}

// Parse a bounded ustar subset exactly once. Never pass the original tar to a system extractor.
// PAX/GNU name overrides and sparse entries are deliberately unsupported.
export function unpackArchive(input: Buffer): Files {
  if (input.length > maxBytes) invalid('Compressed archive exceeds 20 MiB', 'ARCHIVE_TOO_LARGE')
  let tar: Buffer
  try {
    tar = gunzipSync(input, { maxOutputLength: maxBytes })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE')
      invalid('Expanded archive exceeds 20 MiB', 'ARCHIVE_TOO_LARGE')
    invalid('Invalid gzip stream')
  }
  const files: Files = new Map()
  const names = new Set<string>()
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (!header.some(Boolean)) {
      if (!files.size || tar.length - offset < 1024 || tar.subarray(offset).some(Boolean)) invalid('Invalid tar trailer')
      return files
    }
    const checksum = header.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 32 : b), 0)
    if (checksum !== octal(header.subarray(148, 156))) invalid('Invalid tar checksum')
    const size = octal(header.subarray(124, 136))
    const type = header[156]
    const dir = type === 53
    if (dir ? size !== 0 : type !== 0 && type !== 48) invalid('Only regular files and directories are allowed')
    const prefix = nameOf(header.subarray(345, 500))
    const raw = (prefix ? prefix + '/' : '') + nameOf(header.subarray(0, 100))
    const relative = raw.replace(/^\.\//, '')
    const path = dir ? relative.replace(/\/$/, '') : relative
    offset += 512
    if (dir && (raw === './' || raw === '.')) continue
    if (!path.trim() || /[\\:\x00-\x1f\x7f]/.test(path) || path.split('/').some(p => !p || p === '.' || p === '..'))
      invalid('Unsafe archive path')
    const canonical = path.normalize('NFC').toLowerCase()
    if (names.has(canonical)) invalid('Duplicate archive path', 'INVALID_ARCHIVE_PATH', path)
    names.add(canonical)
    if (dir) continue
    if (files.size >= maxFiles) invalid('Archive exceeds 2000 files', 'ARCHIVE_TOO_MANY_FILES')
    if (offset + size > tar.length) invalid('Truncated archive')
    files.set(path, tar.subarray(offset, offset + size))
    offset += Math.ceil(size / 512) * 512
  }
  invalid('Missing tar trailer')
}

export const SITE_GUARDRAIL_VERSION = '1.1.0'

// A database override can narrow the trusted policy, never expand it.
export const sitePolicy = {
  editable_paths: ['src/pages/index.astro', 'src/sections/home/**', 'src/sections/catalog/**', 'src/sections/pdp/**',
    'src/blocks/**', 'src/content/pages/*.json', 'src/styles/custom.css', 'public/_site/images/**'],
  protected_paths: ['src/kit/**', 'src/styles/tokens.css', 'src/pages/lp/**', 'src/pages/404.astro',
    'public/_site/fonts/**', 'astro.config.mjs', 'wrangler.jsonc', 'package.json', 'package-lock.json',
    'tsconfig.json', 'site-manifest.json', 'scripts/site-guardrails.mjs',
    'src/pages/shop.astro', 'src/pages/search.astro', 'src/pages/product-category/**', 'src/pages/product/**'],
  forbidden_routes: ['/checkout', '/pay', '/payit', '/cart', '/account', '/track', '/sms-consent'],
}

export function siteManifest(files: Files) {
  const manifest = JSON.parse(files.get('site-manifest.json')?.toString() ?? '{}')
  if (manifest.site_id !== 'd4u-site' || manifest.worker_name !== 'd4u-site' ||
      manifest.guardrail_version !== SITE_GUARDRAIL_VERSION ||
      Object.entries(sitePolicy).some(([k,v]) => JSON.stringify(manifest[k]) !== JSON.stringify(v)))
    throw new Error('Unsupported site manifest')
  return { ...sitePolicy, guardrail_version: SITE_GUARDRAIL_VERSION }
}

const protectedPaths = [...sitePolicy.protected_paths, 'src/styles/tokens*', 'astro.config.*', 'wrangler.*',
  '**/.env*', '**/node_modules/**', '**/_headers', '**/_redirects', '**/_worker.js']
const anchorPattern = /(?:data-track-id\s*=\s*\{?|"(?:trackId|data-track-id)"\s*:)\s*["']([^"']+)["']/gi
const sensitive = /(?:javascript:|data:text\/html|(?:^|[/"'=])(?:wp-json|payments?|api\/(?:store\/)?(?:orders|carts|payments?))(?=[/?#\s"']|$))/im
const forbidden = new RegExp('(?:' + sitePolicy.forbidden_routes.join('|') + ')(?=[/?#\\s"\'\x60)]|$)', 'i')

export function editableSource(path: string) {
  return !path.split('/').some(p => !p || p.startsWith('.') || p === 'node_modules' || p.includes('\\')) &&
    sitePolicy.editable_paths.some(pattern => matchesGlob(path, pattern)) &&
    !protectedPaths.some(pattern => matchesGlob(path, pattern))
}

export function checkGuardrails(base: Files, next: Files, editable: string[], protectedExtra: string[]) {
  const files: SiteDiffSummary['files'] = []
  const violations: SiteGuardrailViolation[] = []
  for (const file of new Set([...base.keys(), ...next.keys()])) {
    const before = base.get(file), after = next.get(file)
    if (before && after && sha256(before) === sha256(after)) continue
    files.push({ path: file, change: !before ? 'added' : !after ? 'deleted' : 'modified' })
    if (!editableSource(file) || protectedExtra.some(p => matchesGlob(file, p)) || !editable.some(p => matchesGlob(file, p)))
      violations.push({ file, rule_code: 'PROTECTED_PATH_MODIFIED', message: 'Restore this file from the base snapshot' })
    if (after && file.startsWith('src/pages/') && file.slice(10).replace(/\.[^.]+$/, '').split('/')
      .some(p => sitePolicy.forbidden_routes.includes('/' + p.replace(/[\[\].]/g, '').toLowerCase())))
      violations.push({ file, rule_code: 'FORBIDDEN_SENSITIVE_ROUTE', message: 'Transaction route is forbidden' })
    if (/\.(?:avif|png|jpe?g|webp|gif)$/i.test(file)) continue
    const source = after?.toString('utf8') ?? ''
    let content = source
    if (after && file.endsWith('.json')) {
      try { content = JSON.stringify(JSON.parse(source)) }
      catch { violations.push({ file, rule_code: 'ASTRO_CHECK_FAILED', message: 'Invalid page JSON' }) }
    }
    if (/backdrop-blur/i.test(content)) {
      const index = source.search(/backdrop-blur/i)
      violations.push({ file, rule_code: 'FORBIDDEN_BACKDROP_BLUR', message: 'Remove backdrop-blur',
        ...(index >= 0 && { line: source.slice(0, index).split('\n').length }) })
    }
    const links = content.replace(/%([a-f0-9]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    if (forbidden.test(links))
      violations.push({ file, rule_code: 'FORBIDDEN_SENSITIVE_ROUTE', message: 'Remove sensitive route links' })
    if (sensitive.test(links) || sensitive.test(content))
      violations.push({ file, rule_code: 'BROKEN_INTERNAL_LINK', message: 'Remove unsafe or transaction links' })
    const remaining = new Map<string, number>()
    for (const [, id] of content.matchAll(anchorPattern)) remaining.set(id, (remaining.get(id) ?? 0) + 1)
    for (const match of before?.toString('utf8').matchAll(anchorPattern) ?? []) {
      const count = remaining.get(match[1]) ?? 0
      if (!count) {
        violations.push({ file, rule_code: 'MISSING_TRACKING_ANCHOR', message: 'Restore the missing tracking anchor' })
        break
      }
      remaining.set(match[1], count - 1)
    }
  }
  const count = (kind: string) => files.filter(f => f.change === kind).length
  const diff: SiteDiffSummary = { files, added_count: count('added'), modified_count: count('modified'), deleted_count: count('deleted') }
  return { diff, violations }
}
