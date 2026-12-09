import { createStep, createWorkflow, StepResponse, WorkflowResponse } from '@medusajs/framework/workflows-sdk'
import { customizationRuntime } from '../../adapters/medusa-customization-acl'
import type { CustomizationRuntime } from '../../modules/customization/store'
import { createCustomDraft, updateCustomOrderSpec, addCustomArtifact, reviseCustomQuote, advanceCustomStage, cancelCustomOrder, type Command } from './orders'
import { recordCustomPayment } from './payments'
import { createCombinedPaymentCard, settleCombinedPaymentCard } from './cards'

function workflow<T>(name: string, execute: (rt: CustomizationRuntime, input: Command) => Promise<T>) {
  const write = createStep<Command, T, null>(name + '-transaction', async (input, { container }) =>
    new StepResponse<T, null>(await execute(customizationRuntime(container), input), null))
  return createWorkflow(name, function (input: Command) {
    return new WorkflowResponse(write(input))
  })
}

export const createCustomDraftWorkflow = workflow('create-custom-draft', createCustomDraft)
export const updateCustomOrderSpecWorkflow = workflow('update-custom-order-spec', updateCustomOrderSpec)
export const addCustomArtifactWorkflow = workflow('add-custom-artifact', addCustomArtifact)
export const reviseCustomQuoteWorkflow = workflow('revise-custom-quote', reviseCustomQuote)
export const advanceCustomStageWorkflow = workflow('advance-custom-stage', advanceCustomStage)
export const cancelCustomOrderWorkflow = workflow('cancel-custom-order', cancelCustomOrder)
export const recordCustomPaymentWorkflow = workflow('record-custom-payment', recordCustomPayment)
export const createCombinedPaymentCardWorkflow = workflow('create-combined-payment-card', createCombinedPaymentCard)
export const settleCombinedPaymentCardWorkflow = workflow('settle-combined-payment-card', settleCombinedPaymentCard)
