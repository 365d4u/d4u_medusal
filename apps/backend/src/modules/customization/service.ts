import { database } from '../payment-shared/security'
import { getProductSpecByProductId, listProductSpecsByProductIds, upsertProductSpec, type ProductSpecInput } from './product-specs'
import type { Connection } from './store'

export const CUSTOMIZATION_MODULE = 'customization'

type ScopeLike = {
  resolve<T = any>(key: string, options?: { allowUnregistered?: boolean }): T | undefined
}

export default class CustomizationService {
  private readonly injectedDb?: Connection

  constructor(dbOrEmpty?: Connection | Record<string, never>) {
    if (dbOrEmpty && typeof (dbOrEmpty as Connection).query === 'function') {
      this.injectedDb = dbOrEmpty as Connection
    }
  }

  private get db(): Connection {
    return this.injectedDb ?? database(process.env.DATABASE_URL!)
  }

  getProductSpecByProductId(productId: string) {
    return getProductSpecByProductId(this.db, productId)
  }

  listProductSpecsByProductIds(productIds: string[]) {
    return listProductSpecsByProductIds(this.db, productIds)
  }

  upsertProductSpec(input: ProductSpecInput) {
    return upsertProductSpec(this.db, input)
  }

  // Preserve a quote entered by staff between the migration scan and the write.
  migrateStandardProductSpec(input: ProductSpecInput) {
    return upsertProductSpec(this.db, input, 'standard-only')
  }
}

let defaultService: CustomizationService | undefined

export function customizationService(scope?: ScopeLike): CustomizationService {
  const injected = scope?.resolve<CustomizationService>(CUSTOMIZATION_MODULE, { allowUnregistered: true })
  if (injected) return injected
  return (defaultService ??= new CustomizationService())
}
