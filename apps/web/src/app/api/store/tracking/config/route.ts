import { handleStoreTrackingConfigGet } from '@/lib/tracking/runtime-config'

export async function GET(): Promise<Response> {
  return handleStoreTrackingConfigGet()
}
