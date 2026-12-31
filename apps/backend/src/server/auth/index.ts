import type { FastifyInstance } from 'fastify'
import { logoutCli, pollCli, startCli } from '../../modules/staff-iam/cli'
import {
  endpoint,
  exchangeConsoleHandoff,
  logout,
  publicConfig,
  start,
} from '../../modules/staff-iam/http'
import { runExpressHandler } from '../core/express-bridge'

export interface AuthRoutesOptions {}

const cliStartHandler = endpoint(startCli)
const cliPollHandler = endpoint(pollCli)
const cliLogoutHandler = endpoint(logoutCli)

/**
 * Isolated Auth namespace for pure PG Staff IAM endpoints.
 * Note: GET /auth/staff/iam/callback remains in Express because login(req.scope)
 * resolves Medusa's native Modules.USER service to create/update staff user rows.
 */
export async function registerAuthRoutes(
  app: FastifyInstance,
  _options: AuthRoutesOptions = {},
): Promise<void> {
  app.get('/auth/staff/iam/config', async (request, reply) => {
    await runExpressHandler(publicConfig, request, reply)
  })

  app.get('/auth/staff/iam/start', async (request, reply) => {
    await runExpressHandler(start, request, reply)
  })

  app.post('/auth/staff/iam/logout', async (request, reply) => {
    await runExpressHandler(logout, request, reply)
  })

  app.post(
    '/auth/staff/iam/console/exchange',
    { bodyLimit: 4 * 1024 },
    async (request, reply) => {
      await runExpressHandler(exchangeConsoleHandoff, request, reply)
    },
  )

  app.post(
    '/auth/staff/iam/cli/start',
    { bodyLimit: 4 * 1024 },
    async (request, reply) => {
      await runExpressHandler(cliStartHandler, request, reply)
    },
  )

  app.post(
    '/auth/staff/iam/cli/poll',
    { bodyLimit: 4 * 1024 },
    async (request, reply) => {
      await runExpressHandler(cliPollHandler, request, reply)
    },
  )

  app.post(
    '/auth/staff/iam/cli/logout',
    { bodyLimit: 4 * 1024 },
    async (request, reply) => {
      await runExpressHandler(cliLogoutHandler, request, reply)
    },
  )
}
