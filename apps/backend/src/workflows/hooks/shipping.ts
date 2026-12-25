import { listShippingOptionsForCartWorkflow, listShippingOptionsForCartWithPricingWorkflow } from "@medusajs/medusa/core-flows"
import { StepResponse } from "@medusajs/framework/workflows-sdk"

// Existing international options still require this context flag.
export const shippingContext = async (_input: unknown) => new StepResponse({
  d4u_minimum_met: 'true',
})
listShippingOptionsForCartWorkflow.hooks.setShippingOptionsContext(shippingContext)
listShippingOptionsForCartWithPricingWorkflow.hooks.setShippingOptionsContext(shippingContext)
