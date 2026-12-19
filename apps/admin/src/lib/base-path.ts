const BASE_PATH_SEGMENT_RE = /^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/
const EXTERNAL_OR_PROTOCOL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i

function hasBasePathPrefix(pathname: string, basePath: string): boolean {
  if (!basePath) return false
  if (pathname === basePath) return true
  if (!pathname.startsWith(basePath)) return false
  const nextChar = pathname.charAt(basePath.length)
  return nextChar === '/' || nextChar === '?' || nextChar === '#'
}

/**
 * Normalizes and strictly validates `NEXT_PUBLIC_BASE_PATH`.
 * - Empty / undefined / "/" -> ""
 * - Non-empty -> strips a single trailing slash and enforces `^/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*$`
 *   (rejects "..", "//", whitespace, query/hash, or protocol strings).
 */
export function normalizeBasePath(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return ''
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '/') return ''
  const withoutTrailingSlash = trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed
  if (!BASE_PATH_SEGMENT_RE.test(withoutTrailingSlash)) {
    throw new Error(
      `Invalid NEXT_PUBLIC_BASE_PATH "${raw}". Expected empty string or normalized path like "/test-admin".`
    )
  }
  return withoutTrailingSlash
}

/**
 * Reads the configured admin console basePath from `process.env.NEXT_PUBLIC_BASE_PATH`.
 * Direct static property access allows Next.js to inline the value into client bundles
 * while remaining readable at server runtime and in Node unit tests.
 */
export function getAdminBasePath(): string {
  return normalizeBasePath(process.env.NEXT_PUBLIC_BASE_PATH)
}

/**
 * Resolves the cookie `Path` attribute for all admin console cookies (`basePath || "/"`),
 * preventing console cookies from leaking to sibling apps on the same domain.
 */
export function getAdminCookiePath(basePathOverride?: string): string {
  const basePath =
    basePathOverride !== undefined ? normalizeBasePath(basePathOverride) : getAdminBasePath()
  return basePath || '/'
}

/**
 * Idempotently prefixes an internal console path with `basePath`.
 * - Leaves external/absolute URLs (`http://`, `https://`, protocol-relative `//`, etc.) untouched.
 * - `withBasePath("/")` -> `"/test-admin"` when basePath is `"/test-admin"`, or `"/"` when empty.
 * - Never double-prefixes a path that already starts with `basePath` on a path boundary.
 */
export function withBasePath(path: string, basePathOverride?: string): string {
  if (!path) {
    const bp =
      basePathOverride !== undefined ? normalizeBasePath(basePathOverride) : getAdminBasePath()
    return bp || ''
  }

  if (EXTERNAL_OR_PROTOCOL_RE.test(path)) {
    return path
  }

  const basePath =
    basePathOverride !== undefined ? normalizeBasePath(basePathOverride) : getAdminBasePath()
  if (!basePath) {
    return path
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`

  if (hasBasePathPrefix(normalizedPath, basePath)) {
    return normalizedPath
  }

  if (normalizedPath === '/') {
    return basePath
  }

  if (normalizedPath.startsWith('/?') || normalizedPath.startsWith('/#')) {
    return `${basePath}${normalizedPath.slice(1)}`
  }

  return `${basePath}${normalizedPath}`
}

/**
 * Safely strips a leading `basePath` prefix on a path boundary for internal route matching
 * and `returnTo` normalization.
 */
export function stripBasePath(pathname: string, basePathOverride?: string): string {
  if (!pathname) return pathname
  const basePath =
    basePathOverride !== undefined ? normalizeBasePath(basePathOverride) : getAdminBasePath()
  if (!basePath) return pathname
  if (!hasBasePathPrefix(pathname, basePath)) return pathname

  const rest = pathname.slice(basePath.length)
  if (!rest) return '/'
  if (rest.startsWith('?') || rest.startsWith('#')) return `/${rest}`
  return rest
}
