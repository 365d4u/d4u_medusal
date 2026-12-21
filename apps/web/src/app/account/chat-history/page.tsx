import type { Metadata } from 'next'
import { AccountChatHistory } from '@/components/account/AccountChatHistory'

export const metadata: Metadata = {
  title: 'Chat History | 365D4U',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

export default function ChatHistoryPage() {
  return <AccountChatHistory />
}
