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

const protectedPaths = ['src/kit/**', 'src/styles/tokens*', 'astro.config.*', 'wrangler.*', 'package.json',
  'package-lock.json', '**/.env*', '**/node_modules/**', '**/_headers', '**/_redirects', '**/_worker.js']
const anchorPattern = /(?:data-track-id\s*=\s*\{?|"(?:trackId|data-track-id)"\s*:)\s*["']([^"']+)["']/gi
const sensitive = /(?:javascript:|data:text\/html|(?:^|[/"'=])(?:checkout|payit|wp-json|payments?|cart\/checkout|api\/(?:store\/)?(?:orders|carts|payments?))(?=[/?#\s"']|$))/im

// Only data is overlaid into the trusted Astro project, even if a path policy is widened.
export function editableData(path: string) {
  return /^src\/content\/pages\/[a-z0-9]+(?:-[a-z0-9]+)*\.json$/.test(path) ||
    /^public\/images\/(?:[\w-]+\/)*[\w-][\w.-]*\.(?:avif|png|jpe?g|webp|gif)$/.test(path)
}

export function checkGuardrails(base: Files, next: Files, editable: string[], protectedExtra: string[]) {
  const files: SiteDiffSummary['files'] = []
  const violations: SiteGuardrailViolation[] = []
  const blocked = [...protectedPaths, ...protectedExtra]
  for (const file of new Set([...base.keys(), ...next.keys()])) {
    const before = base.get(file), after = next.get(file)
    if (before && after && sha256(before) === sha256(after)) continue
    files.push({ path: file, change: !before ? 'added' : !after ? 'deleted' : 'modified' })
    if (!editableData(file) || blocked.some(p => matchesGlob(file, p)) || !editable.some(p => matchesGlob(file, p)))
      violations.push({ file, rule_code: 'PROTECTED_PATH_MODIFIED', message: 'Restore this file from the base snapshot' })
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
