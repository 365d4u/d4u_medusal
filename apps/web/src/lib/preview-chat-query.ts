import { previewChannel, previewTicket } from '@d4u/contracts/chat-preview'

// Keep the existing scoped thread URLs valid during a rolling update.
export function previewChatParams(params: URLSearchParams): string | null {
  const query = new URLSearchParams()
  for (const [name,value] of params) {
    if (query.has(name)) return null
    if (name === 'channel') {
      if (!previewChannel.safeParse(value).success) return null
    } else if (name === 'thread' || name === 'earlier') {
      if (!previewTicket.safeParse(value).success) return null
    } else return null
    query.set(name,value)
  }
  if (query.has('channel') && query.has('thread')) return null
  if (query.has('earlier') && !query.has('channel') && !query.has('thread')) return null
  return query.toString()
}
