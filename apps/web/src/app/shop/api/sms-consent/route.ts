import { handleSmsConsentSubmission } from '@/lib/sms-consent-bff'

export const dynamic = 'force-dynamic'

export async function POST(request: Request): Promise<Response> {
  return handleSmsConsentSubmission(request)
}
