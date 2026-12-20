import { proxyInvoiceEvents } from '@/lib/invoice-bff'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params
  return proxyInvoiceEvents(request, token)
}
