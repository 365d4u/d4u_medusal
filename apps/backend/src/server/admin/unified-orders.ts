import type { FastifyInstance } from 'fastify'
import { unifiedOrders } from '../../lib/unified-orders'
import { runExpressHandler } from '../core/express-bridge'

/**
 * Pure PG `/admin/unified-orders/*` routes (19 path entries / 22 method+path endpoints).
 * Mounted inside the standard Admin IAM + RBAC plugin (`registerAdminRoutes`).
 *
 * Route staying on Express due to genuine `req.scope` / Medusa module usage:
 * - PATCH /admin/unified-orders/:id/milestones (`syncNativeMilestone` -> `Modules.INVENTORY` / `Modules.ORDER` + Medusa workflows)
 */
export async function registerAdminUnifiedOrdersRoutes(app: FastifyInstance): Promise<void> {
  const list = unifiedOrders('list')
  const create = unifiedOrders('create')
  const products = unifiedOrders('products')
  const claim = unifiedOrders('claim')
  const detail = unifiedOrders('detail')
  const pricing = unifiedOrders('pricing')
  const manualRefunds = unifiedOrders('manual-refunds')
  const notices = unifiedOrders('notices')
  const sendNotice = unifiedOrders('send-notice')
  const noticeLink = unifiedOrders('notice-link')
  const retryNotice = unifiedOrders('retry-notice')
  const stagePreview = unifiedOrders('stage-preview')
  const stageSubmit = unifiedOrders('stage-submit')
  const stageStatus = unifiedOrders('stage-status')
  const stageLink = unifiedOrders('stage-link')
  const stageRetry = unifiedOrders('stage-retry')
  const mediaPresign = unifiedOrders('media-presign')
  const mediaCommit = unifiedOrders('media-commit')
  const mediaVisibility = unifiedOrders('media-visibility')
  const mediaDelete = unifiedOrders('media-delete')
  const mediaVersion = unifiedOrders('media-version')
  const mediaVersionVisibility = unifiedOrders('media-version-visibility')

  app.get('/admin/unified-orders', async (request, reply) => {
    await runExpressHandler(list, request, reply)
  })

  app.post('/admin/unified-orders', async (request, reply) => {
    await runExpressHandler(create, request, reply)
  })

  app.get('/admin/unified-orders/products', async (request, reply) => {
    await runExpressHandler(products, request, reply)
  })

  app.post('/admin/unified-orders/payment-links/claim', async (request, reply) => {
    await runExpressHandler(claim, request, reply)
  })

  app.post('/admin/unified-orders/progress-notices/batch/preview', async (request, reply) => {
    await runExpressHandler(stagePreview, request, reply)
  })

  app.post('/admin/unified-orders/progress-notices/batch', async (request, reply) => {
    await runExpressHandler(stageSubmit, request, reply)
  })

  app.get('/admin/unified-orders/progress-notices/batches/:batchId', async (request, reply) => {
    await runExpressHandler(stageStatus, request, reply)
  })

  app.post(
    '/admin/unified-orders/progress-notices/batches/:batchId/notice-link',
    async (request, reply) => {
      await runExpressHandler(stageLink, request, reply)
    },
  )

  app.post(
    '/admin/unified-orders/progress-notice-emails/:emailOutboxId/retry',
    async (request, reply) => {
      await runExpressHandler(stageRetry, request, reply)
    },
  )

  app.get('/admin/unified-orders/:id', async (request, reply) => {
    await runExpressHandler(detail, request, reply)
  })

  app.patch('/admin/unified-orders/:id/pricing', async (request, reply) => {
    await runExpressHandler(pricing, request, reply)
  })

  app.post('/admin/unified-orders/:id/manual-refunds', async (request, reply) => {
    await runExpressHandler(manualRefunds, request, reply)
  })

  app.get('/admin/unified-orders/:id/progress-notices', async (request, reply) => {
    await runExpressHandler(notices, request, reply)
  })

  app.post('/admin/unified-orders/:id/progress-notices', async (request, reply) => {
    await runExpressHandler(sendNotice, request, reply)
  })

  app.post(
    '/admin/unified-orders/:id/progress-notices/:deliveryId/notice-link',
    async (request, reply) => {
      await runExpressHandler(noticeLink, request, reply)
    },
  )

  app.post(
    '/admin/unified-orders/:id/progress-notices/:deliveryId/retry',
    async (request, reply) => {
      await runExpressHandler(retryNotice, request, reply)
    },
  )

  app.post('/admin/unified-orders/:id/stage-media/presign', async (request, reply) => {
    await runExpressHandler(mediaPresign, request, reply)
  })

  app.post('/admin/unified-orders/:id/stage-media/versions', async (request, reply) => {
    await runExpressHandler(mediaVersion, request, reply)
  })

  app.patch(
    '/admin/unified-orders/:id/stage-media/versions/visibility',
    async (request, reply) => {
      await runExpressHandler(mediaVersionVisibility, request, reply)
    },
  )

  app.post('/admin/unified-orders/:id/stage-media', async (request, reply) => {
    await runExpressHandler(mediaCommit, request, reply)
  })

  app.patch('/admin/unified-orders/:id/stage-media/:mediaId', async (request, reply) => {
    await runExpressHandler(mediaVisibility, request, reply)
  })

  app.delete('/admin/unified-orders/:id/stage-media/:mediaId', async (request, reply) => {
    await runExpressHandler(mediaDelete, request, reply)
  })
}
