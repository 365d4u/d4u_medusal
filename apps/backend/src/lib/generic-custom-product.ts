import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { MedusaError, Modules } from '@medusajs/framework/utils'
import { genericHandle } from './generic-custom-product-sql'

export {
  concreteProductSql,
  ensureGenericCustomProduct,
  genericHandle,
  publicProductSql,
} from './generic-custom-product-sql'

// Reserve the anchor across individual and batch native admin writes.
export async function protectGenericProduct(req: MedusaRequest, _res: MedusaResponse, next: () => void) {
  const path = req.originalUrl.split('?')[0].replace(/\/+$/, '')
  const body = (req.validatedBody ?? req.body) as Record<string, any>
  const batch = path.toLowerCase() === '/admin/products/batch'
  const candidates = batch ? [...(body?.create ?? []), ...(body?.update ?? [])] : [body]
  const ids = batch
    ? [...candidates.map((p) => p?.id), ...(body?.delete ?? [])].filter((id) => typeof id === 'string')
    : path.toLowerCase() === '/admin/products'
      ? []
      : [decodeURIComponent(path.split('/').pop()!)]
  if (
    candidates.some((p) => p?.handle === genericHandle || p?.metadata?.d4u_generic_custom_product) ||
    (ids.length && (await req.scope.resolve(Modules.PRODUCT).listProducts({ id: ids, handle: genericHandle }, { take: 1 })).length)
  ) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, 'Reserved internal product')
  }
  next()
}
