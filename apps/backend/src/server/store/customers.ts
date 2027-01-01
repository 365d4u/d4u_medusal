import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { sharedPool } from '../../db/pool'
import { guestFavoriteEndpoint } from '../../lib/guest-favorites-http'
import { accountDatabase } from '../../modules/customer-account/database'
import { legacyContentService } from '../../modules/legacy-content'
import { updateWishlist } from '../../modules/legacy-content/product-favorites'
import { AccountInputError, accountInput } from '../../shared/contracts'
import { requireCustomerBearer } from '../core/customer-auth'
import { runExpressHandler } from '../core/express-bridge'
import { privateAccountHeaders } from './account'

async function wishlist(id: string): Promise<string[]> {
  const [row] = await legacyContentService().listContentRecords({ key: 'wishlist:' + id })
  return row?.payload?.ids ?? []
}

export async function registerCustomerRoutes(app: FastifyInstance) {
  app.addHook('preHandler', requireCustomerBearer)
  app.get('/store/customers/me/legacy-orders', async (_request, reply) => {
    reply.header('cache-control', 'private, no-store')
    return reply.code(410).send({ code: 'GONE' })
  })

  app.get('/store/customers/me/wishlist', async request => ({
    ids: await wishlist(request.auth_context!.actor_id),
  }))
  app.post('/store/customers/me/wishlist', async (request, reply) => {
    const id = request.auth_context!.actor_id
    try {
      if ((request.body as { action?: unknown })?.action === 'share') {
        accountInput.wishlistShare(request.body)
        const ids = await wishlist(id)
        if (!ids.length) return reply.code(400).send({ message: 'Your wishlist is empty' })
        const token = randomUUID()
        const expires_at = Date.now() + 7 * 86400000
        await legacyContentService().createContentRecords({ key: 'share:' + token, payload: { ids, expires_at } })
        return reply.send({ token, expires_at })
      }
      const input = accountInput.wishlist(request.body)
      const result = await accountDatabase(sharedPool()).run(work =>
        work.transaction(tx => updateWishlist(tx, id, input)))
      if (!result) return reply.code(404).send({ message: 'Product not found' })
      return reply.send(result)
    } catch (error) {
      if (error instanceof AccountInputError) return reply.code(400).send({ code: 'INVALID_INPUT' })
      throw error
    }
  })

  const merge = guestFavoriteEndpoint('merge')
  app.post('/store/customers/me/wishlist/merge-guest', {
    bodyLimit: 2 * 1024,
    onRequest: privateAccountHeaders,
  }, (request, reply) => runExpressHandler(merge, request, reply))
}
