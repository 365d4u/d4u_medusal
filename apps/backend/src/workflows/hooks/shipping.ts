import { MathBN } from '@medusajs/framework/utils'
import { listShippingOptionsForCartWorkflow, listShippingOptionsForCartWithPricingWorkflow } from "@medusajs/medusa/core-flows"
import { StepResponse } from "@medusajs/framework/workflows-sdk"

// WooCommerce ignore_discounts=yes: qualification uses the amount before coupons.
export const shippingContext = async ({cart}:any) => new StepResponse({
  d4u_minimum_met: String(MathBN.gte((cart.items ?? []).reduce((sum,item)=>MathBN.add(sum,MathBN.mult(item.unit_price,item.quantity)),0),300)),
})
listShippingOptionsForCartWorkflow.hooks.setShippingOptionsContext(shippingContext)
listShippingOptionsForCartWithPricingWorkflow.hooks.setShippingOptionsContext(shippingContext)
