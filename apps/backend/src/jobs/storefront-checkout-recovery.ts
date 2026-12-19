import type { MedusaContainer } from '@medusajs/framework/types'
import { database } from '../modules/payment-shared/security'
import { checkoutNative } from '../modules/storefront-checkout/cart'
import { recoverStorefrontCheckouts } from '../modules/storefront-checkout/recovery'

export default async function recover(container: MedusaContainer) {
  await recoverStorefrontCheckouts(database(process.env.DATABASE_URL!),checkoutNative(container))
}

export const config = {name:'d4u-storefront-checkout-recovery',schedule:'* * * * *'}
