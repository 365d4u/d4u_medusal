export interface ChatSource {
  source_r2_key: string
  size: number
  etag: string
}

export function outputKey(source: unknown) {
  if (typeof source !== 'string') return null
  const match = /^live-chat-private\/([A-Za-z0-9_-]{1,128})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(mp4|mov|webm)$/.exec(source)
  return match && 'live-chat-private/transcoded/' + match[1] + '/' + match[2] + '.mp4'
}

export function chatFailed(error: string, retryable: boolean, status = 200) {
  return Response.json({ status: 'failed', error, retryable }, { status })
}
