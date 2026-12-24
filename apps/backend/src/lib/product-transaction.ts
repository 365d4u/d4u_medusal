import type { EntityManager } from '@medusajs/framework/mikro-orm/postgresql'
import type { IProductModuleService } from '@medusajs/framework/types'

// Keep native product writes and their audit/release records on the same MikroORM manager.
interface ProductTransaction {
  baseRepository_: { transaction<T>(fn: (manager: EntityManager) => Promise<T>): Promise<T> }
}

export function productTransaction<T>(products: IProductModuleService, fn: (manager: EntityManager) => Promise<T>) {
  return (products as IProductModuleService & ProductTransaction).baseRepository_.transaction(fn)
}
