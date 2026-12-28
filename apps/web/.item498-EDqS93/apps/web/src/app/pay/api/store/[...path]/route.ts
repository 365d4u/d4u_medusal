import { proxyPaymentCard } from '@/lib/invoice-bff'

type Context={params:Promise<{path:string[]}>}
export async function GET(request:Request,context:Context) {
  return proxyPaymentCard(request,(await context.params).path)
}
export const POST=GET
