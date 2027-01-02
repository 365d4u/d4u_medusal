import type { FastifyInstance } from 'fastify'
import {
  cancelCard,
  detail,
  issueCard,
  list,
  pgCustomOrderMutation,
  pgEndpoint,
  policies,
  workbenchContext,
} from '../../lib/customization-http-core'
import { listFinancialRecords } from '../../modules/customization/finance-queries'
import { retryOutboxEvent } from '../../modules/customization/outbox'
import { conflict } from '../../modules/customization/store'
import { listPaymentCards, listRefunds } from '../../modules/customization/workbench-queries'
import {
  completeCustomOrder,
  reviewCustomArtifact,
  shipCustomOrder,
} from '../../workflows/customization/fulfillment'
import {
  addCustomArtifact,
  advanceCustomStage,
  createCustomDraft,
  reviseCustomQuote,
  updateCustomOrderSpec,
} from '../../workflows/customization/orders'
import {
  closePendingRefund,
  refundOrder,
  refundShippingFeeBill,
  refundUnallocatedIntent,
} from '../../workflows/customization/refunds'
import {
  cancelShippingFeeBill,
  createShippingFeeBill,
  listShippingFeeBills,
  shippingFeeBillDetail,
} from '../../workflows/customization/shipping-bills'
import { runExpressHandler } from '../core/express-bridge'

/**
 * Step 3D pure-PG Admin customization, payment-card, and shipping-fee-bill routes
 * (25 path entries / 29 method+path endpoints).
 * Mounted inside `registerAdminRoutes` (Staff IAM + RBAC + `crmPrincipal` S2S bypass).
 *
 * Honestly retained on Express (zero fake `req.scope` — require Medusa `Modules.ORDER`
 * while `CUSTOM_NATIVE_ANCHOR_ENABLED=true` or cancelling legacy anchored orders):
 * - POST /admin/custom-orders/:id/payments (`recordCustomPayment` -> `promoteDraftToMedusaOrder`)
 * - POST /admin/custom-orders/:id/cancel (`cancelCustomOrder` -> `cancelMedusaOrder`)
 * - POST /admin/payment-cards/:id/payments (`settleCombinedPaymentCard` -> `promoteDraftToMedusaOrder`)
 */
export async function registerAdminCustomOrdersRoutes(app: FastifyInstance): Promise<void> {
  const customList = pgEndpoint('staff', list)
  const customCreate = pgCustomOrderMutation(createCustomDraft, 201)
  const customContext = pgEndpoint('staff', workbenchContext)
  const customPolicies = pgEndpoint('staff', policies)
  const customOutboxList = pgEndpoint('staff', listFinancialRecords('events'))
  const customOutboxRetry = pgEndpoint('staff', retryOutboxEvent)
  const customIntentsList = pgEndpoint('staff', listFinancialRecords('payment_intents'))
  const customIntentRefund = pgEndpoint('staff', refundUnallocatedIntent)
  const customRefundsList = pgEndpoint('staff', listRefunds)
  const customRefundClose = pgEndpoint('staff', closePendingRefund)
  const customDetail = pgEndpoint('staff', detail)
  const customSpecUpdate = pgEndpoint('staff', updateCustomOrderSpec)
  const customAdvanceStage = pgCustomOrderMutation(advanceCustomStage)
  const customAddArtifact = pgEndpoint('staff', addCustomArtifact, 201)
  const customReviewArtifact = pgEndpoint('staff', reviewCustomArtifact)
  const customReviseQuote = pgCustomOrderMutation((rt, command) => {
    if (command.body.customer_acknowledged && !String(command.body.crm_message_ref ?? '').trim())
      conflict('A customer confirmation reference is required')
    return reviseCustomQuote(rt, command)
  })
  const customRefundOrder = pgEndpoint('staff', refundOrder)
  const customShip = pgCustomOrderMutation(shipCustomOrder)
  const customComplete = pgCustomOrderMutation(completeCustomOrder)

  const cardsList = pgEndpoint('staff', listPaymentCards)
  const cardsIssue = pgEndpoint('staff', issueCard, 201)
  const cardsCancel = pgEndpoint('staff', cancelCard)

  const billsList = pgEndpoint('staff', listShippingFeeBills)
  const billsCreate = pgEndpoint('staff', createShippingFeeBill, 201)
  const billsDetail = pgEndpoint('staff', shippingFeeBillDetail)
  const billsCancel = pgEndpoint('staff', cancelShippingFeeBill)
  const billsRefund = pgEndpoint('staff', refundShippingFeeBill)

  // /admin/custom-orders* (21 endpoints; product-specs 3 endpoints already registered in Step 5A)
  app.get('/admin/custom-orders', (req, reply) => runExpressHandler(customList as any, req, reply))
  app.post('/admin/custom-orders', (req, reply) => runExpressHandler(customCreate as any, req, reply))
  app.post('/admin/custom-orders/drafts', (req, reply) => runExpressHandler(customCreate as any, req, reply))
  app.get('/admin/custom-orders/context', (req, reply) => runExpressHandler(customContext as any, req, reply))
  app.get('/admin/custom-orders/policies', (req, reply) => runExpressHandler(customPolicies as any, req, reply))
  app.get('/admin/custom-orders/outbox', (req, reply) => runExpressHandler(customOutboxList as any, req, reply))
  app.post('/admin/custom-orders/outbox/:id/retry', (req, reply) =>
    runExpressHandler(customOutboxRetry as any, req, reply),
  )
  app.post('/admin/custom-orders/outbox/:id/replay', (req, reply) =>
    runExpressHandler(customOutboxRetry as any, req, reply),
  )
  app.get('/admin/custom-orders/payment-intents', (req, reply) =>
    runExpressHandler(customIntentsList as any, req, reply),
  )
  app.post('/admin/custom-orders/payment-intents/:id/refund', (req, reply) =>
    runExpressHandler(customIntentRefund as any, req, reply),
  )
  app.get('/admin/custom-orders/refunds', (req, reply) =>
    runExpressHandler(customRefundsList as any, req, reply),
  )
  app.post('/admin/custom-orders/refunds/:id/close', (req, reply) =>
    runExpressHandler(customRefundClose as any, req, reply),
  )
  app.get('/admin/custom-orders/:id', (req, reply) => runExpressHandler(customDetail as any, req, reply))
  app.patch('/admin/custom-orders/:id', (req, reply) => runExpressHandler(customSpecUpdate as any, req, reply))
  app.post('/admin/custom-orders/:id/advance-stage', (req, reply) =>
    runExpressHandler(customAdvanceStage as any, req, reply),
  )
  app.post('/admin/custom-orders/:id/artifacts', (req, reply) =>
    runExpressHandler(customAddArtifact as any, req, reply),
  )
  app.post('/admin/custom-orders/:id/artifacts/:artifactId/review', (req, reply) =>
    runExpressHandler(customReviewArtifact as any, req, reply),
  )
  app.post('/admin/custom-orders/:id/quote-revisions', (req, reply) =>
    runExpressHandler(customReviseQuote as any, req, reply),
  )
  app.post('/admin/custom-orders/:id/refunds', (req, reply) =>
    runExpressHandler(customRefundOrder as any, req, reply),
  )
  app.post('/admin/custom-orders/:id/ship', (req, reply) =>
    runExpressHandler(customShip as any, req, reply),
  )
  app.post('/admin/custom-orders/:id/complete', (req, reply) =>
    runExpressHandler(customComplete as any, req, reply),
  )

  // /admin/payment-cards* (3 endpoints; /:id/payments stays on Express)
  app.get('/admin/payment-cards', (req, reply) => runExpressHandler(cardsList as any, req, reply))
  app.post('/admin/payment-cards', (req, reply) => runExpressHandler(cardsIssue as any, req, reply))
  app.post('/admin/payment-cards/:id/cancel', (req, reply) =>
    runExpressHandler(cardsCancel as any, req, reply),
  )

  // /admin/shipping-fee-bills* (5 endpoints)
  app.get('/admin/shipping-fee-bills', (req, reply) => runExpressHandler(billsList as any, req, reply))
  app.post('/admin/shipping-fee-bills', (req, reply) => runExpressHandler(billsCreate as any, req, reply))
  app.get('/admin/shipping-fee-bills/:id', (req, reply) => runExpressHandler(billsDetail as any, req, reply))
  app.post('/admin/shipping-fee-bills/:id/cancel', (req, reply) =>
    runExpressHandler(billsCancel as any, req, reply),
  )
  app.post('/admin/shipping-fee-bills/:id/refund', (req, reply) =>
    runExpressHandler(billsRefund as any, req, reply),
  )
}
