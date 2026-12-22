// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
/** Single byte ranges only. Limit decimal fields to the existing 12-digit request format. */
type ChatMediaRange = { start: number; end: number | null } | { suffix: number }

export function parseChatMediaRange(raw: string): ChatMediaRange | null {
  const match = /^bytes=(?:(\d{1,12})-(\d{0,12})|-(\d{1,12}))$/.exec(raw)
  if (!match) return null
  if (match[3] !== undefined) {
    const suffix = Number(match[3])
    return suffix > 0 ? { suffix } : null
  }
  const start = Number(match[1])
  const end = match[2] ? Number(match[2]) : null
  return end !== null && end < start ? null : { start, end }
}

/** A 206 must describe the requested interval, clipped to the actual file boundaries. */
export function matchesChatMediaRange(
  range: ChatMediaRange | null, contentRange: string | null, length: number
): boolean {
  if (!range || !contentRange) return false
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(contentRange)
  if (!match) return false
  const start = Number(match[1]), end = Number(match[2]), total = Number(match[3])
  if (!Number.isSafeInteger(total) || start > end || end >= total || end - start + 1 !== length) return false
  if ('suffix' in range) return start === Math.max(0, total - range.suffix) && end === total - 1
  return start === range.start && end === Math.min(range.end ?? total - 1, total - 1)
}
