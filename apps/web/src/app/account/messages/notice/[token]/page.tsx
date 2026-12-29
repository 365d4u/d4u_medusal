import type { Metadata } from 'next'
import { ChatNoticeClient } from '@/components/account/ChatNoticeClient'

export const metadata: Metadata = {
  title: 'Your message | 365D4U',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

export default async function NoticePage({ params }: { params: Promise<{ token: string }> }) {
  return <ChatNoticeClient token={(await params).token} />
}
