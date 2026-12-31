import type { FastifyInstance } from 'fastify'
import {
  addSuppression,
  channels,
  deleteSuppression,
  deliveryLogs,
  listSuppressions,
  overview,
  previewTemplate,
  resetTemplate,
  retryDelivery,
  sendTest,
  template,
  templates,
  updateChannel,
  updateTemplate,
} from '../../lib/comms/admin'
import { runExpressHandler } from '../core/express-bridge'

export async function registerAdminCommsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/admin/comms/overview', async (request, reply) => {
    await runExpressHandler(overview, request, reply)
  })

  app.get('/admin/comms/channels', async (request, reply) => {
    await runExpressHandler(channels, request, reply)
  })

  app.put('/admin/comms/channels/:configKey', async (request, reply) => {
    await runExpressHandler(updateChannel, request, reply)
  })

  app.get('/admin/comms/templates', async (request, reply) => {
    await runExpressHandler(templates, request, reply)
  })

  app.get('/admin/comms/templates/:channel/:key', async (request, reply) => {
    await runExpressHandler(template, request, reply)
  })

  app.put('/admin/comms/templates/:channel/:key', async (request, reply) => {
    await runExpressHandler(updateTemplate, request, reply)
  })

  app.post('/admin/comms/templates/:channel/:key/preview', async (request, reply) => {
    await runExpressHandler(previewTemplate, request, reply)
  })

  app.post('/admin/comms/templates/:channel/:key/reset', async (request, reply) => {
    await runExpressHandler(resetTemplate, request, reply)
  })

  app.get('/admin/comms/logs', async (request, reply) => {
    await runExpressHandler(deliveryLogs, request, reply)
  })

  app.post('/admin/comms/logs/:id/retry', async (request, reply) => {
    await runExpressHandler(retryDelivery, request, reply)
  })

  app.get('/admin/comms/sms-suppressions', async (request, reply) => {
    await runExpressHandler(listSuppressions, request, reply)
  })

  app.post('/admin/comms/sms-suppressions', async (request, reply) => {
    await runExpressHandler(addSuppression, request, reply)
  })

  app.delete('/admin/comms/sms-suppressions/:phone', async (request, reply) => {
    await runExpressHandler(deleteSuppression, request, reply)
  })

  app.post('/admin/comms/test-send', async (request, reply) => {
    await runExpressHandler(sendTest, request, reply)
  })
}
