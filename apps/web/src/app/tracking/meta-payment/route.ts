import { paymentPixelDocument } from '@/lib/tracking/meta-payment'
import { metaPixelId } from '@/lib/tracking/meta-pixel'
import { fetchStoreTrackingConfig } from '@/lib/tracking/runtime-config'

export async function GET(): Promise<Response> {
  const config = await fetchStoreTrackingConfig({ timeoutMs: 1500 })
  return paymentPixelDocument(metaPixelId(config))
}
