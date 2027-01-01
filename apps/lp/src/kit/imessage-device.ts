export interface AppleDeviceNavigatorLike {
  readonly userAgent?: string
  readonly platform?: string
  readonly maxTouchPoints?: number
  readonly userAgentData?: {
    readonly platform?: string
  } | null
}

/**
 * Pure client-side Apple device detector for LP Message Us iMessage gating.
 * Kept 1:1 aligned with `apps/web/src/lib/imessage-device.ts`.
 *
 * Returns `true` only for Apple platforms that support `imessage:` links
 * (iPhone / iPad including iPadOS 13+ desktop mode / macOS), and `false` for
 * Android, Windows, Linux, ChromeOS, or unknown/missing navigator environments.
 */
export function isAppleIMessageDevice(
  nav?: AppleDeviceNavigatorLike | null
): boolean {
  const resolved =
    nav !== undefined
      ? nav
      : typeof navigator !== 'undefined'
        ? (navigator as AppleDeviceNavigatorLike)
        : null

  if (!resolved) return false

  // 1. Prefer User-Agent Client Hints platform when explicitly present.
  const uachPlatform =
    typeof resolved.userAgentData?.platform === 'string'
      ? resolved.userAgentData.platform.trim().toLowerCase()
      : ''

  if (uachPlatform) {
    if (uachPlatform === 'macos' || uachPlatform === 'ios') {
      return true
    }
    if (
      uachPlatform === 'windows' ||
      uachPlatform === 'android' ||
      uachPlatform === 'linux' ||
      uachPlatform === 'chrome os' ||
      uachPlatform === 'chromeos'
    ) {
      return false
    }
  }

  // 2. Fall back to navigator.userAgent inspection.
  const ua = typeof resolved.userAgent === 'string' ? resolved.userAgent : ''
  if (/iPhone|iPad|iPod/i.test(ua) && !/Android|Windows/i.test(ua)) {
    return true
  }
  if (/Macintosh|Mac OS X/i.test(ua) && !/Android|Windows|Linux/i.test(ua)) {
    return true
  }

  // 3. iPadOS 13+ desktop mode fallback (`MacIntel` with multi-touch).
  const platform =
    typeof resolved.platform === 'string' ? resolved.platform : ''
  const maxTouchPoints =
    typeof resolved.maxTouchPoints === 'number' ? resolved.maxTouchPoints : 0
  if (
    platform === 'MacIntel' &&
    maxTouchPoints > 1 &&
    !/Android|Windows/i.test(ua)
  ) {
    return true
  }

  return false
}
