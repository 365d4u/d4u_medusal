import { listShippingOptionsForCartWorkflow, listShippingOptionsForCartWithPricingWorkflow } from "@medusajs/medusa/core-flows"
import { StepResponse } from "@medusajs/framework/workflows-sdk"

// WooCommerce ignore_discounts=yes: qualification uses the amount before coupons.
const shippingContext = async ({cart}:any) => new StepResponse({
  d4u_minimum_met: String((cart.items||[]).reduce((sum:number,item:any)=>sum+Number(item.unit_price)*Number(item.quantity),0)>=300),
})
listShippingOptionsForCartWorkflow.hooks.setShippingOptionsContext(shippingContext)
listShippingOptionsForCartWithPricingWorkflow.hooks.setShippingOptionsContext(shippingContext)
