import { importedStockAvailable } from '../../lib/storefront-pricing'
import { validateCheckoutHolds } from '../../modules/storefront-checkout/validation'
import { completeCartWorkflow } from "@medusajs/medusa/core-flows"
import { MedusaError } from "@medusajs/framework/utils"
import { decimal } from "../../modules/payment-shared/security"

completeCartWorkflow.hooks.validate(async ({cart},{container})=>{
  // The workflow snapshot includes calculated totals; a sparse graph query does not.
  const snapshot=cart as any
  if(!snapshot.payment_collection || decimal(snapshot.total)!==decimal(snapshot.payment_collection.amount))throw new MedusaError(MedusaError.Types.INVALID_DATA,"The cart amount changed. Please refresh your payment session.")
  await validateCheckoutHolds(snapshot,container)
  const {data}=await container.resolve("query").graph({entity:"cart",filters:{id:cart.id},fields:["id","items.variant.metadata","items.variant.manage_inventory","items.variant.allow_backorder"]})
  const current=data[0]
  if(current.items?.some(item=>item?.variant && !importedStockAvailable(item.variant)))throw new MedusaError(MedusaError.Types.INVALID_DATA,"An item is no longer in stock.")
})
